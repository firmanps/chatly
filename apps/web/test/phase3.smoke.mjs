import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';

const origin = new URL(process.env.CHATLY_E2E_ORIGIN || 'http://localhost:8080');
const password = process.env.CHATLY_E2E_PASSWORD;
const emails = ['A', 'B', 'C'].map((key) => process.env[`CHATLY_E2E_EMAIL_${key}`]);
const secret = process.env.CHATLY_E2E_ACCESS_SECRET;
assert.ok(password && emails.every(Boolean) && secret, 'Set the isolated Phase 3 test accounts and access secret.');
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname), 'Use a loopback development gateway.');

const executablePath = process.env.CHATLY_CHROMIUM_PATH ||
  (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
const browser = await chromium.launch({ executablePath });
const csrf = { Origin: origin.origin, 'X-CSRF-Protection': '1' };
const timeout = 15_000;
const lost = 'Phase 3 lost ACK';
const reordered = 'Phase 3 event before ACK';
const attempts = [];
let bobSocket;
let bobConnected = false;
let bobConnectionAttempts = 0;
const bobConnectionWaiters = [];
let blockBob = false;
let releaseCatchUp;
let onBobEvent;
let reorderedEventSeen = false;
const suffix = randomUUID().slice(0, 6);

function withDeadline(promise, label) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), timeout);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

function waitForBobConnection() {
  if (bobConnected) return Promise.resolve();
  return withDeadline(new Promise((resolve) => bobConnectionWaiters.push(resolve)), 'Bob Socket.IO connection');
}

function waitForBobAttempt(previous) {
  return (async () => {
    const deadline = Date.now() + timeout;
    while (bobConnectionAttempts <= previous) {
      if (Date.now() >= deadline) throw new Error('Timed out: automatic Socket.IO retry');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  })();
}

async function login(email) {
  const context = await browser.newContext({ baseURL: origin.origin, viewport: { width: 390, height: 740 } });
  const response = await context.request.post('/api/auth/login', { headers: csrf, data: { email, password } });
  assert.equal(response.status(), 200, 'The isolated account must log in.');
  const profile = await (await context.request.get('/api/auth/me')).json();
  assert.equal(profile.success, true);
  const page = await context.newPage();
  page.setDefaultTimeout(timeout);
  return { context, page, profile: profile.data };
}

function bubble(page, text) {
  return page.getByRole('list', { name: 'Messages' }).getByText(text, { exact: true });
}

async function send(page, text) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
}

