import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayAuth } from '../app/lib/server/auth-bff.ts';

const origin = 'http://localhost:8080';
process.env.APP_ORIGIN = origin;
process.env.BACKEND_API_URL = 'http://127.0.0.1:4002';

function post(headers = {}, cookies = {}) {
  return Object.assign(new Request(origin, { method: 'POST', headers }), {
    cookies: { get: (name) => name in cookies ? { value: cookies[name] } : undefined },
  });
}

test('rejects requests outside the auth contract without reaching upstream', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch');
  assert.equal((await relayAuth(post(), 'unknown')).status, 404);
  assert.equal((await relayAuth(post({ Origin: origin }), 'refresh')).status, 403);
  assert.equal(upstream.mock.callCount(), 0);
});

test('relays only the refresh cookie and preserves separate Set-Cookie headers', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/auth/refresh');
    assert.equal(options.headers.get('Cookie'), 'refreshToken=fixture');
    assert.equal(options.redirect, 'manual');
    const headers = new Headers();
    headers.append('Set-Cookie', 'accessToken=new; Path=/; HttpOnly');
    headers.append('Set-Cookie', 'refreshToken=new; Path=/auth/refresh; HttpOnly; Expires=Wed, 01 Jan 2031 00:00:00 GMT');
    return Response.json({ success: true }, { headers });
  });
  const response = await relayAuth(post(
    { Origin: origin, 'X-CSRF-Protection': '1' },
    { refreshToken: 'fixture', accessToken: 'ignored' },
  ), 'refresh');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.length, 3);
  assert.match(cookies[0], /Path=\/$/);
  assert.match(cookies[1], /Expires=Wed, 01 Jan 2031 00:00:00 GMT; Path=\/api\/auth\/refresh$/);
  assert.match(cookies[2], /^chatlySession=1; HttpOnly; Expires=.*; Path=\/$/);
});

test('relays the configured Google authorization redirect and callback through the web origin', async (t) => {
  const callback = `${origin}/api/auth/google/callback`;
  const provider = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  provider.searchParams.set('redirect_uri', callback);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname === '/auth/google') {
      return new Response(null, { status: 302, headers: {
        Location: provider.href, 'Set-Cookie': 'googleFlow=fixture; Path=/; HttpOnly',
      } });
    }
    assert.equal(url.pathname, '/auth/google/callback');
    assert.equal(url.searchParams.get('state'), 'fixture-state');
    assert.equal(options.headers.get('Cookie'), 'googleFlow=fixture');
    return new Response(null, { status: 302, headers: { Location: origin } });
  });
  const start = await relayAuth(Object.assign(new Request(origin), {
    cookies: { get: () => undefined },
  }), 'google');
  assert.equal(start.status, 302);
  assert.equal(start.headers.get('Location'), provider.href);
  assert.match(start.headers.getSetCookie()[0], /^googleFlow=fixture;/);

  const nextUrl = new URL(callback + '?state=fixture-state&code=fixture-code');
  const result = await relayAuth(Object.assign(new Request(nextUrl), {
    nextUrl, cookies: { get: (name) => name === 'googleFlow' ? { value: 'fixture' } : undefined },
  }), 'google/callback');
  assert.equal(result.status, 302);
  assert.equal(result.headers.get('Location'), '/');
});

test('returns Google callback failures to login using only a fixed reason', async (t) => {
  for (const [status, query, reason] of [
    [401, 'state=fixture&code=fixture', 'expired'],
    [401, 'state=fixture&error=access_denied', 'cancelled'],
    [409, 'state=fixture&code=fixture', 'account-exists'],
    [503, 'state=fixture&code=fixture', 'unavailable'],
  ]) {
    const upstream = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ success: false, message: 'Internal fixture detail' }, { status }),
    );
    const nextUrl = new URL(`${origin}/api/auth/google/callback?${query}`);
    const response = await relayAuth(Object.assign(new Request(nextUrl), {
      nextUrl, cookies: { get: () => undefined },
    }), 'google/callback');
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('Location'), `/login?googleError=${reason}`);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(await response.text(), '');
    upstream.mock.restore();
  }
});
