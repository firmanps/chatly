import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const origin = process.env.APP_ORIGIN || 'http://localhost:3000';
const id = '4b24804e-63e4-46f2-aaa0-e8afdeabe665';
const date = '2026-12-12T08:00:00.000Z';
const alice = { id: 'alice', name: 'Alice Example', username: 'alice', avatar: null };
const bob = { id: 'bob', name: 'Bob Example', username: 'bob', avatar: null };
const xss = '<img src=x onerror="window.__chatlyXss=true">';
const executables = process.env.CHATLY_CHROMIUM_PATH
  ? [['configured Chromium', process.env.CHATLY_CHROMIUM_PATH]]
  : process.platform === 'win32'
    ? [
      ['Google Chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe'],
      ['Microsoft Edge', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'],
    ].filter(([, path]) => existsSync(path))
    : [['Chromium', undefined]];

const collection = (items) => ({ items, nextCursor: null, hasMore: false });
const conversation = {
  id, type: 'DIRECT', name: null, participants: [alice, bob], archived: false,
  joinedAfterSequence: '0', clearedThroughSequence: '0', readPointers: [], unreadCount: 1,
  createdAt: date, lastMessageAt: date,
  lastMessage: { id: 'message-1', senderId: bob.id, type: 'TEXT', content: xss, createdAt: date, deletedAt: null },
};
const message = {
  id: 'message-1', conversationId: id, clientMessageId: '27f59558-b7f2-4dbc-ab63-c5dd66bb864b',
  senderId: bob.id, sequence: '1', type: 'TEXT', content: xss, createdAt: date,
  editedAt: null, deletedAt: null, replyToId: null, replyTo: null,
};

function ok(route, data, status = 200) {
  return route.fulfill({ status, json: { success: true, data } });
}

async function auditPage(page, label) {
  const result = await page.evaluate(() => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && box.width > 0 && box.height > 0;
    };
    const name = (element) => {
      const labelled = element.getAttribute('aria-labelledby');
      const label = element.id ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`) : element.closest('label');
      return element.getAttribute('aria-label') || (labelled && labelled.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(' ')) ||
        label?.textContent || element.getAttribute('alt') || element.textContent || element.getAttribute('placeholder') || '';
    };
    const unnamed = [...document.querySelectorAll('button,a[href],input:not([type="hidden"]),textarea,select')]
      .filter((element) => visible(element) && !element.hasAttribute('disabled') && !name(element).trim())
      .map((element) => element.outerHTML.slice(0, 180));
    const imagesWithoutAlt = [...document.querySelectorAll('img')]
      .filter((element) => visible(element) && !element.hasAttribute('alt'))
      .map((element) => element.outerHTML.slice(0, 180));
    const ids = [...document.querySelectorAll('[id]')].map((element) => element.id).filter(Boolean);
    const duplicateIds = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
    return {
      unnamed,
      imagesWithoutAlt,
      duplicateIds,
      horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
      headings: document.querySelectorAll('h1,[role="heading"][aria-level="1"]').length,
    };
  });
  assert.deepEqual(result.unnamed, [], `${label}: visible controls need accessible names`);
  assert.deepEqual(result.imagesWithoutAlt, [], `${label}: images need alt text`);
  assert.deepEqual(result.duplicateIds, [], `${label}: IDs must be unique`);
  assert.ok(result.horizontalOverflow <= 1, `${label}: no horizontal viewport overflow`);
  assert.ok(result.headings >= 1, `${label}: page needs a level-one heading`);
}

async function runBrowser(label, executablePath) {
  const browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
  await context.addCookies([{ url: origin, name: 'chatlySession', value: '1' }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const browserRequests = [];
  page.on('request', (request) => browserRequests.push(request.url()));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/auth/me') return ok(route, { ...alice, email: 'alice@example.test', emailVerifiedAt: date });
    if (url.pathname === '/api/auth/google/status') return ok(route, { linked: false, hasPassword: true });
    if (url.pathname === '/api/conversations/archived/unread-count') return ok(route, { count: 0 });
    if (url.pathname === '/api/conversations') return ok(route, collection([conversation]));
    if (url.pathname === `/api/conversations/${id}`) return ok(route, conversation);
    if (url.pathname === `/api/conversations/${id}/messages`) {
      if (request.method() === 'GET') return ok(route, collection(url.searchParams.has('afterSequence') ? [] : [message]));
    }
    if (url.pathname === `/api/conversations/${id}/read`) return ok(route, { conversationId: id, userId: alice.id, sequence: '1' });
    return route.fulfill({ status: 404, json: { success: false, message: 'Not mocked' } });
  });

  try {
    await page.goto(`${origin}/chat/${id}`);
    await page.getByRole('heading', { name: bob.name }).waitFor();
    await page.getByRole('list', { name: 'Messages' }).getByText(xss, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__chatlyXss === true), false, `${label}: message content must remain text`);
    assert.equal(await page.locator('img[src="x"]').count(), 0, `${label}: XSS markup must not become DOM`);
    for (const viewport of [{ width: 360, height: 740 }, { width: 768, height: 820 }, { width: 1280, height: 820 }]) {
      await page.setViewportSize(viewport);
      await auditPage(page, `${label} chat ${viewport.width}px`);
      const composer = await page.getByRole('textbox', { name: 'Message', exact: true }).boundingBox();
      assert.ok(composer && composer.y + composer.height <= viewport.height, `${label}: composer remains in viewport`);
    }

    await page.setViewportSize({ width: 360, height: 740 });
    await page.getByRole('button', { name: 'Attach image' }).focus();
    await page.keyboard.press('Tab');
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'BODY', `${label}: keyboard focus must advance`);

    await page.goto(`${origin}/search`);
    await page.getByRole('textbox', { name: 'Search by username' }).waitFor();
    await auditPage(page, `${label} search 360px`);
    await page.goto(`${origin}/profile`);
    await page.getByRole('heading', { name: 'Profile' }).waitFor();
    await auditPage(page, `${label} profile 360px`);

    const publicOrigin = new URL(origin).origin;
    assert.equal(browserRequests.some((url) => {
      const request = new URL(url);
      return request.origin !== publicOrigin && /(?:127\.0\.0\.1|localhost):4002/.test(request.host);
    }), false, `${label}: browser must not contact the internal NestJS origin`);
    console.log(`${label}: accessibility, XSS, same-origin network and 360/768/1280 responsive checks passed.`);
  } finally {
    await context.close();
    await browser.close();
  }
}

assert.ok(executables.length, 'Configure a Chromium browser for the Phase 7 smoke test.');
for (const [label, executablePath] of executables) await runBrowser(label, executablePath);
