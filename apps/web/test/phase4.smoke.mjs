import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';

const origin = new URL(process.env.CHATLY_E2E_ORIGIN || 'http://localhost:8080');
const password = process.env.CHATLY_E2E_PASSWORD;
const [aliceEmail, bobEmail] = [process.env.CHATLY_E2E_EMAIL_A, process.env.CHATLY_E2E_EMAIL_B];
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname), 'Use a loopback development gateway.');
assert.ok(password && aliceEmail && bobEmail, 'Set the isolated test accounts and password.');

const executablePath = process.env.CHATLY_CHROMIUM_PATH ||
  (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
const browser = await chromium.launch({ executablePath });
const headers = { Origin: origin.origin, 'X-CSRF-Protection': '1' };
const suffix = randomUUID().slice(0, 8);
const seed = `Reply target ${suffix}`;
const reply = `Reply ${suffix}`;
const edited = `Edited reply ${suffix}`;
const removed = `Delete target ${suffix}`;

async function login(email) {
  const context = await browser.newContext({ baseURL: origin.origin, viewport: { width: 390, height: 740 } });
  const loginResponse = await context.request.post('/api/auth/login', { headers, data: { email, password } });
  assert.equal(loginResponse.status(), 200);
  const { data: profile } = await (await context.request.get('/api/auth/me')).json();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  return { context, page, profile };
}

function bubble(page, text) {
  return page.getByRole('list', { name: 'Messages' }).locator('li > div > p').getByText(text, { exact: true });
}

function row(page, text) {
  return bubble(page, text).locator('xpath=../..');
}

async function action(page, text, name) {
  const trigger = row(page, text).getByRole('button', { name: 'Message actions' });
  await trigger.focus();
  await trigger.press('Enter');
  await page.getByRole('menuitem', { name }).click();
}

async function send(page, text) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
}

function connected(page, onFrame = () => {}) {
  return page.routeWebSocket('**/socket.io/**', (route) => {
    const remote = route.connectToServer();
    remote.onMessage((frame) => {
      route.send(frame);
      onFrame(route, frame);
    });
  });
}

