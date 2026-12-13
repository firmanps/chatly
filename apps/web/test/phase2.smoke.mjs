import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = process.env.APP_ORIGIN || 'http://localhost:3000';
const executablePath = process.env.CHATLY_CHROMIUM_PATH ||
  (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
const browser = await chromium.launch({ executablePath });
const id = '4b24804e-63e4-46f2-aaa0-e8afdeabe665';
const extraId = '27f59558-b7f2-4dbc-ab63-c5dd66bb864b';
const alice = { id: 'alice', name: 'Alice Lee', username: 'alice_lee', avatar: null };
const bob = { id: 'bob', name: 'Bob Smith', username: 'bob_smith', avatar: null };
const dana = { id: 'dana', name: 'Dana Davis', username: 'bob_dana', avatar: null };
const outsider = { id: 'outsider', name: 'Outside User', avatar: null };
const date = '2026-12-09T08:00:00.000Z';
const directRequests = [];
const conversationCursors = [];
const searchRequests = [];
let opened = false;
let releaseOldSearch;
const oldSearch = new Promise((resolve) => { releaseOldSearch = resolve; });

const ok = (route, data, status = 200) => route.fulfill({
  status, json: { success: true, data },
});
const collection = (items, nextCursor = null) => ({ items, nextCursor, hasMore: Boolean(nextCursor) });
const conversation = (peer, conversationId = id) => ({
  id: conversationId, type: 'DIRECT', name: null, participants: [peer],
  createdAt: date, lastMessageAt: date, unreadCount: 1,
  lastMessage: {
    id: 'latest', senderId: bob.id, type: 'TEXT', content: 'Private fixture',
    createdAt: date, deletedAt: null,
  },
});

async function session(account, viewport, searchFixture = false) {
  const context = await browser.newContext({ viewport });
  await context.addCookies([{ url: origin, name: 'chatlySession', value: '1' }]);
  const page = await context.newPage();
  const peer = account === bob ? alice : bob;
  let currentProfile = { ...account, email: `${account.id}@example.test`, emailVerifiedAt: date };
  let archived = false;
  let deleted = false;
  let readSequence = searchFixture ? '40' : '0';
  const messageAt = (sequence, content = `Incoming message ${sequence}`) => ({
    ...conversation(peer).lastMessage,
    id: `message-${sequence}`, conversationId: id, clientMessageId: `client-${sequence}`,
    senderId: peer.id, sequence: String(sequence), editedAt: null, content,
  });
  const directConversation = () => ({
    ...conversation(peer),
    archived,
    unreadCount: readSequence === '0' ? 2 : 0,
    readPointers: [{ userId: account.id, sequence: readSequence }],
  });
  await page.route('**/api/auth/me', (route) => ok(route, currentProfile));
  await page.route('**/api/auth/google/status', (route) => ok(route, { linked: false, hasPassword: true }));
  await page.route('**/api/users/me', (route) => {
    const payload = route.request().postDataJSON();
    assert.equal(route.request().headers()['x-csrf-protection'], '1');
    if (payload.username === 'taken_name') return route.fulfill({ status: 409, json: { success: false, message: 'Username is already taken' } });
    currentProfile = { ...currentProfile, ...payload };
    return ok(route, currentProfile);
  });
  await page.route('**/api/users/search?*', async (route) => {
    const { searchParams } = new URL(route.request().url());
    const term = searchParams.get('q');
    const cursor = searchParams.get('cursor');
    searchRequests.push([term, cursor]);
    if (term === 'bo') {
      await oldSearch;
      await ok(route, collection([{ id: 'old', name: 'Old search result', avatar: null }]))
        .catch(() => {});
      return;
    }
    await ok(route, cursor ? collection([dana]) : collection([peer], 'search-page-2'));
  });
  await page.route('**/api/conversations**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === '/api/conversations/archived/unread-count') {
      return ok(route, { count: archived && !deleted && readSequence === '0' ? 1 : 0 });
    }
    if (pathname === `/api/conversations/${id}/state`) {
      assert.equal(route.request().method(), 'PATCH');
      assert.equal(route.request().headers()['x-csrf-protection'], '1');
      const { action } = route.request().postDataJSON();
      archived = action === 'archive';
      if (action === 'delete') deleted = true;
      return ok(route, { conversationId: id, userId: account.id });
    }
    if (searchFixture && pathname.endsWith('/messages/search')) {
      const term = searchParams.get('q');
      if (term === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 850));
        return ok(route, collection([messageAt(10, 'Slow stale result')])).catch(() => {});
      }
      if (term !== 'trail') return ok(route, collection([]));
      return ok(route, searchParams.has('before')
        ? collection([messageAt(4, 'Old trail marker')])
        : collection([messageAt(12, 'Recent trail marker')], '12'));
    }
    if (searchFixture && pathname.endsWith('/messages')) {
      if (searchParams.has('afterSequence')) return ok(route, collection([]));
      const first = Number(searchParams.get('before') ?? '41') - 1;
      const items = Array.from({ length: Math.min(first, 30) }, (_, index) => {
        const sequence = first - index;
        return messageAt(sequence, sequence === 4 ? 'Old trail marker' : sequence === 12 ? 'Recent trail marker' : undefined);
      });
      const last = items.at(-1)?.sequence;
      return ok(route, collection(items, Number(last) > 1 ? last : null));
    }
    if (pathname.endsWith('/messages')) {
      return ok(route, collection(searchParams.has('afterSequence') ? [] : ['2', '1'].map((sequence) => ({
        ...conversation(peer).lastMessage,
        id: `message-${sequence}`,
        conversationId: id,
        clientMessageId: `client-${sequence}`,
        senderId: peer.id,
        sequence,
        editedAt: null,
        content: `Incoming message ${sequence}`,
      }))));
    }
    if (pathname === `/api/conversations/${id}/read`) {
      assert.equal(route.request().method(), 'POST');
      assert.equal(route.request().headers()['x-csrf-protection'], '1');
      assert.deepEqual(route.request().postDataJSON(), { sequence: '2' });
      readSequence = '2';
      return ok(route, { conversationId: id, userId: account.id, sequence: readSequence });
    }
    if (pathname === '/api/conversations/direct') {
      const recipient = route.request().postDataJSON().recipientId;
      assert.equal(recipient, peer.id);
      assert.equal(route.request().headers()['x-csrf-protection'], '1');
      directRequests.push([account.id, recipient]);
      const created = !opened;
      opened = true;
      return ok(route, { id, type: 'DIRECT', created }, created ? 201 : 200);
    }
    if (pathname === '/api/conversations') {
      conversationCursors.push(searchParams.get('cursor'));
      const term = searchParams.get('q');
      const onlyArchived = searchParams.get('archived') === '1';
      if (deleted || ((onlyArchived || !term) && onlyArchived !== archived)) return ok(route, collection([]));
      if (term) {
        const row = directConversation();
        if (term === 'old text') {
          assert.equal(onlyArchived, false);
          return ok(route, collection([
            { ...row, matchedMessage: 'An old text message' },
            { ...conversation(dana, extraId), archived: false, matchedMessage: 'An old text message from Dana' },
          ]));
        }
        return ok(route, collection(peer.name.toLowerCase().includes(term.toLowerCase()) ? [row] : []));
      }
      if (archived) return ok(route, collection([directConversation()]));
      const items = searchParams.has('cursor')
        ? collection([directConversation(), conversation(dana, extraId)])
        : collection([directConversation()], 'list-page-2');
      return ok(route, items);
    }
    if (account === outsider) {
      return route.fulfill({ status: 404, json: { success: false, message: 'Conversation not found' } });
    }
    return ok(route, directConversation());
  });
  return page;
}

