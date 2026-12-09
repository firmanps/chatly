import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readServerProfile, relayAuth, relayProfile } from '../app/lib/server/auth-bff.ts';

const origin = 'http://localhost:8080';
process.env.APP_ORIGIN = origin;
process.env.BACKEND_API_URL = 'http://127.0.0.1:4002';

test('loads the initial profile only when the API accepts the access token', async (t) => {
  const profile = { id: 'fixture', name: 'Test Profile', email: 'user@example.test', avatar: null, emailVerifiedAt: null };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/auth/me');
    assert.equal(options.cache, 'no-store');
    return options.headers.get('Cookie') === 'accessToken=valid'
      ? Response.json({ success: true, data: profile })
      : Response.json({ success: false }, { status: 401 });
  });
  assert.deepEqual(await readServerProfile('valid'), profile);
  assert.equal(await readServerProfile('expired'), null);
});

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
  assert.equal(result.headers.get('Location'), '/chats');
  t.mock.method(globalThis, 'fetch', async () =>
    new Response(null, { status: 302, headers: { Location: `${origin}/chats` } }),
  );
  const direct = await relayAuth(Object.assign(new Request(nextUrl), {
    nextUrl, cookies: { get: () => undefined },
  }), 'google/callback');
  assert.equal(direct.headers.get('Location'), '/chats');
});

test('returns Google callback failures to login using only a fixed reason', async (t) => {
  for (const [status, query, reason] of [
    [401, 'state=fixture&code=fixture', 'expired'],
    [401, 'state=fixture&error=access_denied', 'cancelled'],
    [409, 'state=fixture&code=fixture', 'account-exists'],
    [403, 'state=fixture&code=fixture', 'email-unverified'],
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
    const linking = await relayAuth(Object.assign(new Request(nextUrl), {
      nextUrl, cookies: { get: (name) => name === 'chatlyGoogleLink' ? { value: '1' } : undefined },
    }), 'google/callback');
    assert.equal(linking.status, 303);
    assert.equal(linking.headers.get('Location'), `/profile?googleLinkError=${reason}`);
    assert.match(linking.headers.getSetCookie()[0], /chatlyGoogleLink=;.*Max-Age=0/);
    upstream.mock.restore();
  }
});

test('profile avatar forwards bounded multipart and the access cookie', async (t) => {
  const payload = new FormData();
  payload.set('file', new File(['image fixture'], 'avatar.png', { type: 'image/png' }));
  const makeRequest = (csrf) => Object.assign(new Request(origin, {
    method: 'PATCH',
    headers: { Origin: origin, 'X-CSRF-Protection': csrf },
    body: payload,
  }), {
    cookies: { get: (name) => ({ value: name === 'accessToken' ? 'fixture' : 'ignored' }) },
  });
  const upstream = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/users/me/avatar');
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    const form = await new Response(options.body, { headers: options.headers }).formData();
    assert.equal(form.get('file').name, 'avatar.png');
    return Response.json({ success: true, data: { avatar: 'https://res.cloudinary.com/demo/avatar.webp' } });
  });
  assert.equal((await relayProfile(makeRequest(''), true)).status, 403);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await relayProfile(makeRequest('1'), true)).status, 200);
});

test('profile Google linking forwards password confirmation and accepts a callback to profile', async (t) => {
  const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authorization.searchParams.set('redirect_uri', `${origin}/api/auth/google/callback`);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.get('Cookie'), 'accessToken=fixture');
    if (url.pathname === '/auth/google/link') {
      assert.deepEqual(JSON.parse(new TextDecoder().decode(options.body)), { password: 'fixture' });
      return Response.json({ success: true, data: { authorizationUrl: authorization.href } });
    }
    return new Response(null, { status: 302, headers: { Location: `${origin}/profile` } });
  });
  const link = Object.assign(new Request(origin, {
    method: 'POST',
    headers: { Origin: origin, 'X-CSRF-Protection': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'fixture' }),
  }), { cookies: { get: (name) => name === 'accessToken' ? { value: 'fixture' } : undefined } });
  const linked = await relayAuth(link, 'google/link');
  assert.equal(linked.status, 200);
  assert.match(linked.headers.getSetCookie()[0], /^chatlyGoogleLink=1;/);
  assert.equal((await linked.json()).data.authorizationUrl, authorization.href);
  const nextUrl = new URL(`${origin}/api/auth/google/callback?state=fixture&code=fixture`);
  const callback = Object.assign(new Request(nextUrl), { nextUrl, cookies: link.cookies });
  assert.equal((await relayAuth(callback, 'google/callback')).headers.get('Location'), '/profile');
});
