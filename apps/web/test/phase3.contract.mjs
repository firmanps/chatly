import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { asTextPayload, mergeMessages, mergeReadPointer } from '../lib/chat-messages.ts';
import { relayAttachment, relayMessageMutation, relayMessages, relayRead, relaySharedContent } from '../lib/server/auth-bff.ts';
import { createDevGateway } from '../scripts/dev-gateway.mjs';

const origin = 'http://localhost:8080';
const id = '4b24804e-63e4-46f2-aaa0-e8afdeabe665';
const timestamp = '2026-12-09T09:00:00.000Z';
process.env.APP_ORIGIN = origin;
process.env.BACKEND_API_URL = 'http://127.0.0.1:4002';

test('shared content and private photos use the authenticated same-origin BFF', async (t) => {
  const makeRequest = (query = '') => {
    const nextUrl = new URL(`/api/shared?${query}`, origin);
    return Object.assign(new Request(nextUrl), {
      nextUrl, cookies: { get: () => ({ value: 'fixture' }) },
    });
  };
  let contentType = 'image/webp';
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    assert.equal(options.cache, 'no-store');
    if (url.pathname.endsWith('/shared')) {
      assert.deepEqual(Object.fromEntries(url.searchParams), { kind: 'photos', before: '12' });
      return Response.json({ success: true, data: { items: [] } });
    }
    assert.equal(url.pathname, `/conversations/${id}/attachments/${id}`);
    return new Response('fixture', { headers: { 'Content-Type': contentType } });
  });
  assert.equal((await relaySharedContent(makeRequest('kind=photos&kind=links'), id)).status, 400);
  assert.equal((await relayAttachment(makeRequest(), id, '../outside')).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await relaySharedContent(makeRequest('kind=photos&before=12&ignored=1'), id)).status, 200);
  const photo = await relayAttachment(makeRequest(), id, id);
  assert.equal(photo.headers.get('Content-Type'), 'image/webp');
  assert.equal(photo.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(photo.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.equal(await photo.text(), 'fixture');
  contentType = 'image/svg+xml';
  assert.equal((await relayAttachment(makeRequest(), id, id)).status, 502);
});

test('history uses exclusive cursors and the text fallback preserves its UUID', async (t) => {
  const text = asTextPayload(' hello ');
  const makeRequest = (query, method = 'GET') => {
    const nextUrl = new URL(`/api/conversations/${id}/messages?${query}`, origin);
    return Object.assign(new Request(nextUrl, {
      method,
      ...(method === 'POST' && {
        headers: { Origin: origin, 'X-CSRF-Protection': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify(text),
      }),
    }), { nextUrl, cookies: { get: (name) => ({ value: name === 'accessToken' ? 'fixture' : 'ignored' }) } });
  };
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, `/conversations/${id}/messages`);
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    if (options.method === 'GET') {
      assert.deepEqual(Object.fromEntries(url.searchParams), { afterSequence: '9007199254740993', limit: '100' });
    } else {
      assert.equal(options.headers.get('X-CSRF-Protection'), '1');
      assert.deepEqual(JSON.parse(new TextDecoder().decode(options.body)), text);
    }
    return Response.json({ success: true, data: {} });
  });
  assert.equal((await relayMessages(makeRequest('before=4&afterSequence=2'), id)).status, 400);
  assert.equal((await relayMessages(makeRequest('limit=30&limit=100'), id)).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  const page = await relayMessages(makeRequest('afterSequence=9007199254740993&limit=100&ignored=1'), id);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await relayMessages(makeRequest('', 'POST'), id)).status, 200);
});

test('in-chat search forwards only the search term and pagination through the access cookie', async (t) => {
  const request = (query, method = 'GET') => {
    const nextUrl = new URL(`/api/conversations/${id}/messages/search?${query}`, origin);
    return Object.assign(new Request(nextUrl, { method }), {
      nextUrl, cookies: { get: (name) => ({ value: name === 'accessToken' ? 'fixture' : 'ignored' }) },
    });
  };
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, `/conversations/${id}/messages/search`);
    assert.deepEqual(Object.fromEntries(url.searchParams), { q: 'old trail', before: '20', limit: '10' });
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    return Response.json({ success: true, data: { items: [], hasMore: false, nextCursor: null } });
  });
  assert.equal((await relayMessages(request('q=one&q=two'), id, true)).status, 400);
  assert.equal((await relayMessages(request('q=one', 'POST'), id, true)).status, 405);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await relayMessages(request('q=old+trail&before=20&limit=10&afterSequence=1'), id, true)).status, 200);
});

