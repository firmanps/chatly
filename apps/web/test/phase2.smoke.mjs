import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = process.env.APP_ORIGIN || 'http://localhost:3000';
const executablePath = process.env.CHATLY_CHROMIUM_PATH ||
  (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
const browser = await chromium.launch({ executablePath });
const id = '4b24804e-63e4-46f2-aaa0-e8afdeabe665';
const extraId = '27f59558-b7f2-4dbc-ab63-c5dd66bb864b';
const alice = { id: 'alice', name: 'Alice Lee', avatar: null };
const bob = { id: 'bob', name: 'Bob Smith', avatar: null };
const dana = { id: 'dana', name: 'Dana Davis', avatar: null };
const outsider = { id: 'outsider', name: 'Outside User', avatar: null };
const date = '2026-12-09T08:00:00.000Z';
const directRequests = [];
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

async function session(account, viewport) {
  const context = await browser.newContext({ viewport });
  await context.addCookies([{ url: origin, name: 'chatlySession', value: '1' }]);
  const page = await context.newPage();
  const peer = account === bob ? alice : bob;
  await page.route('**/api/auth/me', (route) =>
    ok(route, { ...account, email: `${account.id}@example.test`, emailVerifiedAt: date }),
  );
  await page.route('**/api/users/search?*', async (route) => {
    const { searchParams } = new URL(route.request().url());
    const term = searchParams.get('q');
    const cursor = searchParams.get('cursor');
    searchRequests.push([term, cursor]);
    if (term === 'Bo') {
      await oldSearch;
      await ok(route, collection([{ id: 'old', name: 'Old search result', avatar: null }]))
        .catch(() => {});
      return;
    }
    await ok(route, cursor ? collection([dana]) : collection([peer], 'search-page-2'));
  });
  await page.route('**/api/conversations**', (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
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
      const items = searchParams.has('cursor')
        ? collection([conversation(peer), conversation(dana, extraId)])
        : collection([conversation(peer)], 'list-page-2');
      return ok(route, items);
    }
    if (account === outsider) {
      return route.fulfill({ status: 404, json: { success: false, message: 'Conversation not found' } });
    }
    return ok(route, conversation(peer));
  });
  return page;
}

try {
  const mobile = { width: 360, height: 740 };
  const desktop = { width: 1280, height: 820 };
  const first = await session(alice, mobile);
  await first.goto(`${origin}/search`);
  const search = first.getByRole('textbox', { name: 'Search by name' });
  await search.fill('B');
  await first.getByText('Enter at least two characters of a name to start a private conversation.').waitFor();
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(searchRequests.length, 0);
  const oldRequest = first.waitForRequest((request) => new URL(request.url()).searchParams.get('q') === 'Bo');
  await search.fill('Bo');
  await oldRequest;
  await search.fill('Bob');
  await first.getByRole('button', { name: bob.name }).waitFor();
  releaseOldSearch();
  await first.getByRole('button', { name: 'Load more' }).click();
  await first.getByRole('button', { name: dana.name }).waitFor();
  assert.ok(searchRequests.some(([term, cursor]) => term === 'Bob' && cursor === 'search-page-2'));
  assert.equal(await first.getByText('Old search result').count(), 0);
  assert.equal(await first.getByRole('button', { name: bob.name }).count(), 1);
  await first.getByRole('button', { name: bob.name }).click();
  await first.waitForURL(`**/chat/${id}`);
  await first.getByRole('heading', { name: bob.name }).waitFor();
  assert.equal(await first.getByRole('link', { name: 'Search users' }).isVisible(), false);
  await first.reload();
  await first.getByRole('heading', { name: bob.name }).waitFor();
  assert.ok(await first.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await first.getByRole('link', { name: 'Back', exact: true }).click();
  await first.waitForURL('**/chats');
  await first.goBack();
  await first.getByRole('heading', { name: bob.name }).waitFor();
  await first.setViewportSize({ width: 768, height: 820 });
  assert.ok(await first.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  console.log('FT08: minimum length, stale search suppression, and cursor pagination passed.');

  const second = await session(bob, desktop);
  await second.goto(`${origin}/search`);
  await second.getByRole('textbox', { name: 'Search by name' }).fill('Alice');
  await second.getByRole('button', { name: alice.name }).click();
  await second.waitForURL(`**/chat/${id}`);
  await second.getByRole('heading', { name: alice.name }).waitFor();
  const list = second.getByRole('region', { name: 'Conversations' });
  await list.waitFor();
  await list.getByRole('button', { name: 'Load more' }).click();
  await list.getByRole('link', { name: /Dana Davis/ }).waitFor();
  assert.equal(await list.getByRole('link', { name: /Alice Lee/ }).count(), 1);
  assert.ok(await second.locator('[data-chat-shell]').evaluate((el) => el.getBoundingClientRect().width > 800));
  assert.deepEqual(directRequests, [[alice.id, bob.id], [bob.id, alice.id]]);
  console.log('FT09: both accounts opened the same DIRECT ID; desktop list and detail are visible.');

  const denied = await session(outsider, desktop);
  await denied.goto(`${origin}/chat/${id}`);
  await denied.getByRole('alert').getByText('This conversation is unavailable.').waitFor();
  assert.equal(await denied.getByText('Private fixture').count(), 0);
  console.log('FT18: 404 detail conceals private content, including a stale list row.');
} finally {
  releaseOldSearch();
  await browser.close();
}