function relayAliceFrames(ws) {
  const remote = ws.connectToServer();
  let withheldAck;
  let reorderedAck;
  ws.onMessage((frame) => {
    const parsed = typeof frame === 'string' && frame.match(/^42\/chat,(\d+)(\[.*)$/s);
    if (parsed) {
      const [event, payload] = JSON.parse(parsed[2]);
      if (event === 'message:send' && payload.content === lost) {
        attempts.push(payload);
        if (attempts.length === 1) withheldAck = parsed[1];
      }
      if (event === 'message:send' && payload.content === reordered) reorderedAck = parsed[1];
    }
    remote.send(frame);
  });
  remote.onMessage((frame) => {
    const ack = typeof frame === 'string' && frame.match(/^43\/chat,(\d+)\[/);
    if (ack && ack[1] === withheldAck) return;
    const event = typeof frame === 'string' && frame.match(/^42\/chat,(\[.*)$/s);
    if (event) {
      const [name, data] = JSON.parse(event[1]);
      if (name === 'message:new' && data.content === lost && attempts.length === 1) return;
      if (name === 'message:new' && data.content === reordered) reorderedEventSeen = true;
    }
    if (ack && ack[1] === reorderedAck) {
      setTimeout(() => ws.send(frame), 900);
      return;
    }
    ws.send(frame);
  });
}

try {
  const alice = await login(emails[0]);
  const bob = await login(emails[1]);
  const outsider = await login(emails[2]);
  const direct = await alice.context.request.post('/api/conversations/direct', {
    headers: csrf, data: { recipientId: bob.profile.id },
  });
  assert.ok([200, 201].includes(direct.status()));
  const { data: { id } } = await direct.json();
  const api = `/api/conversations/${id}/messages`;
  for (let i = 1; i <= 34; i++) {
    const account = i % 2 ? alice : bob;
    const seed = await account.context.request.post(api, {
      headers: csrf, data: { clientMessageId: randomUUID(), content: `Seed ${suffix} ${i}` },
    });
    assert.equal(seed.status(), 201);
  }
  await alice.page.routeWebSocket('**/socket.io/**', relayAliceFrames);
  await bob.page.routeWebSocket('**/socket.io/**', (ws) => {
    bobConnectionAttempts++;
    bobConnected = false;
    if (blockBob) return ws.close();
    bobSocket = ws;
    ws.connectToServer().onMessage((frame) => {
      ws.send(frame);
      if (typeof frame === 'string' && frame.startsWith('40/chat,')) {
        bobConnected = true;
        bobConnectionWaiters.splice(0).forEach((resolve) => resolve());
      }
      if (typeof frame === 'string' && frame.includes('Phase 3 message during catch-up')) onBobEvent?.();
    });
  });
  await Promise.all([alice.page.goto(`/chat/${id}`), bob.page.goto(`/chat/${id}`)]);
  const bobUrl = `/chat/${id}`;
  await bubble(alice.page, `Seed ${suffix} 34`).waitFor();
  await bubble(bob.page, `Seed ${suffix} 34`).waitFor();

  const area = alice.page.locator('[data-slot=scroll-area-viewport]').filter({
    has: alice.page.getByRole('main', { name: 'Message history' }),
  });
  await area.evaluate((el) => { el.scrollTop = 0; });
  const first = bubble(alice.page, `Seed ${suffix} 5`);
  const initialTop = (await first.boundingBox()).y;
  await alice.page.getByRole('button', { name: 'Load older messages' }).click();
  await bubble(alice.page, `Seed ${suffix} 1`).waitFor();
  assert.ok(Math.abs((await first.boundingBox()).y - initialTop) < 5);
  assert.equal(await first.count(), 1);
  console.log('FT10: older history preserves the visible position.');

  await send(alice.page, 'Phase 3 online send');
  await bubble(bob.page, 'Phase 3 online send').waitFor();
  assert.equal(await bubble(alice.page, 'Phase 3 online send').count(), 1);
  await bubble(alice.page, `Seed ${suffix} 34`).locator('xpath=../..')
    .getByRole('button', { name: 'Message actions' }).click();
  await alice.page.getByRole('menuitem', { name: 'Reply' }).click();
  await send(alice.page, lost);
  await bubble(bob.page, lost).waitFor();
  await alice.page.getByRole('button', { name: 'Retry message' }).click();
  await alice.page.getByRole('button', { name: 'Retry message' }).waitFor({ state: 'hidden' });
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0].replyToId);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(await bubble(bob.page, lost).count(), 1);
  await send(alice.page, reordered);
  await bubble(bob.page, reordered).waitFor();
  await bubble(alice.page, reordered).locator('xpath=../..').getByText(/^(Sent|Read)$/).waitFor();
  assert.ok(reorderedEventSeen);
  assert.equal(await bubble(alice.page, reordered).count(), 1);
  console.log('FT11–FT13: two online users, lost ACK with identical retry, and event before ACK.');

  blockBob = true;
  const attemptsBeforeDisconnect = bobConnectionAttempts;
  await bobSocket.close();
  await waitForBobAttempt(attemptsBeforeDisconnect);
  assert.equal(await bob.page.getByText('Realtime connection interrupted.').count(), 0);
  assert.equal(await bob.page.getByRole('button', { name: 'Reconnect' }).count(), 0);
  await send(alice.page, 'Phase 3 offline message');
  await bubble(alice.page, 'Phase 3 offline message').locator('xpath=../..').getByText(/^(Sent|Read)$/).waitFor();
  let held = false;
  let onCatchUp;
  const catchUpStarted = new Promise((resolve) => { onCatchUp = resolve; });
  await bob.page.route(`**${api}?*`, async (route) => {
    if (held || !new URL(route.request().url()).searchParams.has('afterSequence')) return route.continue();
    held = true;
    const response = await route.fetch();
    await new Promise((resume) => { releaseCatchUp = resume; onCatchUp(); });
    await route.fulfill({ response });
  });
  blockBob = false;
  await withDeadline(catchUpStarted, 'catch-up response');
  const liveEvent = new Promise((resolve) => { onBobEvent = resolve; });
  await send(alice.page, 'Phase 3 message during catch-up');
  await withDeadline(liveEvent, 'message event while catch-up is blocked');
  assert.equal(await bubble(bob.page, 'Phase 3 message during catch-up').count(), 0);
  releaseCatchUp();
  await bubble(bob.page, 'Phase 3 offline message').waitFor();
  await bubble(bob.page, 'Phase 3 message during catch-up').waitFor();
  assert.equal(await bubble(bob.page, 'Phase 3 message during catch-up').count(), 1);
  console.log('FT14–FT15: reconnect backfills missed messages and merges events during catch-up.');

  const current = (await bob.context.cookies()).find(({ name }) => name === 'accessToken');
  const [header, body] = current.value.split('.');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
  payload.exp = Math.floor(Date.now() / 1000) - 10;
  const unsigned = `${header}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  const signature = createHmac('sha256', secret).update(unsigned).digest('base64url');
  await bob.context.addCookies([{ ...current, value: `${unsigned}.${signature}` }]);
  const rotation = bob.page.waitForResponse((response) => response.url().endsWith('/api/auth/refresh') && response.ok());
  bobConnected = false;
  await bobSocket.close();
  await rotation;
  await withDeadline(waitForBobConnection(), 'socket reconnect after token refresh');
  assert.equal(new URL(bob.page.url()).pathname, bobUrl);
  assert.notEqual((await bob.context.cookies()).find(({ name }) => name === 'accessToken').value, current.value);
  console.log('FT17: expired socket credentials recover through real refresh rotation.');

  blockBob = true;
  const attemptsBeforeFallback = bobConnectionAttempts;
  bobConnected = false;
  await bobSocket.close();
  await waitForBobAttempt(attemptsBeforeFallback);
  const viaHttp = bob.page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith(api));
  await send(bob.page, 'Phase 3 HTTP fallback');
  await viaHttp;
  await bubble(alice.page, 'Phase 3 HTTP fallback').waitFor();
  blockBob = false;
  await withDeadline(waitForBobConnection(), 'socket reconnect after HTTP fallback');
  console.log('HTTP fallback sends through the same conversation endpoint while realtime is unavailable.');

  await outsider.page.goto(bobUrl);
  await outsider.page.getByRole('alert').getByText('This conversation is unavailable.').waitFor();
  assert.equal(await outsider.page.getByRole('list', { name: 'Messages' }).count(), 0);
  assert.equal(await outsider.page.getByRole('textbox', { name: 'Message', exact: true }).count(), 0);
  const revoke = await browser.newContext({ baseURL: origin.origin, storageState: await bob.context.storageState() });
  assert.equal((await revoke.request.post('/api/auth/logout', { headers: csrf })).status(), 200);
  await bob.page.waitForURL('**/login');
  console.log('FT17–FT18: revoked sessions leave chat, and nonmembers see no messages.');
} finally {
  releaseCatchUp?.();
  await browser.close();
}