test('read relay preserves the sequence string and requires same-origin CSRF', async (t) => {
  const payload = { sequence: '9007199254740993' };
  const request = (requestOrigin) => Object.assign(new Request(`${origin}/api/conversations/${id}/read`, {
    method: 'POST',
    headers: { Origin: requestOrigin, 'X-CSRF-Protection': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }), { cookies: { get: (name) => ({ value: name === 'accessToken' ? 'fixture' : 'ignored' }) } });
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, `/conversations/${id}/read`);
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    assert.deepEqual(JSON.parse(new TextDecoder().decode(options.body)), payload);
    return Response.json({ success: true, data: { conversationId: id, userId: 'alice', ...payload } });
  });
  assert.equal((await relayRead(request(origin), 'not-a-uuid')).status, 400);
  assert.equal((await relayRead(request('http://localhost:3000'), id)).status, 403);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await relayRead(request(origin), id)).status, 200);
  assert.equal(upstream.mock.callCount(), 1);
});

test('message mutations use an explicit path, access cookie, origin and CSRF', async (t) => {
  const messageId = '27f59558-b7f2-4dbc-ab63-c5dd66bb864b';
  const request = (method, csrf = '1') => Object.assign(new Request(`${origin}/api/conversations/${id}/messages/${messageId}`, {
    method,
    headers: { Origin: origin, 'X-CSRF-Protection': csrf, 'Content-Type': 'application/json' },
    ...(method === 'PATCH' && { body: JSON.stringify({ content: 'Updated' }) }),
  }), { cookies: { get: (name) => ({ value: name === 'accessToken' ? 'fixture' : 'ignored' }) } });
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, `/conversations/${id}/messages/${messageId}`);
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    assert.equal(options.headers.get('X-CSRF-Protection'), '1');
    if (options.method === 'PATCH') {
      assert.deepEqual(JSON.parse(new TextDecoder().decode(options.body)), { content: 'Updated' });
    } else {
      assert.equal(options.method, 'DELETE');
      assert.equal(options.body, undefined);
    }
    return Response.json({ success: true, data: { id: messageId } });
  });
  assert.equal((await relayMessageMutation(request('POST'), id, messageId)).status, 405);
  assert.equal((await relayMessageMutation(request('DELETE', ''), id, messageId)).status, 403);
  assert.equal((await relayMessageMutation(request('PATCH'), id, 'not-an-id')).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  for (const method of ['PATCH', 'DELETE']) {
    const response = await relayMessageMutation(request(method), id, messageId);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  }
  assert.equal(upstream.mock.callCount(), 2);
});

test('ACK, incoming events and backfilled pages merge without corrupting BigInt order', () => {
  const base = {
    conversationId: id, senderId: 'alice', type: 'TEXT', content: 'first',
    createdAt: timestamp, editedAt: null, deletedAt: null,
  };
  const first = { ...base, id: 'first', clientMessageId: 'client-a', sequence: '9007199254740992' };
  const second = { ...base, id: 'second', clientMessageId: 'client-b', sequence: '9007199254740993' };
  const otherSender = { ...second, id: 'third', senderId: 'bob', sequence: '9007199254740994' };
  assert.deepEqual(mergeMessages([second], [otherSender, first, second], [first]), [first, second, otherSender]);
  const tombstone = { ...first, deletedAt: '2026-12-09T09:05:00.000Z', content: null };
  const edit = { ...first, content: 'Edited', editedAt: '2026-12-09T09:03:00.000Z' };
  assert.deepEqual(mergeMessages([edit], [first]), [edit]);
  assert.deepEqual(mergeMessages([tombstone], [first, edit]), [tombstone]);
  const pointer = mergeReadPointer({}, { userId: 'alice', sequence: second.sequence });
  assert.strictEqual(mergeReadPointer(pointer, { userId: 'alice', sequence: first.sequence }), pointer);
  assert.equal(asTextPayload(' reply ', first.id).replyToId, first.id);
  assert.equal(asTextPayload('  '), null);
  assert.equal(asTextPayload('a'.repeat(4001)), null);
});

test('the local gateway preserves origin and forwards only access cookies to Socket.IO', async () => {
  const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const handler = (target) => createServer((request, reply) => {
    reply.setHeader('Content-Type', 'application/json');
    reply.end(JSON.stringify({
      target,
      cookie: request.headers.cookie,
      origin: request.headers.origin,
      forwarded: request.headers['x-forwarded-for'],
    }));
  });
  const web = handler('web');
  const api = handler('api');
  await Promise.all([listen(web), listen(api)]);
  const gateway = createDevGateway({ webPort: web.address().port, apiPort: api.address().port });
  await listen(gateway);
  try {
    const base = `http://127.0.0.1:${gateway.address().port}`;
    const cookie = 'refreshToken=old; accessToken=current; chatlySession=1';
    const headers = { Cookie: cookie, Origin: base, 'X-Forwarded-For': 'test' };
    const socket = await (await fetch(base + '/socket.io/?EIO=4', { headers })).json();
    assert.deepEqual(socket, { target: 'api', cookie: 'accessToken=current', origin: base });
    const rest = await (await fetch(base + '/api/auth/me', { headers })).json();
    assert.deepEqual(rest, { target: 'web', cookie, origin: base });
  } finally {
    for (const server of [gateway, api, web]) {
      server.closeAllConnections();
      server.close();
    }
  }
});
