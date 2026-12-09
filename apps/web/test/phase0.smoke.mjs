import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const { APP_ORIGIN, CHATLY_SMOKE_EMAIL: email, CHATLY_SMOKE_PASSWORD: password } = process.env;
assert.ok(
  APP_ORIGIN && email && password,
  'Set APP_ORIGIN and CHATLY_SMOKE_EMAIL/PASSWORD for a verified development account',
);
const proxy = new URL(APP_ORIGIN);
assert.ok(
  ['http:', 'https:'].includes(proxy.protocol) && APP_ORIGIN === proxy.origin,
  'APP_ORIGIN must be the HTTP(S) origin of the local same-origin proxy',
);
const { origin } = proxy;

const browser = await chromium.launch(
  process.env.CHATLY_CHROMIUM_PATH
    ? { executablePath: process.env.CHATLY_CHROMIUM_PATH }
    : { channel: 'chrome' },
);
let context;
let sessionOpen = false;
try {
  context = await browser.newContext();
  const page = await context.newPage();
  const observedOrigins = new Set();
  page.on('request', (request) => observedOrigins.add(new URL(request.url()).origin));
  await page.goto(`${origin}/login`);
  assert.equal(
    await page.getByRole('link', { name: 'Continue with Google' }).getAttribute('href'),
    '/api/auth/google',
  );

  // Backend operator endpoints stay outside the local proxy's public routes.
  assert.equal((await context.request.get(`${origin}/docs-json`)).status(), 404);
  assert.equal((await context.request.get(`${origin}/health/ready`)).status(), 404);
  assert.equal((await context.request.get(`${origin}/api/auth/unknown`)).status(), 404);
  assert.equal((await context.request.get(`${origin}/api/auth/login`)).status(), 404);

  const denied = await page.evaluate(
    async () => (await fetch('/api/auth/logout', { method: 'POST' })).status,
  );
  assert.equal(denied, 403);

  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  const login = page.waitForResponse(
    (response) =>
      response.url() === `${origin}/api/auth/login` && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  const loginResponse = await login;
  assert.equal(loginResponse.status(), 200);
  sessionOpen = true;
  assert.equal(
    (await loginResponse.headersArray()).filter(({ name }) => name.toLowerCase() === 'set-cookie')
      .length,
    3,
  );
  await page.waitForURL('**/chats');

  const sessionCookies = await context.cookies();
  assert.ok(
    sessionCookies.some(
      ({ name, path, httpOnly }) => name === 'accessToken' && path === '/' && httpOnly,
    ),
  );
  const originalRefresh = sessionCookies.find(({ name }) => name === 'refreshToken');
  assert.ok(originalRefresh?.httpOnly);
  assert.equal(originalRefresh.path, '/api/auth/refresh');
  assert.ok(
    !(await context.cookies(`${origin}/socket.io/`)).some(({ name }) => name === 'refreshToken'),
  );

  const profile = await context.request.get(`${origin}/api/auth/me`);
  assert.equal(profile.status(), 200);
  assert.equal(profile.headers()['cache-control'], 'private, no-store');
  assert.equal((await profile.json()).data.email, email);

  const secondTab = await context.newPage();
  await secondTab.goto(`${origin}/profile`);
  await secondTab.getByRole('heading', { name: 'Profile', exact: true }).waitFor();
  let refreshCount = 0;
  context.on('request', (request) => {
    if (request.url() === `${origin}/api/auth/refresh`) refreshCount++;
  });
  await context.clearCookies({ name: 'accessToken' });
  await Promise.all([page.goto(`${origin}/profile`), secondTab.reload()]);
  await Promise.all([page, secondTab].map((tab) =>
    tab.getByRole('heading', { name: 'Profile', exact: true }).waitFor(),
  ));
  assert.equal(refreshCount, 1);
  const rotated = (await context.cookies()).find(({ name }) => name === 'refreshToken');
  assert.ok(rotated);
  assert.equal(rotated.path, originalRefresh.path);
  assert.ok(rotated.value !== originalRefresh.value);

  const authOnly = process.argv.includes('--auth-only');
  const socketConnected = authOnly || await page.evaluate(
    () =>
      new Promise((resolve) => {
        const socketUrl = new URL('/socket.io/?EIO=4&transport=websocket', location.href);
        socketUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const socket = new WebSocket(socketUrl);
        function finish(connected) {
          clearTimeout(timer);
          socket.close();
          resolve(connected);
        }
        const timer = setTimeout(() => finish(false), 5000);
        socket.onerror = () => finish(false);
        socket.onmessage = ({ data }) => {
          if (data.startsWith('0')) socket.send('40/chat,');
          if (data === '2') socket.send('3');
          if (data.startsWith('40/chat,')) finish(true);
          if (data.startsWith('44/chat,')) finish(false);
        };
      }),
  );
  assert.equal(socketConnected, true);

  const logoutResponse = page.waitForResponse(
    (response) => response.url() === `${origin}/api/auth/logout`,
  );
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  assert.equal((await logoutResponse).status(), 200);
  await Promise.all([page.waitForURL('**/login'), secondTab.waitForURL('**/login')]);
  sessionOpen = false;
  assert.ok(
    !(await context.cookies()).some(({ name }) =>
      ['accessToken', 'refreshToken', 'chatlySession'].includes(name),
    ),
  );
  assert.equal((await context.request.get(`${origin}/api/auth/me`)).status(), 401);
  assert.deepEqual([...observedOrigins], [origin]);
  console.log(authOnly ? 'Phase 1 auth browser smoke passed' : 'Phase 0 browser smoke passed');
} finally {
  if (sessionOpen && context) {
    await context.request
      .post(`${origin}/api/auth/logout`, {
        headers: { Origin: origin, 'X-CSRF-Protection': '1' },
      })
      .catch(() => {});
  }
  await browser.close();
}
