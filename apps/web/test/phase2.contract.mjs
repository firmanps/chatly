import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayConversations, relayGroup } from '../lib/server/auth-bff.ts';

const origin = 'http://localhost:8080';
const conversationId = '4b24804e-63e4-46f2-aaa0-e8afdeabe665';
const recipientId = '97ac1865-6439-479d-a440-24d7268dd95a';
process.env.APP_ORIGIN = origin;
process.env.BACKEND_API_URL = 'http://127.0.0.1:4002';

function request(query = '', options) {
  const nextUrl = new URL(`/api/conversations?${query}`, origin);
  return Object.assign(new Request(nextUrl, options), {
    nextUrl,
    cookies: { get: (name) => ({ value: name === 'accessToken' ? 'fixture' : 'ignored' }) },
  });
}

test('group mutations relay only supported methods, IDs and authenticated same-origin requests', async (t) => {
  const path = `/conversations/${conversationId}`;
  const mutations = [
    ['create', 'POST', '/conversations/group', { name: 'Group', memberIds: [recipientId] }, 201],
    ['rename', 'PATCH', path, { name: 'Renamed' }, 200],
    ['members', 'POST', `${path}/members`, { userId: recipientId }, 200],
    ['member', 'PATCH', `${path}/members/${recipientId}`, { role: 'ADMIN' }, 403],
    ['member', 'DELETE', `${path}/members/${recipientId}`, undefined, 200],
    ['leave', 'POST', `${path}/leave`, undefined, 409],
  ];
  let index = 0;
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const [, method, expectedPath, body, status] = mutations[index++];
    assert.equal(url.pathname, expectedPath);
    assert.equal(url.search, '');
    assert.equal(options.method, method);
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    assert.equal(options.headers.get('Origin'), origin);
    assert.equal(options.headers.get('X-CSRF-Protection'), '1');
    assert.deepEqual(options.body && JSON.parse(new TextDecoder().decode(options.body)), body);
    return Response.json({ success: status < 400 }, { status });
  });
  const send = (method, body, csrf = '1', host = origin) => request('ignored=1', {
    method,
    headers: { Origin: host, 'Content-Type': 'application/json', 'X-CSRF-Protection': csrf },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert.equal((await relayGroup(send('POST', {}, ''), 'create')).status, 403);
  assert.equal((await relayGroup(send('POST', {}, '1', 'https://example.test'), 'create')).status, 403);
  assert.equal((await relayGroup(send('GET'), 'create')).status, 405);
  assert.equal((await relayGroup(send('POST'), 'leave', 'broken')).status, 400);
  assert.equal((await relayGroup(send('DELETE'), 'member', conversationId, 'broken')).status, 400);
  for (const [resource, method, , body, status] of mutations) {
    const response = await relayGroup(send(method, body), resource, conversationId, recipientId);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  }
  assert.equal(upstream.mock.callCount(), mutations.length);
});

test('group avatar relay preserves multipart uploads and enforces its BFF boundary', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, `/conversations/${conversationId}/avatar`);
    assert.equal(options.method, 'PATCH');
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    assert.equal(options.headers.get('Origin'), origin);
    assert.equal(options.headers.get('X-CSRF-Protection'), '1');
    assert.match(options.headers.get('Content-Type'), /^multipart\/form-data; boundary=/);
    assert.match(new TextDecoder().decode(options.body), /filename="avatar\.png"/);
    return Response.json({ success: true, data: { conversationId, avatar: 'https://cdn.test/group.webp' } });
  });
  const form = new FormData();
  form.append('file', new Blob(['image bytes'], { type: 'image/png' }), 'avatar.png');
  const upload = () => request('', {
    method: 'PATCH',
    headers: { Origin: origin, 'X-CSRF-Protection': '1' },
    body: form,
  });

  assert.equal((await relayGroup(upload(), 'avatar', 'invalid')).status, 400);
  assert.equal((await relayGroup(request('', { method: 'GET' }), 'avatar', conversationId)).status, 405);
  assert.equal((await relayGroup(request('', {
    method: 'PATCH',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Protection': '1' },
    body: '{}',
  }), 'avatar', conversationId)).status, 415);
  assert.equal((await relayGroup(upload(), 'avatar', conversationId)).status, 200);
  assert.equal(upstream.mock.callCount(), 1);
});

