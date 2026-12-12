import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachmentSource } from '../lib/chat-messages.ts';
import { relayAttachmentUpload } from '../lib/server/auth-bff.ts';

const origin = 'http://localhost:8080';
const id = '4b24804e-63e4-46f2-aaa0-e8afdeabe665';
const messageId = '27f59558-b7f2-4dbc-ab63-c5dd66bb864b';
process.env.APP_ORIGIN = origin;
process.env.BACKEND_API_URL = 'http://127.0.0.1:4002';

function request(path, init = {}) {
  const nextUrl = new URL(path, origin);
  return Object.assign(new Request(nextUrl, init), {
    nextUrl,
    cookies: { get: (name) => name === 'accessToken' ? { value: 'fixture' } : undefined },
  });
}

test('private image upload preserves multipart, UUID, access cookie, origin and CSRF', async (t) => {
  const form = new FormData();
  form.append('file', new File(['image'], 'photo.png', { type: 'image/png' }));
  form.append('clientMessageId', messageId);
  let body = '';
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, `/conversations/${id}/attachments`);
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    assert.equal(options.headers.get('Origin'), origin);
    assert.equal(options.headers.get('X-CSRF-Protection'), '1');
    assert.match(options.headers.get('Content-Type'), /^multipart\/form-data; boundary=/);
    body = new TextDecoder().decode(options.body);
    return Response.json({ success: true, data: { id: messageId } }, { status: 201 });
  });
  const upload = request(`/api/conversations/${id}/attachments`, {
    method: 'POST',
    headers: { Origin: origin, 'X-CSRF-Protection': '1' },
    body: form,
  });
  const response = await relayAttachmentUpload(upload, id);
  assert.equal(response.status, 201);
  assert.match(body, /name="clientMessageId"/);
  assert.match(body, new RegExp(messageId));
  assert.match(body, /filename="photo.png"/);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(upstream.mock.callCount(), 1);
});

test('private image upload rejects invalid method, path, origin and oversized bodies before upstream', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  assert.equal((await relayAttachmentUpload(request('/api/upload', { method: 'GET' }), id)).status, 405);
  assert.equal((await relayAttachmentUpload(request('/api/upload', { method: 'POST' }), '../outside')).status, 400);
  const foreign = request('/api/upload', {
    method: 'POST', headers: { Origin: 'https://foreign.example', 'X-CSRF-Protection': '1' }, body: 'x',
  });
  assert.equal((await relayAttachmentUpload(foreign, id)).status, 403);
  const large = request('/api/upload', {
    method: 'POST',
    headers: { Origin: origin, 'X-CSRF-Protection': '1', 'Content-Type': 'multipart/form-data; boundary=x', 'Content-Length': String(6 * 1024 * 1024) },
    body: 'x',
  });
  assert.equal((await relayAttachmentUpload(large, id)).status, 413);
  assert.equal(upstream.mock.callCount(), 0);
});

test('attachment paths are mapped only to the authenticated same-origin BFF', () => {
  const base = {
    id: messageId, conversationId: id, clientMessageId: messageId, senderId: id,
    sequence: '1', type: 'IMAGE', content: null, createdAt: new Date().toISOString(),
    editedAt: null, deletedAt: null,
  };
  assert.equal(attachmentSource({ ...base, attachment: {
    id: messageId, mimeType: 'image/webp', sizeBytes: 5, width: 1, height: 1,
    url: `/conversations/${id}/attachments/${messageId}`,
  } }), `/api/conversations/${id}/attachments/${messageId}`);
  assert.equal(attachmentSource({ ...base, attachment: {
    id: messageId, mimeType: 'image/webp', sizeBytes: 5, width: 1, height: 1,
    url: 'https://private.example/image',
  } }), null);
});

