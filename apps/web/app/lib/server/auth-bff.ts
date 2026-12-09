import 'server-only';
import type { NextRequest } from 'next/server';

const access = 'accessToken';
const refresh = 'refreshToken';
const flow = ['googleFlow', '__Host-googleFlow'];
const maxBody = 16 * 1024;
const routes = new Map<string, readonly string[]>([
  ['POST login', []],
  ['POST register', []],
  ['POST verify-email', []],
  ['POST resend-otp', []],
  ['POST forgot-password', []],
  ['POST reset-password', []],
  ['GET me', [access]],
  ['POST refresh', [refresh]],
  ['POST logout', [access]],
  ['POST logout-all', [access]],
  ['GET google', []],
  ['GET google/callback', [access, ...flow]],
]);

function privateHeaders() {
  return new Headers({
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
  });
}

function failure(status: number, message: string, headers = privateHeaders()) {
  return Response.json({ success: false, message }, { status, headers });
}

function configuredUrl(value: string | undefined) {
  const url = new URL(value ?? '');
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('Invalid HTTP configuration');
  }
  return url;
}

async function readBody(request: Request) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const body = new Uint8Array(maxBody);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body.slice(0, size);
      if (size + value.length > maxBody) {
        await reader.cancel();
        return null;
      }
      body.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

function relayCookie(header: string) {
  const [pair, ...attributes] = header.split(';').map((value) => value.trim());
  const name = pair.slice(0, pair.indexOf('='));
  if (![access, refresh, ...flow].includes(name)) return null;
  const retained = attributes.filter((attribute) => !/^(domain|path)\s*=/i.test(attribute));
  const path = name === refresh ? '/api/auth/refresh' : '/';
  return [pair, ...retained, `Path=${path}`].join('; ');
}

function redirectLocation(action: string, location: string, origin: string) {
  const url = new URL(location, origin);
  if (url.username || url.password) return null;
  if (
    action === 'google' &&
    url.origin === 'https://accounts.google.com' &&
    url.pathname === '/o/oauth2/v2/auth' &&
    url.searchParams.getAll('redirect_uri').length === 1 &&
    url.searchParams.get('redirect_uri') === `${origin}/api/auth/google/callback`
  ) {
    return url.href;
  }
  if (
    action === 'google/callback' &&
    url.origin === origin &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash
  ) {
    return '/';
  }
  return null;
}

export async function relayAuth(request: NextRequest, action: string) {
  const cookieNames = routes.get(`${request.method} ${action}`);
  if (!cookieNames) return failure(404, 'Endpoint not found');
  const isGoogleFlow = action === 'google' || action === 'google/callback';
  function googleFailure(status: number, headers = privateHeaders()) {
    let reason = 'unavailable';
    if (status === 409) reason = 'account-exists';
    else if (status === 403) reason = 'email-unverified';
    else if (status === 429) reason = 'rate-limited';
    else if (status === 401 || status === 400) {
      reason = request.nextUrl.searchParams.get('error') === 'access_denied'
        ? 'cancelled'
        : 'expired';
    }
    headers.set('Location', `/login?googleError=${reason}`);
    return new Response(null, { status: 303, headers });
  }

  const timeout = AbortSignal.timeout(10_000);
  try {
    const origin = configuredUrl(process.env.APP_ORIGIN).origin;
    const upstream = configuredUrl(process.env.BACKEND_API_URL);
    upstream.pathname = `${upstream.pathname.replace(/\/+$/, '')}/auth/${action}`;
    const headers = new Headers({ Accept: 'application/json' });
    const cookies = cookieNames.flatMap((name) => {
      const value = request.cookies.get(name)?.value;
      return value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`];
    });
    if (cookies.length) headers.set('Cookie', cookies.join('; '));

    let body: Uint8Array<ArrayBuffer> | undefined;
    if (request.method === 'POST') {
      if (
        request.headers.get('Origin') !== origin ||
        request.headers.get('X-CSRF-Protection') !== '1'
      ) {
        return failure(403, 'Invalid origin or missing session request header');
      }
      headers.set('Origin', origin);
      headers.set('X-CSRF-Protection', '1');
      if (Number(request.headers.get('Content-Length')) > maxBody) {
        return failure(413, 'Request body too large');
      }
      const bytes = await readBody(request);
      if (!bytes) return failure(413, 'Request body too large');
      if (bytes.length) {
        const contentType = request.headers.get('Content-Type');
        if (contentType?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return failure(415, 'Expected application/json');
        }
        headers.set('Content-Type', 'application/json');
        body = bytes;
      }
    }

    if (action === 'google/callback') {
      for (const key of ['code', 'state', 'error']) {
        const values = request.nextUrl.searchParams.getAll(key);
        if (values.length > 1) return googleFailure(400);
        if (values.length === 1) upstream.searchParams.set(key, values[0]);
      }
    }

    const response = await fetch(upstream, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, timeout]),
    });
    const outgoing = privateHeaders();
    const retryAfter = response.headers.get('Retry-After');
    if (retryAfter) outgoing.set('Retry-After', retryAfter);
    if (isGoogleFlow && (response.status < 300 || response.status >= 400)) {
      await response.body?.cancel();
      return googleFailure(response.status, outgoing);
    }
    if (response.status >= 500) {
      await response.body?.cancel();
      return failure(response.status, 'Authentication is temporarily unavailable', outgoing);
    }

    for (const cookie of response.headers.getSetCookie()) {
      const mapped = relayCookie(cookie);
      if (mapped) outgoing.append('Set-Cookie', mapped);
      if (mapped?.startsWith('refreshToken=')) {
        // Navigation cannot see the narrowly scoped refresh token.
        // This marker allows the existing session bootstrap to try a refresh.
        const [pair, ...attributes] = mapped.split('; ');
        const value = pair === 'refreshToken=' ? '' : '1';
        outgoing.append('Set-Cookie', [
          `chatlySession=${value}`,
          ...attributes.filter((attribute) => !/^path=/i.test(attribute)),
          'Path=/',
        ].join('; '));
      }
    }
    if (action === 'refresh' && response.status === 401) {
      outgoing.append('Set-Cookie', 'chatlySession=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get('Location');
      const safe = location && redirectLocation(action, location, origin);
      if (!safe) return isGoogleFlow ? googleFailure(502) : failure(502, 'Unexpected authentication redirect');
      outgoing.set('Location', safe);
      return new Response(null, { status: response.status, headers: outgoing });
    }
    if (!response.headers.get('Content-Type')?.includes('application/json')) {
      await response.body?.cancel();
      return failure(502, 'Unexpected authentication response');
    }
    return Response.json(await response.json(), { status: response.status, headers: outgoing });
  } catch {
    if (isGoogleFlow) return googleFailure(timeout.aborted ? 504 : 502);
    return timeout.aborted
      ? failure(504, 'Authentication request timed out')
      : failure(502, 'Authentication is temporarily unavailable');
  }
}
