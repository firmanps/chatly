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
const sizes = [[320,568],[375,667],[390,844],[430,932],[540,720],[640,800],[768,1024],[1024,768],
  [1280,720],[1366,768],[1440,900],[1920,1080],[2560,1440],[3440,1440],[844,390],[390,320]];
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
  let group = false;
  page.on('request', (request) => browserRequests.push(request.url()));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/auth/me') return ok(route, { ...alice, email: 'alice@example.test', emailVerifiedAt: date });
    if (url.pathname === '/api/auth/google/status') return ok(route, { linked: false, hasPassword: true });
    if (url.pathname === '/api/conversations/archived/unread-count') return ok(route, { count: 0 });
    if (url.pathname === '/api/conversations') return ok(route, collection([conversation]));
    if (url.pathname === `/api/conversations/${id}`) return ok(route, group ? {
      ...conversation, type: 'GROUP', name: 'Test group', myRole: 'ADMIN',
      participants: [alice, bob].map(user => ({ ...user, role: 'ADMIN' })),
    } : conversation);
    if (url.pathname === `/api/conversations/${id}/messages`) {
      if (request.method() === 'GET') return ok(route, collection(url.searchParams.has('afterSequence') ? [] : [
        { ...message, id: 'long', clientMessageId: 'long', sequence: '3', content: 'W'.repeat(4000) },
        { ...message, id: 'image', clientMessageId: 'image', sequence: '2', type: 'IMAGE', content: null,
          attachment: { id: 'asset', url: `/conversations/${id}/attachments/asset`, width: 4096, height: 3072 } }, message]));
    }
    if (url.pathname.endsWith('/attachments/asset')) return route.fulfill({ contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="3072"><rect width="100%" height="100%" fill="green"/></svg>' });
    if (url.pathname === `/api/conversations/${id}/read`) return ok(route, { conversationId: id, userId: alice.id, sequence: '1' });
    return route.fulfill({ status: 404, json: { success: false, message: 'Not mocked' } });
  });

  try {
    await page.goto(`${origin}/chat/${id}`);
    await page.getByRole('heading', { name: bob.name }).waitFor();
    await page.getByRole('list', { name: 'Messages' }).getByText(xss, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__chatlyXss === true), false, `${label}: message content must remain text`);
    assert.equal(await page.locator('img[src="x"]').count(), 0, `${label}: XSS markup must not become DOM`);
    const draft = page.getByRole('textbox', { name: 'Message', exact: true });
    await draft.fill('Unsent draft');
    for (const [width, height] of sizes) {
      const viewport = { width, height };
      await page.setViewportSize(viewport);
      await auditPage(page, `${label} chat ${viewport.width}px`);
      const composer = await page.getByRole('textbox', { name: 'Message', exact: true }).boundingBox();
      assert.ok(composer && composer.y + composer.height <= viewport.height, `${label}: composer remains in viewport`);
      assert.equal(await draft.inputValue(), 'Unsent draft');
      assert.equal(await page.locator('.chat-list-header').isVisible(), width >= 768);
      assert.ok(await page.locator('.wallpaper [data-slot="scroll-area-viewport"]').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    assert.ok(await page.evaluate(() => visualViewport.scale > 1));
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await page.getByRole('button', { name: /contact info/i }).click();
    async function checkPanel() {
      for (const [width, height] of sizes) {
        await page.setViewportSize({width, height});
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const box = await page.locator('[data-info-panel]').boundingBox();
        assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
          `Info panel at ${width}x${height}: ${JSON.stringify(box)}`);
      }
      await page.keyboard.press('Escape');
    }
    await checkPanel();
    assert.equal(await draft.inputValue(), 'Unsent draft');
    group = true;
    await page.reload();
    await page.getByRole('button', { name: /group info/i }).first().click();
    await checkPanel();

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
    await page.setViewportSize({ width: 1920, height: 900 });
    for (const path of ['/chats', '/search', '/profile', '/chats']) {
      await page.locator(`.bottom-nav:visible a[href="${path}"]`).click();
      await page.waitForURL(origin + path);
      const screen = page.locator('.workspace-screen:visible');
      const header = screen.locator('header:visible').first();
      await header.waitFor();
      const shell = await screen.boundingBox();
      const rail = await screen.locator('.bottom-nav:visible').boundingBox();
      const content = await header.boundingBox();
      assert.ok(shell && shell.x === 0 && shell.width === 1920, path + ' fills desktop');
      assert.ok(rail && content && Math.abs(content.x - rail.x - rail.width) <= 1, path + ' clears navigation rail');
    }
    for (const path of ['/chats','/profile','/search','/login','/register','/forgot-password','/verify','/reset-password']) {
      if (path === '/login') await context.clearCookies();
      if (path === '/verify' || path === '/reset-password') await page.evaluate(type => sessionStorage.setItem('chatly:auth-flow',
        JSON.stringify({type, email:'alice@example.test', registrationId:'fixture', resendAt:0})), path === '/verify' ? 'verify' : 'reset');
      await page.goto(origin + path);
      await page.locator('h1').first().waitFor({state:'attached'});
      assert.equal(new URL(page.url()).pathname, path);
      for (const [width,height] of sizes) {
        await page.setViewportSize({width,height});
        await auditPage(page, `${label} ${path} ${width}x${height}`);
      }
    }

    const publicOrigin = new URL(origin).origin;
    assert.equal(browserRequests.some((url) => {
      const request = new URL(url);
      return request.origin !== publicOrigin && /(?:127\.0\.0\.1|localhost):4002/.test(request.host);
    }), false, `${label}: browser must not contact the internal NestJS origin`);
    console.log(`${label}: responsive matrix, draft, info panels, accessibility, XSS and same-origin network checks passed.`);
  } finally {
    await context.close();
    await browser.close();
  }
}

assert.ok(executables.length, 'Configure a Chromium browser for the Phase 7 smoke test.');
for (const [label, executablePath] of executables) await runBrowser(label, executablePath);
