import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { io as createClient } from 'socket.io-client';
import nextConfig from '../next.config.ts';
import { createDevGateway } from '../scripts/dev-gateway.mjs';

const requireFromApi = createRequire(new URL('../../api/package.json', import.meta.url));
const { Server: SocketServer } = requireFromApi('socket.io');
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const close = (server) => new Promise((resolve) => server.close(resolve));
function deadline(promise, label, timeout = 10_000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), timeout); }),
  ]).finally(() => clearTimeout(timer));
}

async function sourceFiles(path) {
  const entries = await readdir(path, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => {
    const child = `${path}/${entry.name}`;
    return entry.isDirectory() ? sourceFiles(child) : /\.(?:ts|tsx|mjs)$/.test(entry.name) ? [child] : [];
  }));
  return nested.flat();
}

test('global browser responses receive the Phase 7 security headers', async () => {
  const rules = await nextConfig.headers();
  assert.equal(rules.length, 1);
  assert.equal(rules[0].source, '/:path*');
  const headers = Object.fromEntries(rules[0].headers.map(({ key, value }) => [key.toLowerCase(), value]));
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['referrer-policy'], 'no-referrer');
  assert.match(headers['permissions-policy'], /camera=\(\)/);
  assert.match(headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(headers['content-security-policy'], /object-src 'none'/);
});

test('browser source does not embed an internal API origin or unsafe HTML rendering', async () => {
  const roots = ['app', 'components', 'lib', 'scripts'].map((part) => new URL(`../${part}/`, import.meta.url).pathname.slice(1));
  const files = (await Promise.all(roots.map(sourceFiles))).flat();
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /NEXT_PUBLIC_(?:API|SOCKET|BACKEND)/, file);
    assert.doesNotMatch(source, /https?:\/\/(?:127\.0\.0\.1|localhost):4002/, file);
    assert.doesNotMatch(source, /dangerouslySetInnerHTML/, file);
  }
});

test('same-origin gateway forwards WebSocket upgrade with only the access cookie', async () => {
  let upgradeRequest;
  const web = createServer((_request, response) => response.end('web'));
  const api = createServer((_request, response) => response.end('api'));
  api.on('upgrade', (request, socket) => {
    upgradeRequest = request;
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.end();
  });
  await Promise.all([listen(web), listen(api)]);
  const gateway = createDevGateway({ webPort: web.address().port, apiPort: api.address().port });
  await listen(gateway);
  try {
    const response = await new Promise((resolve, reject) => {
      const socket = connect(gateway.address().port, '127.0.0.1');
      let data = '';
      socket.setEncoding('utf8');
      socket.on('connect', () => socket.write([
        'GET /socket.io/?EIO=4&transport=websocket HTTP/1.1',
        `Host: 127.0.0.1:${gateway.address().port}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Origin: http://localhost:8080',
        'Cookie: refreshToken=private; accessToken=current; chatlySession=1',
        'X-Forwarded-For: attacker',
        '', '',
      ].join('\r\n')));
      socket.on('data', (chunk) => { data += chunk; });
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
    });
    assert.match(response, /^HTTP\/1\.1 101 /);
    assert.equal(upgradeRequest.headers.cookie, 'accessToken=current');
    assert.equal(upgradeRequest.headers.origin, 'http://localhost:8080');
    assert.equal(upgradeRequest.headers['x-forwarded-for'], undefined);
  } finally {
    gateway.closeAllConnections();
    web.closeAllConnections();
    api.closeAllConnections();
    await Promise.all([close(gateway), close(web), close(api)]);
  }
});

test('gateway failure is no-store and does not expose an upstream address', async () => {
  const gateway = createDevGateway({ webPort: 1, apiPort: 1 });
  await listen(gateway);
  try {
    const response = await fetch(`http://127.0.0.1:${gateway.address().port}/api/auth/me`);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await response.text(), /127\.0\.0\.1|localhost|4002/);
  } finally {
    gateway.closeAllConnections();
    await close(gateway);
  }
});

test('Socket.IO reconnects through the same-origin gateway after an upstream restart', async () => {
  const web = createServer((_request, response) => response.end('web'));
  let api = createServer();
  let socketServer = new SocketServer(api, { transports: ['websocket'] });
  let connections = 0;
  let receivedCookie;
  const observe = () => socketServer.on('connection', (socket) => {
    connections++;
    receivedCookie = socket.request.headers.cookie;
  });
  observe();
  await Promise.all([listen(web), listen(api)]);
  const apiPort = api.address().port;
  const gateway = createDevGateway({ webPort: web.address().port, apiPort });
  await listen(gateway);
  const client = createClient(`http://127.0.0.1:${gateway.address().port}`, {
    transports: ['websocket'],
    extraHeaders: { Cookie: 'refreshToken=private; accessToken=current' },
    reconnection: true,
    reconnectionDelay: 50,
    reconnectionDelayMax: 100,
    timeout: 1000,
  });
  try {
    await deadline(new Promise((resolve) => client.once('connect', resolve)), 'first gateway connection');
    assert.equal(receivedCookie, 'accessToken=current');
    const disconnected = new Promise((resolve) => client.once('disconnect', resolve));
    await new Promise((resolve) => socketServer.close(resolve));
    if (api.listening) await close(api);
    await deadline(disconnected, 'transport disconnect');

    api = createServer();
    socketServer = new SocketServer(api, { transports: ['websocket'] });
    observe();
    await new Promise((resolve) => api.listen(apiPort, '127.0.0.1', resolve));
    await deadline(new Promise((resolve) => client.once('connect', resolve)), 'automatic gateway reconnect');
    assert.equal(connections, 2);
    assert.equal(receivedCookie, 'accessToken=current');
  } finally {
    client.close();
    await new Promise((resolve) => socketServer.close(resolve));
    if (api.listening) await close(api);
    gateway.closeAllConnections();
    web.closeAllConnections();
    await Promise.all([close(gateway), close(web)]);
  }
});