test('search and list relay only their supported parameters and the access cookie', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    assert.equal(options.cache, 'no-store');
    return Response.json({ success: true, data: { items: [], nextCursor: null } });
  });
  assert.equal((await relayConversations(request('q=Al+Lee&limit=20&cursor=a%2Bb&extra=1'), 'search')).status, 200);
  const [searchUrl] = upstream.mock.calls[0].arguments;
  assert.equal(searchUrl.pathname, '/users/search');
  assert.deepEqual(Object.fromEntries(searchUrl.searchParams), { q: 'Al Lee', limit: '20', cursor: 'a+b' });
  assert.equal((await relayConversations(request('limit=20&cursor=next&q=old+message&extra=1'), 'list')).status, 200);
  const [listUrl] = upstream.mock.calls[1].arguments;
  assert.equal(listUrl.pathname, '/conversations');
  assert.deepEqual(Object.fromEntries(listUrl.searchParams), { q: 'old message', limit: '20', cursor: 'next' });
  assert.equal((await relayConversations(request('q=Al&q=Bob'), 'search')).status, 400);
  assert.equal((await relayConversations(request(), 'detail', 'invalid')).status, 400);
  assert.equal(upstream.mock.callCount(), 2);
});

test('DIRECT requires CSRF, preserves creation status, and relays a denied detail as 404', async (t) => {
  let created = true;
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === `/conversations/${conversationId}`) {
      assert.equal(options.method, 'GET');
      return Response.json({ success: false, message: 'Conversation not found' }, { status: 404 });
    }
    assert.equal(url.pathname, '/conversations/direct');
    assert.equal(options.headers.get('X-CSRF-Protection'), '1');
    assert.deepEqual(JSON.parse(new TextDecoder().decode(options.body)), { recipientId });
    return Response.json({ success: true, data: { id: conversationId, type: 'DIRECT', created } }, { status: created ? 201 : 200 });
  });
  const open = (csrf) => request('', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Protection': csrf },
    body: JSON.stringify({ recipientId }),
  });
  assert.equal((await relayConversations(open(''), 'direct')).status, 403);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await relayConversations(open('1'), 'direct')).status, 201);
  created = false;
  const existing = await relayConversations(open('1'), 'direct');
  assert.equal(existing.status, 200);
  assert.equal((await existing.json()).data.id, conversationId);
  const denied = await relayConversations(request(), 'detail', conversationId);
  assert.equal(denied.status, 404);
  assert.equal(denied.headers.get('Cache-Control'), 'private, no-store');
});

test('conversation state uses the authenticated PATCH route and forwards the archive filter', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    if (options.method === 'PATCH') {
      assert.equal(url.pathname, `/conversations/${conversationId}/state`);
      assert.deepEqual(JSON.parse(new TextDecoder().decode(options.body)), { action: 'archive', accountId: recipientId });
    } else {
      assert.equal(url.searchParams.get('archived'), '1');
    }
    return Response.json({ success: true, data: {} });
  });
  const update = (csrf) => request('', {
    method: 'PATCH',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Protection': csrf },
    body: JSON.stringify({ action: 'archive', accountId: recipientId }),
  });
  assert.equal((await relayConversations(update(''), 'state', conversationId)).status, 403);
  assert.equal((await relayConversations(update('1'), 'state', 'invalid')).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await relayConversations(update('1'), 'state', conversationId)).status, 200);
  assert.equal((await relayConversations(request('archived=1'), 'list')).status, 200);
  assert.equal(upstream.mock.callCount(), 2);
});
