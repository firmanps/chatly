import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';

const origin = new URL(process.env.CHATLY_E2E_ORIGIN || 'http://localhost:8080');
const password = process.env.CHATLY_E2E_PASSWORD;
const emails = ['A', 'B', 'C'].map((key) => process.env[`CHATLY_E2E_EMAIL_${key}`]);
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname), 'Use an isolated loopback gateway.');
assert.ok(password && emails.every(Boolean), 'Set three verified test accounts and their password.');

const executablePath = process.env.CHATLY_CHROMIUM_PATH ||
  (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
const browser = await chromium.launch({ executablePath });
const headers = { Origin: origin.origin, 'X-CSRF-Protection': '1' };
const suffix = randomUUID().slice(0, 8);
const groupName = `Phase 5 ${suffix}`;
const renamed = `Renamed ${suffix}`;
const before = `During first membership ${suffix}`;
const gap = `During absence ${suffix}`;
const after = `After rejoin ${suffix}`;
const unavailable = 'This conversation is unavailable.';
const held = Promise.withResolvers();
const release = Promise.withResolvers();
const delivered = Promise.withResolvers();
const afterEvent = Promise.withResolvers();

async function withinDeadline(promise, label) {
  let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), 15_000); });
  try { return await Promise.race([promise, deadline]); } finally { clearTimeout(timer); }
}

async function login(email, width = 390) {
  const context = await browser.newContext({ baseURL: origin.origin, viewport: { width, height: 800 } });
  context.setDefaultTimeout(15_000);
  const response = await context.request.post('/api/auth/login', { headers, data: { email, password } });
  assert.equal(response.status(), 200, await response.text());
  const me = await context.request.get('/api/auth/me');
  assert.equal(me.status(), 200);
  return { context, page: await context.newPage(), user: (await me.json()).data };
}

async function pick(dialog, user) {
  await dialog.getByRole('textbox', { name: 'Find members by username' }).fill(`@${user.username}`);
  await dialog.getByRole('button', { name: `${user.name} @${user.username}` }).click();
}