try {
  const [alice, bob, secondBob] = await Promise.all([login(aliceEmail), login(bobEmail), login(bobEmail)]);
  const direct = await alice.context.request.post('/api/conversations/direct', {
    headers, data: { recipientId: bob.profile.id },
  });
  assert.ok([200, 201].includes(direct.status()));
  const { data: { id } } = await direct.json();
  const chat = `/chat/${id}`;
  const seedResponse = await bob.context.request.post(`/api/conversations/${id}/messages`, {
    headers, data: { clientMessageId: randomUUID(), content: seed },
  });
  assert.equal(seedResponse.status(), 201);

  let aliceSocket;
  let onAliceConnected;
  await connected(alice.page, (route, frame) => {
    aliceSocket = route;
    if (typeof frame === 'string' && frame.startsWith('40/chat,')) onAliceConnected?.();
  });
  let bobSocket;
  let blockBob = false;
  await bob.page.routeWebSocket('**/socket.io/**', (route) => {
    if (blockBob) return route.close();
    bobSocket = route;
    route.connectToServer();
  });
  await Promise.all([alice.page.goto(chat), bob.page.goto(chat)]);
  const activity = alice.page.locator('[data-chat-activity]');
  await activity.getByText('Online', { exact: true }).waitFor();
  await action(alice.page, seed, 'Reply');
  await alice.page.getByRole('button', { name: 'Cancel reply' }).waitFor();
  await send(alice.page, reply);
  await row(bob.page, reply).locator('blockquote').getByText(seed, { exact: true }).waitFor();
  await row(alice.page, reply).getByText('Read', { exact: true }).waitFor();

  const lateReceipt = { conversationId: id, userId: bob.profile.id, sequence: '0' };
  aliceSocket.send(`42/chat,${JSON.stringify(['message:read', lateReceipt])}`);
  const signal = { conversationId: id, userId: bob.profile.id, isTyping: true };
  aliceSocket.send(`42/chat,${JSON.stringify(['typing:updated', signal])}`);
  await activity.getByText('Typing…', { exact: true }).waitFor();
  assert.equal(await row(alice.page, reply).getByText('Read', { exact: true }).count(), 1);
  aliceSocket.send(`42/chat,${JSON.stringify(['typing:updated', { ...signal, isTyping: false }])}`);

  const aliceHomeConnected = new Promise((resolve) => { onAliceConnected = resolve; });
  await alice.page.goto('/chats');
  const homeRow = alice.page.locator(`a[href="${chat}"]`);
  await homeRow.getByText(reply, { exact: true }).waitFor();
  await aliceHomeConnected;
  const bobComposer = bob.page.getByRole('textbox', { name: 'Message', exact: true });
  await bobComposer.fill('Typing from the thread');
  await homeRow.getByText('Typing…', { exact: true }).waitFor();
  await bobComposer.clear();
  await homeRow.getByText(reply, { exact: true }).waitFor();
  await homeRow.click();
  await activity.getByText('Online', { exact: true }).waitFor();
  console.log('Chat list shows peer typing and restores the last-message preview on stop.');

  let resolveSecondConnection;
  const secondConnected = new Promise((resolve) => { resolveSecondConnection = resolve; });
  await connected(secondBob.page, (_route, frame) => {
    if (typeof frame === 'string' && frame.startsWith('40/chat,')) resolveSecondConnection();
  });
  await Promise.all([bob.page.goto('/chats'), secondBob.page.goto('/chats')]);
  await secondConnected;
  await send(alice.page, removed);
  const sameAccountRow = secondBob.page.locator(`a[href="${chat}"]`);
  await sameAccountRow.getByLabel('1 unread messages').waitFor();
  await bob.page.locator(`a[href="${chat}"]`).click();
  await row(alice.page, removed).getByText('Read', { exact: true }).waitFor();
  await sameAccountRow.getByLabel('1 unread messages').waitFor({ state: 'hidden' });
  console.log('FT20: delayed receipt remains monotonic and reading on one device refreshes the other badge.');

  await bob.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Typing fixture');
  await activity.getByText('Typing…', { exact: true }).waitFor();
  blockBob = true;
  await bobSocket.close();
  await activity.getByText('Typing…', { exact: true }).waitFor({ state: 'hidden' });
  await activity.getByText('Online', { exact: true }).waitFor();
  console.log('FT21–FT22: typing clears and the remaining device keeps the peer online.');

  await action(alice.page, reply, 'Edit');
  await alice.page.getByRole('textbox', { name: 'Edited message' }).fill(edited);
  await alice.page.getByRole('button', { name: 'Save changes' }).click();
  await row(alice.page, edited).getByText('Edited', { exact: true }).waitFor();
  await action(alice.page, removed, 'Delete for everyone');
  await alice.page.getByRole('dialog').getByRole('button', { name: 'Delete for everyone' }).click();
  await bubble(alice.page, 'Message deleted').waitFor();
  assert.equal(await bubble(bob.page, reply).count(), 1);
  assert.equal(await bubble(bob.page, removed).count(), 1);
  blockBob = false;
  await row(bob.page, edited).getByText('Edited', { exact: true }).waitFor();
  await bubble(bob.page, 'Message deleted').waitFor();
  assert.equal(await bubble(bob.page, removed).count(), 0);
  console.log('FT19: reconnect catches edit and tombstone in place.');

  await secondBob.page.goto(chat);
  await bubble(secondBob.page, edited).waitFor();
  await row(bob.page, edited).getByRole('button', { name: 'Message actions' }).click();
  assert.equal(await bob.page.getByRole('menuitem', { name: 'Delete for everyone' }).count(), 0);
  await bob.page.getByRole('menuitem', { name: 'Delete for me' }).click();
  await bob.page.getByRole('dialog').getByRole('button', { name: 'Delete for me' }).click();
  await bubble(bob.page, edited).waitFor({ state: 'hidden' });
  await bubble(secondBob.page, edited).waitFor({ state: 'hidden' });
  await bubble(alice.page, edited).waitFor();

  blockBob = true;
  await bobSocket.close();
  await action(secondBob.page, seed, 'Delete for me');
  await secondBob.page.getByRole('dialog').getByRole('button', { name: 'Delete for me' }).click();
  await bubble(secondBob.page, seed).waitFor({ state: 'hidden' });
  assert.equal(await bubble(bob.page, seed).count(), 1);
  blockBob = false;
  await bubble(bob.page, seed).waitFor({ state: 'hidden' });
  await bob.page.reload();
  await bubble(bob.page, 'Message deleted').waitFor();
  assert.equal(await bubble(bob.page, seed).count(), 0);
  await bubble(alice.page, seed).waitFor();

  const [aliceDetail, bobDetail] = await Promise.all([alice, bob].map(async ({ context }) => {
    const response = await context.request.get(`/api/conversations/${id}`);
    assert.equal(response.status(), 200);
    return (await response.json()).data;
  }));
  assert.notEqual(aliceDetail.lastMessage.id, null);
  assert.equal(bobDetail.unreadCount, 0);
  console.log('Account-only hide preserves the other participant’s messages and syncs online, after reconnect, and after reload.');

  await Promise.all([bob.context.close(), secondBob.context.close()]);
  await activity.getByText(/^Last seen /).waitFor();
  console.log('FT22: last seen arrives after both devices leave.');
} finally {
  await browser.close();
}