try {
  const mobile = { width: 360, height: 740 };
  const desktop = { width: 1280, height: 820 };
  const first = await session(alice, mobile);
  await first.goto(`${origin}/profile`);
  const username = first.getByRole('textbox', { name: 'Username', exact: true });
  await username.fill('Taken_Name');
  await first.getByRole('button', { name: 'Save changes' }).click();
  await first.getByText('Username is already taken', { exact: true }).waitFor();
  await username.fill('New_Alice');
  await first.getByRole('button', { name: 'Save changes' }).click();
  await first.getByText('Profile updated.', { exact: true }).waitFor();
  assert.equal(await username.inputValue(), 'new_alice');
  await first.goto(`${origin}/chats`);
  await first.getByRole('link', { name: /Bob Smith/ }).getByLabel('2 unread messages').waitFor();
  const chatSearch = first.getByRole('textbox', { name: 'Search names or messages' });
  await chatSearch.waitFor({ state: 'visible' });
  assert.equal(await chatSearch.evaluate((input) => input === document.activeElement), false);
  const header = await first.getByRole('heading', { name: 'Chatly', exact: true }).boundingBox();
  const field = await chatSearch.boundingBox();
  assert.ok(field.y >= header.y + header.height);
  const actions = first.getByRole('button', { name: 'Chat actions for Bob Smith' });
  await actions.click();
  assert.deepEqual((await first.getByRole('menuitem').allTextContents()).map((item) => item.trim()), ['Archive chat', 'Delete chat']);
  await first.getByRole('menuitem', { name: 'Archive chat' }).click();
  await actions.waitFor({ state: 'hidden' });
  await chatSearch.fill('old text');
  const archivedResult = first.getByRole('link', { name: /Bob Smith/ });
  await archivedResult.getByText('Archived', { exact: true }).waitFor();
  await archivedResult.getByText('An old text message', { exact: true }).waitFor();
  const activeResult = first.getByRole('link', { name: /Dana Davis/ });
  await activeResult.getByText('An old text message from Dana', { exact: true }).waitFor();
  assert.equal(await activeResult.getByText('Archived', { exact: true }).count(), 0);
  await actions.click();
  await first.getByRole('menuitem', { name: 'Unarchive chat' }).waitFor();
  await first.keyboard.press('Escape');
  await chatSearch.press('Escape');
  await actions.waitFor({ state: 'hidden' });
  await first.getByRole('button', { name: /Archived chats.*1 chat with unread messages/ }).click();
  await actions.click();
  await first.getByRole('menuitem', { name: 'Unarchive chat' }).click();
  await first.getByText('No archived chats', { exact: true }).waitFor();
  await first.getByRole('button', { name: 'Back to chats' }).click();
  await first.getByRole('button', { name: 'Archived chats', exact: true }).waitFor();
  await actions.click();
  await first.getByRole('menuitem', { name: 'Delete chat' }).click();
  await first.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await actions.waitFor();
  await chatSearch.fill('old text');
  await first.getByText('An old text message', { exact: true }).waitFor();
  assert.equal(new URL(first.url()).pathname, '/chats');
  await chatSearch.fill('Bob');
  await first.getByText('An old text message', { exact: true }).waitFor({ state: 'hidden' });
  await first.getByRole('link', { name: /Bob Smith/ }).waitFor();
  await chatSearch.press('Escape');
  assert.equal(await chatSearch.inputValue(), '');
  assert.equal(await chatSearch.isVisible(), true);
  console.log('Chat search appears under the header without autofocus and searches in /chats.');
  await first.goto(`${origin}/search`);
  const search = first.getByRole('textbox', { name: 'Search by username' });
  await search.fill('B');
  await first.getByText('Enter at least two characters of a username to start a private conversation.').waitFor();
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(searchRequests.length, 0);
  const oldRequest = first.waitForRequest((request) => new URL(request.url()).searchParams.get('q') === 'bo');
  await search.fill('Bo');
  await oldRequest;
  await search.fill('@Bob');
  await first.getByText('@bob_smith', { exact: true }).waitFor();
  await first.getByRole('button', { name: bob.name }).waitFor();
  releaseOldSearch();
  await first.getByRole('button', { name: 'Load more' }).click();
  await first.getByRole('button', { name: dana.name }).waitFor();
  assert.ok(searchRequests.some(([term, cursor]) => term === 'bob' && cursor === 'search-page-2'));
  assert.equal(await first.getByText('Old search result').count(), 0);
  assert.equal(await first.getByRole('button', { name: bob.name }).count(), 1);
  await Promise.all([
    first.waitForResponse((response) => response.url().endsWith(`/conversations/${id}/read`) && response.ok()),
    first.getByRole('button', { name: bob.name }).click(),
  ]);
  await first.waitForURL(`**/chat/${id}`);
  await first.getByRole('heading', { name: bob.name }).waitFor();
  assert.equal(await first.getByRole('link', { name: 'Search users' }).isVisible(), false);
  await first.getByText('Incoming message 2').waitFor();
  await first.reload();
  await first.getByRole('heading', { name: bob.name }).waitFor();
  assert.ok(await first.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  const sidebarSearch = await first.locator('input[aria-label="Search names or messages"]').elementHandle();
  await first.getByRole('textbox', { name: 'Message', exact: true }).fill('Draft before returning to inbox');
  await first.getByRole('link', { name: 'Back', exact: true }).click();
  await first.waitForURL('**/chats');
  const bobRow = first.getByRole('link', { name: /Bob Smith/ });
  await bobRow.waitFor();
  assert.ok(await sidebarSearch.evaluate((input) => input.isConnected), 'Returning to chats preserves the sidebar DOM');
  await bobRow.getByLabel('2 unread messages').waitFor({ state: 'hidden' });
  console.log('Unread badge clears after the server confirms the visible messages were read.');
  await first.goBack();
  await first.getByRole('heading', { name: bob.name }).waitFor();
  assert.ok(await sidebarSearch.evaluate((input) => input.isConnected), 'Opening a conversation preserves the sidebar DOM');
  assert.equal(await first.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), 'Draft before returning to inbox');
  await sidebarSearch.dispose();
  await first.setViewportSize({ width: 768, height: 820 });
  assert.ok(await first.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  console.log('FT08: minimum length, stale search suppression, and cursor pagination passed.');

  const second = await session(bob, desktop);
  await second.goto(`${origin}/search`);
  await second.getByRole('textbox', { name: 'Search by username' }).fill('Alice');
  await second.getByRole('button', { name: alice.name }).click();
  await second.waitForURL(`**/chat/${id}`);
  await second.getByRole('heading', { name: alice.name }).waitFor();
  const list = second.getByRole('region', { name: 'Conversations' });
  await list.waitFor();
  await list.getByRole('link', { name: /Dana Davis/ }).waitFor();
  assert.ok(conversationCursors.includes('list-page-2'));
  assert.equal(await list.getByRole('button', { name: 'Load more' }).count(), 0);
  assert.equal(await list.getByRole('link', { name: /Alice Lee/ }).count(), 1);
  assert.ok(await second.locator('[data-chat-shell]').evaluate((el) => el.getBoundingClientRect().width > 800));
  assert.deepEqual(directRequests, [[alice.id, bob.id], [bob.id, alice.id]]);
  console.log('FT09: both accounts opened the same DIRECT ID; desktop list and detail are visible.');
  await second.getByRole('button', { name: 'Chat actions for Alice Lee' }).click();
  await second.getByRole('menuitem', { name: 'Delete chat' }).click();
  await second.getByRole('dialog').getByRole('button', { name: 'Delete chat' }).click();
  await second.waitForURL('**/chats');
  await second.getByRole('link', { name: /Alice Lee/ }).waitFor({ state: 'hidden' });
  console.log('Chat menu archives, restores and confirms account-only deletion.');

  const denied = await session(outsider, desktop);
  await denied.goto(`${origin}/chat/${id}`);
  await denied.getByRole('alert').getByText('This conversation is unavailable.').waitFor();
  assert.equal(await denied.getByText('Private fixture').count(), 0);
  console.log('FT18: 404 detail conceals private content, including a stale list row.');

  for (const viewport of [mobile, desktop]) {
    const page = await session(alice, viewport, true);
    await page.goto(`${origin}/chat/${id}`);
    const history = page.getByRole('main', { name: 'Message history' });
    await history.getByText('Incoming message 40', { exact: true }).waitFor();
    const scroller = page.locator('[data-slot=scroll-area-viewport]').filter({ has: history });
    const originalPosition = await scroller.evaluate((el) => {
      el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2);
      return el.scrollTop;
    });
    const open = page.getByRole('button', { name: 'Search in chat' });
    const input = page.getByRole('textbox', { name: 'Search messages' });
    await open.click();
    await input.fill('tr');
    await page.getByText('Enter at least three characters.', { exact: true }).waitFor();
    await input.press('Escape');
    assert.equal(await scroller.evaluate((el) => el.scrollTop), originalPosition);

    await open.click();
    const slowStarted = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname.endsWith('/messages/search') && url.searchParams.get('q') === 'slow';
    });
    await input.fill('slow');
    await slowStarted;
    await input.fill('missing');
    await page.getByText('No matching messages.', { exact: true }).waitFor();
    await input.fill('trail');
    await page.getByRole('button', { name: /Recent trail marker/ }).waitFor();
    assert.equal(await page.getByText('Slow stale result').count(), 0);
    await page.getByRole('button', { name: 'Load more results' }).click();
    const olderRequest = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname.endsWith('/messages') && url.searchParams.get('before') === '5';
    });
    await page.getByRole('button', { name: /Old trail marker/ }).click();
    await olderRequest;
    await history.locator('[data-search-target=true]').getByText('Old trail marker', { exact: true }).waitFor();
    const oldMessageVisible = await history.getByText('Old trail marker', { exact: true }).evaluate((message) => {
      const bounds = message.getBoundingClientRect();
      const viewportBounds = message.closest('[data-slot=scroll-area-viewport]').getBoundingClientRect();
      return bounds.top >= viewportBounds.top && bounds.bottom <= viewportBounds.bottom;
    });
    assert.equal(oldMessageVisible, true);
    await page.getByRole('button', { name: 'Jump to latest' }).click();
    await history.getByText('Incoming message 40', { exact: true }).waitFor();
    console.log(`Message search restores scroll and jumps to an unloaded result at ${viewport.width}px.`);
  }
} finally {
  releaseOldSearch();
  await browser.close();
}