async function info(page) {
  await page.getByRole('button', { name: /Group info:/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Group Info', exact: true });
  await dialog.waitFor();
  return dialog;
}

function role(dialog, name, label) {
  return dialog.getByRole('list', { name: 'Group members' }).getByRole('listitem')
    .filter({ hasText: name }).getByText(label === 'ADMIN' ? 'Admin' : 'Member', { exact: true });
}

async function action(dialog, user, name) {
  await dialog.getByRole('button', { name: `Actions for ${user.name}` }).click();
  await dialog.page().locator('[data-member-sheet]').getByRole('button', { name, exact: true }).click();
  if (name === 'Make admin' || name === 'Dismiss as admin') {
    const confirmation = dialog.page().getByRole('dialog').last();
    await confirmation.getByRole('button', { name, exact: true }).click();
  }
}

async function send(page, content) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(content);
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByRole('list', { name: 'Messages' }).getByText(content, { exact: true }).waitFor();
}

function message(page, content) {
  return page.getByRole('list', { name: 'Messages' }).getByText(content, { exact: true });
}

try {
  const creator = await login(emails[0], 1280);
  const admin = await login(emails[1]);
  const member = await login(emails[2]);
  const secondSession = await login(emails[2]);
  await creator.page.goto('/chats');
  await creator.page.getByRole('button', { name: 'New group' }).click();
  const create = creator.page.getByRole('dialog');
  await create.getByRole('textbox', { name: 'Group name' }).fill(` ${groupName} `);
  await pick(create, admin.user);
  await pick(create, member.user);
  await create.getByRole('button', { name: 'Create group' }).click();
  await creator.page.waitForURL('**/chat/*');
  const chat = new URL(creator.page.url()).pathname;
  const group = `/api/conversations/${chat.split('/').at(-1)}`;
  const avatarUploaded = Promise.withResolvers();
  const uploadedAvatar = 'https://res.cloudinary.com/chatly-test/image/upload/group.webp';
  const avatarImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
  let avatarSaved = false;
  await creator.page.route(uploadedAvatar, (route) => route.fulfill({ contentType: 'image/png', body: avatarImage }));
  await creator.page.route(`**${group}`, async (route) => {
    if (!avatarSaved || route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const payload = await response.json();
    payload.data.avatar = uploadedAvatar;
    await route.fulfill({ response, json: payload });
  });
  await creator.page.route(`**${group}/avatar`, async (route) => {
    const request = route.request();
    if (request.method() !== 'PATCH') {
      await route.continue();
      return;
    }
    const body = request.postDataBuffer()?.toString('latin1') || '';
    assert.match(body, /filename="avatar\.jpg"/);
    assert.match(body, /Content-Type: image\/jpeg/i);
    avatarSaved = true;
    avatarUploaded.resolve();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { conversationId: chat.split('/').at(-1), avatar: uploadedAvatar },
      }),
    });
  });
  await Promise.all([admin.page.goto(chat), member.page.goto(chat)]);

  const creatorInfo = await info(creator.page);
  await role(creatorInfo, creator.user.name, 'ADMIN').waitFor();
  await creatorInfo.getByRole('button', { name: 'Exit group' }).waitFor();
  await creatorInfo.getByRole('button', { name: 'Change group avatar' }).click();
  await creator.page.locator('input[aria-label="Choose group avatar"]').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: avatarImage,
  });
  const crop = creator.page.getByRole('dialog').last();
  await crop.getByRole('heading', { name: 'Crop group photo' }).waitFor();
  await crop.getByRole('button', { name: 'Crop and upload' }).click();
  await withinDeadline(avatarUploaded.promise, 'Expected the cropped group avatar to upload');
  await creatorInfo.locator(`img[src="${uploadedAvatar}"]`).waitFor();
  await action(creatorInfo, admin.user, 'Make admin');
  await role(creatorInfo, admin.user.name, 'ADMIN').waitFor();
  await creatorInfo.getByRole('button', { name: 'Close', exact: true }).click();

  const memberInfo = await info(member.page);
  await role(memberInfo, member.user.name, 'MEMBER').waitFor();
  assert.equal(await memberInfo.getByRole('button', { name: 'Edit group name' }).count(), 0);
  assert.equal(await memberInfo.getByRole('button', { name: 'Add members' }).count(), 0);
  assert.ok(await memberInfo.getByRole('button', { name: /Actions for/ }).count() > 0);
  const memberRow = memberInfo.getByRole('button', { name: `Actions for ${creator.user.name}` });
  const contactSheet = member.page.locator('[data-member-sheet]');
  await memberRow.press('Enter');
  await contactSheet.waitFor();
  assert.equal(await contactSheet.evaluate((element) => getComputedStyle(element).bottom), '0px');
  const sheetAligned = await contactSheet.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
    const bounds = element.getBoundingClientRect();
    return Math.abs(bounds.bottom - window.innerHeight) < 1 && Math.abs(bounds.width - window.innerWidth) < 1;
  });
  assert.equal(sheetAligned, true);
  assert.equal(await contactSheet.getByRole('button', { name: 'Make admin' }).count(), 0);
  assert.equal(await contactSheet.getByRole('button', { name: 'Remove from group' }).count(), 0);
  await contactSheet.getByRole('button', { name: 'Contact Info' }).click();
  await contactSheet.getByRole('heading', { name: 'Contact Info' }).waitFor();
  await contactSheet.getByText(creator.user.name, { exact: true }).waitFor();
  await contactSheet.getByText(`@${creator.user.username}`, { exact: true }).waitFor();
  await contactSheet.getByRole('button', { name: 'Back to member actions' }).click();
  await contactSheet.getByRole('button', { name: 'Contact Info' }).waitFor();
  await contactSheet.getByRole('button', { name: 'Close', exact: true }).click();
  await memberRow.and(member.page.locator(':focus')).waitFor();
  assert.equal((await member.context.request.patch(group, { headers, data: { name: 'Denied' } })).status(), 403);
  assert.equal((await member.context.request.patch(`${group}/members/${member.user.id}`, {
    headers, data: { role: 'ADMIN' },
  })).status(), 403);
  await action(memberInfo, creator.user, 'Contact Info');
  await member.page.route('**/api/conversations/direct', (route) => route.fulfill({
    status: 503, json: { success: false, message: 'Unavailable' },
  }), { times: 1 });
  await contactSheet.getByRole('button', { name: 'Message', exact: true }).click();
  await contactSheet.getByRole('alert').waitFor();
  const openedDirect = member.page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/conversations/direct' && response.ok());
  await contactSheet.getByRole('button', { name: 'Message', exact: true }).click();
  const directResult = await openedDirect;
  assert.deepEqual(directResult.request().postDataJSON(), { recipientId: creator.user.id });
  const directPath = `/chat/${(await directResult.json()).data.id}`;
  await member.page.waitForURL((url) => url.pathname === directPath);
  await member.page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  const sharedLink = `https://example.test/contact-${suffix}`;
  await send(member.page, sharedLink);
  const directId = directPath.split('/').at(-1);
  const sharedPhotoId = randomUUID();
  await member.page.route(`**/api/conversations/direct/${creator.user.id}/shared?**`, (route) => {
    if (new URL(route.request().url()).searchParams.get('kind') !== 'photos') return route.continue();
    return route.fulfill({ json: { success: true, data: {
      conversationId: directId, hasMore: false, nextCursor: null,
      items: [{ id: sharedPhotoId, attachmentId: sharedPhotoId, createdAt: new Date().toISOString(), links: [] }],
    } } });
  });
  await member.page.route(`**/api/conversations/${directId}/attachments/${sharedPhotoId}`, (route) =>
    route.fulfill({ contentType: 'image/png', body: avatarImage }));
  await member.page.getByRole('button', { name: `Contact info: ${creator.user.name}` }).click();
  const directInfo = member.page.getByRole('dialog', { name: 'Contact Info' });
  await directInfo.getByRole('button', { name: /View photo from/ }).click();
  await directInfo.getByRole('img', { name: /Shared photo from/ }).waitFor();
  await directInfo.getByRole('button', { name: 'Links', exact: true }).click();
  await directInfo.locator(`a[href="${sharedLink}"]`).waitFor();
  await directInfo.getByRole('button', { name: 'Close', exact: true }).click();
  await member.page.goto(chat);
  const returnedInfo = await info(member.page);
  await action(returnedInfo, creator.user, 'Contact Info');
  await contactSheet.getByRole('button', { name: 'Links', exact: true }).click();
  await contactSheet.locator(`a[href="${sharedLink}"]`).waitFor();
  await contactSheet.getByRole('button', { name: 'Message', exact: true }).click();
  await member.page.waitForURL((url) => url.pathname === directPath);
  await creator.page.goto(directPath);
  await creator.page.getByRole('button', { name: `Contact info: ${member.user.name}` }).click();
  const desktopInfo = creator.page.getByRole('dialog', { name: 'Contact Info' });
  const desktopBounds = await desktopInfo.boundingBox();
  assert.ok(desktopBounds);
  assert.ok(Math.abs(desktopBounds.x + desktopBounds.width - 1280) < 1);
  assert.ok(desktopBounds.width < 500);
  await desktopInfo.getByRole('button', { name: 'Close', exact: true }).click();
  await creator.page.goto(chat);
  await member.page.goto(chat);
  console.log('Contact Info: shared photo preview, shared links from both entry points, permission checks, and direct chat reuse passed.');

  const adminInfo = await info(admin.page);
  await role(adminInfo, admin.user.name, 'ADMIN').waitFor();
  await action(adminInfo, creator.user, 'Dismiss as admin');
  await role(adminInfo, creator.user.name, 'MEMBER').waitFor();
  await action(adminInfo, creator.user, 'Make admin');
  await role(adminInfo, creator.user.name, 'ADMIN').waitFor();
  await adminInfo.getByRole('button', { name: 'Edit group name' }).click();
  await adminInfo.getByRole('textbox', { name: 'Group name' }).fill(renamed);
  await adminInfo.getByRole('button', { name: 'Save group name' }).click();
  await adminInfo.getByRole('heading', { name: renamed, exact: true }).waitFor();
  await creator.page.getByRole('button', { name: `Group info: ${renamed}`, exact: true }).waitFor();
  await adminInfo.getByRole('button', { name: 'Close', exact: true }).click();
  console.log('FT23: group creation, role changes, cross-session rename and permission boundaries passed.');

  async function archiveAction(page, label) {
    await page.getByRole('button', { name: `Chat actions for ${renamed}` }).click();
    await page.getByRole('menuitem', { name: label, exact: true }).click();
  }

  const groupLink = (page) => page.getByRole('link', { name: new RegExp(renamed) });
  await Promise.all([member.page.goto('/chats'), secondSession.page.goto('/chats')]);
  await Promise.all([groupLink(member.page).waitFor(), groupLink(secondSession.page).waitFor()]);
  await archiveAction(member.page, 'Archive chat');
  await Promise.all([
    groupLink(member.page).waitFor({ state: 'hidden' }),
    groupLink(secondSession.page).waitFor({ state: 'hidden' }),
  ]);
  await groupLink(creator.page).waitFor();
  for (const page of [member.page, secondSession.page]) {
    await page.getByRole('button', { name: 'Archived chats' }).click();
    await groupLink(page).waitFor();
  }
  await archiveAction(member.page, 'Unarchive chat');
  await Promise.all([
    groupLink(member.page).waitFor({ state: 'hidden' }),
    groupLink(secondSession.page).waitFor({ state: 'hidden' }),
  ]);
  await groupLink(creator.page).waitFor();

  await secondSession.page.getByRole('button', { name: 'Back to chats' }).click();
  await groupLink(secondSession.page).waitFor();
  const memberCookies = await secondSession.context.cookies();
  const switched = await secondSession.context.request.post('/api/auth/login', {
    headers, data: { email: emails[0], password },
  });
  assert.equal(switched.status(), 200);
  await archiveAction(secondSession.page, 'Archive chat');
  await secondSession.page.getByText('This tab is signed in to a different account. Reload and try again.').waitFor();
  for (const { context } of [creator, member]) {
    const result = await context.request.get(group);
    assert.equal(result.status(), 200);
    assert.equal((await result.json()).data.archived, false);
  }
  await secondSession.context.addCookies(memberCookies);
  await member.page.goto(chat);
  console.log('Group archive state synced across the member’s sessions without changing the creator’s state. A stale tab was rejected.');

  await send(creator.page, before);
  await message(member.page, before).waitFor();
  await member.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Private draft');
  const secondPage = secondSession.page;
  let pauseSecondSocket = false;
  let secondSocket;
  let secondJoin = Promise.withResolvers();
  await secondPage.routeWebSocket('**/socket.io/**', (socket) => {
    if (pauseSecondSocket) {
      void socket.close();
      return;
    }
    secondSocket = socket;
    const remote = socket.connectToServer();
    let joinAck;
    socket.onMessage((frame) => {
      const call = typeof frame === 'string' && frame.match(/^42\/chat,(\d+)\["conversation:join"/);
      if (call) joinAck = call[1];
      remote.send(frame);
    });
    remote.onMessage((frame) => {
      if (typeof frame === 'string' && frame.startsWith(`43/chat,${joinAck}[{"success":true`)) secondJoin.resolve();
      if (typeof frame === 'string' && frame.startsWith('42/chat,["message:new"') && frame.includes(after)) afterEvent.resolve();
      socket.send(frame);
    });
  });
  await secondPage.route(`**${group}/messages?limit=30`, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (!data.data?.items.some(({ content }) => content === before)) {
      await route.fulfill({ response });
      return;
    }
    held.resolve();
    await release.promise;
    try { await route.fulfill({ response }); } catch { /* The browser may have already canceled the request. */ }
    delivered.resolve();
  });
  await secondPage.goto(chat);
  await withinDeadline(held.promise, 'Expected an authorized history response to hold');

  async function removeMember(watchSecondSession = true) {
    const dialog = await info(admin.page);
    await action(dialog, member.user, 'Remove from group');
    const confirmation = admin.page.getByRole('dialog').last();
    await confirmation.getByRole('button', { name: 'Remove from group', exact: true }).click();
    await member.page.getByText(unavailable).waitFor();
    if (watchSecondSession) await secondPage.getByText(unavailable).waitFor();
    assert.equal(await member.page.getByRole('textbox', { name: 'Message', exact: true }).count(), 0);
    assert.equal((await member.context.request.get(`${group}/messages`)).status(), 404);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  }

  async function addMember(watchSecondSession = true) {
    const dialog = await info(admin.page);
    await dialog.getByRole('button', { name: 'Add members', exact: true }).click();
    await pick(admin.page.getByRole('dialog').last(), member.user);
    await role(dialog, member.user.name, 'MEMBER').waitFor();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    for (const page of watchSecondSession ? [member.page, secondPage] : [member.page]) {
      const composer = page.getByRole('textbox', { name: 'Message', exact: true });
      await composer.waitFor();
      assert.equal(await composer.inputValue(), '');
      assert.equal(await message(page, before).count(), 0);
    }
  }

  await removeMember();
  await addMember();
  release.resolve();
  await withinDeadline(delivered.promise, 'Expected the held response to be released');
  await secondPage.getByRole('heading', { name: 'No messages yet', exact: true }).waitFor();
  console.log('FT24: two sessions purged the revoked group and ignored the late history response after rejoin.');

  const firstRejoin = (await (await member.context.request.get(group)).json()).data;
  const secondComposer = secondPage.getByRole('textbox', { name: 'Message', exact: true });
  await secondComposer.fill('Draft before reconnect');
  assert.ok(secondSocket);
  pauseSecondSocket = true;
  await secondSocket.close();
  await removeMember(false);
  await addMember(false);
  const secondRejoin = (await (await member.context.request.get(group)).json()).data;
  assert.equal(secondRejoin.joinedAfterSequence, firstRejoin.joinedAfterSequence);
  assert.notEqual(secondRejoin.membershipJoinedAt, firstRejoin.membershipJoinedAt);
  pauseSecondSocket = false;
  await secondPage.locator('textarea[aria-label="Message"]').and(secondPage.locator('textarea:placeholder-shown')).waitFor();
  assert.equal(await secondComposer.inputValue(), '');

  await removeMember();
  await send(creator.page, gap);
  secondJoin = Promise.withResolvers();
  await addMember();
  await withinDeadline(secondJoin.promise, 'Expected the second session to rejoin the Socket.IO room');
  await send(creator.page, after);
  await withinDeadline(afterEvent.promise, 'Expected a real-time message after rejoin');
  for (const page of [member.page, secondPage]) {
    await message(page, after).waitFor();
    assert.equal(await message(page, before).count(), 0);
    assert.equal(await message(page, gap).count(), 0);
  }
  console.log('FT25: rejoining at the same sequence refreshed membership. Prior history stayed hidden and new messages reached both sessions.');

  async function leaveGroup(account, lastAdmin = false) {
    const dialog = await info(account.page);
    await dialog.getByRole('button', { name: 'Exit group', exact: true }).click();
    const confirmation = account.page.getByRole('dialog').last();
    if (lastAdmin) await confirmation.getByText('Another member will become an admin when you exit.').waitFor();
    await confirmation.getByRole('button', { name: 'Exit group', exact: true }).click();
    await account.page.waitForURL('**/chats');
    assert.equal((await account.context.request.get(group)).status(), 404);
  }

  await leaveGroup(creator);
  const promotedInfo = await info(member.page);
  await role(promotedInfo, member.user.name, 'MEMBER').waitFor();
  await leaveGroup(admin, true);
  await role(promotedInfo, member.user.name, 'ADMIN').waitFor();
  await promotedInfo.getByRole('button', { name: 'Edit group name' }).waitFor();
  console.log('Admins can leave, and the last admin departure promotes a member in real time.');
} finally {
  release.resolve();
  await browser.close();
}
