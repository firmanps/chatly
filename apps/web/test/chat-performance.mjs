import { chromium } from 'playwright-core';
import { performance } from 'node:perf_hooks';

// Run against a local Next server. All private REST data is synthetic.
const origin = process.env.APP_ORIGIN || 'http://localhost:3000';
const browser = await chromium.launch({
  executablePath: process.env.CHATLY_CHROMIUM_PATH ||
    (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined),
});
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  await context.addCookies([{ url: origin, name: 'chatlySession', value: '1' }]);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const session = { id: 'self', name: 'Self', username: 'self', avatar: null };
  const date = new Date().toISOString();
  const rooms = Array.from({ length: 100 }, (_, i) => ({
    id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'),
    type: 'DIRECT', name: null, archived: false, unreadCount: 0, createdAt: date, lastMessageAt: date,
    participants: [session, { id: 'peer' + i, name: 'Peer ' + i, avatar: null }], lastMessage: null,
  }));
  const collection = (items) => ({ items, hasMore: false, nextCursor: null });
  let requests = 0;
  page.on('request', () => requests++);
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const room = rooms.find(({ id }) => path.includes(id));
    let data;
    if (path.endsWith('/auth/me')) data = session;
    else if (path.endsWith('/archived/unread-count')) data = { count: 0 };
    else if (path.endsWith('/conversations')) data = collection(rooms);
    else if (room && path.endsWith(room.id)) data = room;
    else if (room && path.endsWith('/messages')) data = collection(Array.from({ length: 200 }, (_, i) => ({
      id: 'm' + i, clientMessageId: 'c' + i, sequence: String(200 - i), conversationId: room.id,
      senderId: room.participants[1].id, type: 'TEXT', content: 'Message ' + i, createdAt: date,
      editedAt: null, deletedAt: null,
    })));
    else if (room && path.endsWith('/read')) data = { conversationId: room.id, userId: session.id, sequence: '200' };
    return route.fulfill({ status: data ? 200 : 404, json: { success: Boolean(data), data } });
  });
  await page.goto(origin + '/chat/' + rooms[0].id);
  const oldest = page.getByRole('list', { name: 'Messages' }).getByText('Message 199', { exact: true });
  await oldest.waitFor({ state: 'attached' });
  const initialRequests = requests;
  const samples = [];
  const readMetrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  await page.getByRole('textbox', { name: 'Message', exact: true }).focus();
  const start = await readMetrics();
  for (let i = 0; i < 35; i++) {
    const t = performance.now();
    await page.keyboard.type('x');
    await page.evaluate(() => new Promise(requestAnimationFrame));
    samples.push(performance.now() - t);
  }
  const end = await readMetrics();
  samples.sort((a, b) => a - b);
  const navigation = [];
  for (const room of [rooms[1], rooms[0]]) {
    const before = requests;
    const t = performance.now();
    await page.locator('a[href="/chat/' + room.id + '"]').click();
    await page.getByRole('heading', { name: room.participants[1].name, exact: true }).waitFor();
    await oldest.waitFor({ state: 'attached' });
    navigation.push({ ms: Math.round(performance.now() - t), requests: requests - before });
  }
  console.log(JSON.stringify({ initialRequests, navigation, keyToFrameMs: { p50: samples[17], p95: samples[33] },
    rendererTaskMs: (end.TaskDuration - start.TaskDuration) * 1000, jsHeapMiB: end.JSHeapUsedSize / 1048576 }));
} finally {
  await browser.close();
}
