import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = process.env.APP_ORIGIN || 'http://localhost:3000';
const executablePath = process.env.CHATLY_CHROMIUM_PATH ||
  (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
const browser = await chromium.launch({ executablePath });
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
await context.addCookies([{ url: origin, name: 'chatlySession', value: '1' }]);
const page = await context.newPage();
const conversationId = '4b24804e-63e4-46f2-aaa0-e8afdeabe665';
const existingClientId = '27f59558-b7f2-4dbc-ab63-c5dd66bb864b';
const existingMessageId = '6dce0a9a-c7bb-4710-8458-794466daa87a';
const attachmentId = '8018bdf5-26a9-482a-9eb2-f863da6baf99';
const alice = { id: 'alice', name: 'Alice', username: 'alice', avatar: null };
const bob = { id: 'bob', name: 'Bob', username: 'bob', avatar: null };
const date = '2026-12-12T08:00:00.000Z';
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v3AgAA=', 'base64');
let uploadAttempts = 0;
const uploadIds = [];
let releaseConfirmedImage;
const confirmedImageReady = new Promise((resolve) => { releaseConfirmedImage = resolve; });

const collection = (items) => ({ items, nextCursor: null, hasMore: false });
const imageMessage = (id, clientMessageId, attachment = attachmentId) => ({
  id, conversationId, clientMessageId, senderId: alice.id, sequence: id === existingMessageId ? '1' : '2',
  type: 'IMAGE', content: null, createdAt: date, editedAt: null, deletedAt: null,
  replyToId: null, replyTo: null,
  attachment: {
    id: attachment, mimeType: 'image/webp', sizeBytes: webp.length, width: 1, height: 1,
    url: `/conversations/${conversationId}/attachments/${attachment}`,
  },
});
const detail = {
  id: conversationId, type: 'DIRECT', name: null, participants: [alice, bob], archived: false,
  joinedAfterSequence: '0', clearedThroughSequence: '0', readPointers: [], unreadCount: 0,
  createdAt: date, lastMessageAt: date, lastMessage: null,
};

await page.route('**/api/**', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const ok = (data, status = 200) => route.fulfill({ status, json: { success: true, data } });
  if (url.pathname === '/api/auth/me') return ok({ ...alice, email: 'alice@example.test', emailVerifiedAt: date });
  if (url.pathname === '/api/conversations' || url.pathname === '/api/conversations/archived/unread-count') {
    return ok(url.pathname.endsWith('unread-count') ? { count: 0 } : collection([]));
  }
  if (url.pathname === `/api/conversations/${conversationId}`) return ok(detail);
  if (url.pathname === `/api/conversations/${conversationId}/messages`) {
    if (request.method() === 'GET') return ok(collection([imageMessage(existingMessageId, existingClientId)]));
  }
  if (url.pathname.startsWith(`/api/conversations/${conversationId}/attachments/`)) {
    if (url.pathname.endsWith('/abe40895-a97d-4784-ac66-0baee20d8bcd')) await confirmedImageReady;
    return route.fulfill({ status: 200, contentType: 'image/webp', body: webp });
  }
  if (url.pathname === `/api/conversations/${conversationId}/attachments` && request.method() === 'POST') {
    assert.equal(request.headers()['x-csrf-protection'], '1');
    const form = await new Request(request.url(), {
      method: 'POST', headers: { 'Content-Type': request.headers()['content-type'] }, body: request.postDataBuffer(),
    }).formData();
    const file = form.get('file');
    const clientMessageId = form.get('clientMessageId');
    assert.equal(file.name, 'phase6.png');
    assert.equal(file.type, 'image/png');
    assert.equal(typeof clientMessageId, 'string');
    uploadIds.push(clientMessageId);
    uploadAttempts++;
    if (uploadAttempts === 1) {
      return route.fulfill({ status: 504, json: { success: false, message: 'Image service request timed out' } });
    }
    return ok(imageMessage('9bdd487d-19ca-403d-a6c0-016cdcd1ce6e', clientMessageId, 'abe40895-a97d-4784-ac66-0baee20d8bcd'), 201);
  }
  if (url.pathname.endsWith('/read')) return ok({ conversationId, userId: alice.id, sequence: '2' });
  return route.fulfill({ status: 404, json: { success: false, message: 'Not mocked' } });
});

try {
  await page.goto(`${origin}/chat/${conversationId}`);
  await page.getByAltText('Shared image').waitFor();
  const chooser = page.getByLabel('Choose an image');
  await chooser.setInputFiles({ name: 'phase6.png', mimeType: 'image/png', buffer: webp });
  await page.getByText('Image service is temporarily unavailable. Retry with the same image.').waitFor();
  await page.getByRole('button', { name: 'Retry upload' }).click();
  // The local object URL must bridge the transition while the persisted private image is still loading.
  await page.getByAltText('Shared image').nth(1).waitFor();
  assert.equal(uploadAttempts, 2);
  assert.equal(uploadIds[0], uploadIds[1], 'retry must preserve clientMessageId');
  assert.equal(await page.getByText('Image service is temporarily unavailable. Retry with the same image.').count(), 0);
  releaseConfirmedImage();
  await chooser.setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
  await page.getByText('Choose a JPEG, PNG, or WebP image.').waitFor();
  assert.equal(uploadAttempts, 2, 'invalid files must be rejected before upload');
  console.log('Phase 6: private image read, timeout/retry, and invalid-file handling passed.');
} finally {
  await context.close();
  await browser.close();
}
