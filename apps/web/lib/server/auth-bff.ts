import 'server-only';
import { NextRequest } from 'next/server.js';
import type { AuthProfile } from '../auth-api';

const access = 'accessToken';
const refresh = 'refreshToken';
const flow = ['googleFlow', '__Host-googleFlow'];
const googleLinkCookie = 'chatlyGoogleLink';

function googleLinkMarker(maxAge: number, secure: boolean) {
  return `${googleLinkCookie}=${maxAge ? '1' : ''}; Path=/api/auth/google; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}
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
  ['GET google/status', [access]],
  ['POST google/link', [access]],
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

async function readBody(request: Request, limit: number) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const declared = Number(request.headers.get('content-length'));
  let body = new Uint8Array(Number.isSafeInteger(declared) && declared > 0 && declared <= limit ? declared : 0);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body.subarray(0, size);
      const required = size + value.length;
      if (required > limit) {
        await reader.cancel();
        return null;
      }
      if (required > body.length) {
        const next = new Uint8Array(Math.min(limit, Math.max(required, body.length * 2)));
        next.set(body.subarray(0, size));
        body = next;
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
    ['/', '/chats', '/profile'].includes(url.pathname) &&
    !url.search &&
    !url.hash
  ) {
    return url.pathname === '/' ? '/chats' : url.pathname;
  }
  return null;
}

export async function relayAuth(request: NextRequest, action: string) {
  const cookieNames = routes.get(`${request.method} ${action}`);
  if (!cookieNames) return failure(404, 'Endpoint not found');
  return relay(request, `/auth/${action}`, cookieNames, action);
}

export async function readServerProfile(accessToken: string): Promise<AuthProfile | null> {
  try {
    const origin = configuredUrl(process.env.APP_ORIGIN).origin;
    const request = new NextRequest(new URL('/api/auth/me', origin), {
      headers: { Cookie: `${access}=${encodeURIComponent(accessToken)}` },
    });
    const response = await relayAuth(request, 'me');
    if (!response.ok) return null;
    const result = await response.json();
    return result?.success === true && typeof result.data?.id === 'string'
      ? result.data
      : null;
  } catch {
    // The browser can recover the session through the refresh endpoint.
    return null;
  }
}

export async function relayProfile(request: NextRequest, avatar = false) {
  if (request.method !== 'PATCH') return failure(405, 'Method not allowed');
  return relay(request, avatar ? '/users/me/avatar' : '/users/me', [access], undefined, avatar ? 2 * 1024 * 1024 : 0);
}

const conversationIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function relayConversations(
  request: NextRequest,
  resource: 'search' | 'list' | 'direct' | 'detail' | 'state' | 'archivedUnread',
  id?: string,
) {
  if (request.method !== (resource === 'direct' ? 'POST' : resource === 'state' ? 'PATCH' : 'GET')) {
    return failure(405, 'Method not allowed');
  }
  if ((resource === 'detail' || resource === 'state') && (!id || !conversationIdPattern.test(id))) {
    return failure(400, 'Invalid conversation ID');
  }

  const paths = {
    search: '/users/search',
    list: '/conversations',
    direct: '/conversations/direct',
    detail: `/conversations/${id}`,
    state: `/conversations/${id}/state`,
    archivedUnread: '/conversations/archived/unread-count',
  };
  const keys = resource === 'search'
    ? ['q', 'limit', 'cursor']
    : resource === 'list' ? ['q', 'limit', 'cursor', 'archived'] : [];
  const query = new URLSearchParams();
  for (const key of keys) {
    const values = request.nextUrl.searchParams.getAll(key);
    if (values.length > 1) return failure(400, 'Invalid query parameters');
    if (values.length === 1) query.set(key, values[0]);
  }
  return relay(request, paths[resource], [access], undefined, 0, query);
}

export function relayGroup(
  request: NextRequest,
  resource: 'create' | 'rename' | 'avatar' | 'members' | 'member' | 'leave',
  id?: string,
  userId?: string,
) {
  const routes = {
    create: { path: '/conversations/group', methods: ['POST'] },
    rename: { path: `/conversations/${id}`, methods: ['PATCH'] },
    avatar: { path: `/conversations/${id}/avatar`, methods: ['PATCH'] },
    members: { path: `/conversations/${id}/members`, methods: ['POST'] },
    member: { path: `/conversations/${id}/members/${userId}`, methods: ['PATCH', 'DELETE'] },
    leave: { path: `/conversations/${id}/leave`, methods: ['POST'] },
  };
  const { path, methods } = routes[resource];
  if (!methods.includes(request.method)) return failure(405, 'Method not allowed');
  if (resource !== 'create' && (!id || !conversationIdPattern.test(id))) {
    return failure(400, 'Invalid conversation ID');
  }
  if (resource === 'member' && (!userId || !conversationIdPattern.test(userId))) {
    return failure(400, 'Invalid member ID');
  }
  return relay(request, path, [access], undefined, resource === 'avatar' ? 2 * 1024 * 1024 : 0);
}

export async function relayMessages(request: NextRequest, id: string, search = false) {
  if (!conversationIdPattern.test(id)) return failure(400, 'Invalid conversation ID');
  if (request.method !== 'GET' && (search || request.method !== 'POST')) {
    return failure(405, 'Method not allowed');
  }
  const query = new URLSearchParams();
  if (request.method === 'GET') {
    for (const key of search ? ['q', 'before', 'limit'] : ['before', 'afterSequence', 'limit']) {
      const values = request.nextUrl.searchParams.getAll(key);
      if (values.length > 1) return failure(400, 'Invalid query parameters');
      if (values.length === 1) query.set(key, values[0]);
    }
    if (query.has('before') && query.has('afterSequence')) {
      return failure(400, 'Choose only one message cursor');
    }
  }
  return relay(request, `/conversations/${id}/messages${search ? '/search' : ''}`, [access], undefined, 0, query);
}

export function relayMessageMutation(request: NextRequest, id: string, messageId: string, scope?: 'me') {
  if (!conversationIdPattern.test(id) || !conversationIdPattern.test(messageId)) return failure(400, 'Invalid message path');
  if (request.method !== 'DELETE' && (scope === 'me' || request.method !== 'PATCH')) return failure(405, 'Method not allowed');
  return relay(request, `/conversations/${id}/messages/${messageId}${scope === 'me' ? '/me' : ''}`, [access]);
}

export function relayRead(request: NextRequest, id: string) {
  if (!conversationIdPattern.test(id)) return failure(400, 'Invalid conversation ID');
  if (request.method !== 'POST') return failure(405, 'Method not allowed');
  return relay(request, `/conversations/${id}/read`, [access]);
}

export function relaySharedContent(request: NextRequest, recipientId: string) {
  if (!conversationIdPattern.test(recipientId)) return failure(400, 'Invalid contact ID');
  if (request.method !== 'GET') return failure(405, 'Method not allowed');
  const query = new URLSearchParams();
  for (const name of ['kind', 'limit', 'before']) {
    const values = request.nextUrl.searchParams.getAll(name);
    if (values.length > 1) return failure(400, 'Invalid query parameters');
    if (values.length) query.set(name, values[0]);
  }
  return relay(request, `/conversations/direct/${recipientId}/shared`, [access], undefined, 0, query);
}

export function relayAttachment(request: NextRequest, id: string, attachmentId: string) {
  if (!conversationIdPattern.test(id) || !conversationIdPattern.test(attachmentId)) return failure(400, 'Invalid attachment path');
  if (request.method !== 'GET') return failure(405, 'Method not allowed');
  return relay(request, `/conversations/${id}/attachments/${attachmentId}`, [access], undefined, 0, undefined, true);
}

export function relayAttachmentUpload(request: NextRequest, id: string) {
  if (!conversationIdPattern.test(id)) return failure(400, 'Invalid conversation ID');
  if (request.method !== 'POST') return failure(405, 'Method not allowed');
  return relay(request, `/conversations/${id}/attachments`, [access], undefined, 5 * 1024 * 1024);
}

async function relay(
  request: NextRequest,
  path: string,
  cookieNames: readonly string[],
  action?: string,
  multipartMaxBytes = 0,
  query?: URLSearchParams,
  image = false,
) {
  const isGoogleFlow = action === 'google' || action === 'google/callback';
  const serviceLabel = path.includes('/attachments') ? 'Image service' : 'Authentication';
  const secure = new URL(request.url).protocol === 'https:';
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
    const linking =
      action === 'google/callback' &&
      request.cookies.get(googleLinkCookie)?.value === '1';
    if (action === 'google/callback') {
      headers.append('Set-Cookie', googleLinkMarker(0, secure));
    }
    headers.set(
      'Location',
      linking ? `/profile?googleLinkError=${reason}` : `/login?googleError=${reason}`,
    );
    return new Response(null, { status: 303, headers });
  }

  const timeout = AbortSignal.timeout(multipartMaxBytes ? 30_000 : 10_000);
  try {
    const origin = configuredUrl(process.env.APP_ORIGIN).origin;
    const upstream = configuredUrl(process.env.BACKEND_API_URL);
    upstream.pathname = `${upstream.pathname.replace(/\/+$/, '')}${path}`;
    if (query) upstream.search = query.toString();
    const headers = new Headers({ Accept: image ? 'image/webp, application/json' : 'application/json' });
    const cookies = cookieNames.flatMap((name) => {
      const value = request.cookies.get(name)?.value;
      return value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`];
    });
    if (cookies.length) headers.set('Cookie', cookies.join('; '));

    let body: Uint8Array<ArrayBuffer> | undefined;
    if (request.method === 'POST' || request.method === 'PATCH' || request.method === 'DELETE') {
      if (
        request.headers.get('Origin') !== origin ||
        request.headers.get('X-CSRF-Protection') !== '1'
      ) {
        return failure(403, 'Invalid origin or missing session request header');
      }
      headers.set('Origin', origin);
      headers.set('X-CSRF-Protection', '1');
      // A 4,000-character message may be larger on the JSON wire when escaped.
      const limit = multipartMaxBytes ? multipartMaxBytes + maxBody :
        path.includes('/messages') ? 32 * 1024 : maxBody;
      if (Number(request.headers.get('Content-Length')) > limit) {
        return failure(413, 'Request body too large');
      }
      const bytes = await readBody(request, limit);
      if (!bytes) return failure(413, 'Request body too large');
      if (bytes.length) {
        const contentType = request.headers.get('Content-Type');
        const expectedType = multipartMaxBytes ? 'multipart/form-data' : 'application/json';
        if (!contentType || contentType.split(';')[0].trim().toLowerCase() !== expectedType) {
          return failure(415, `Expected ${expectedType}`);
        }
        headers.set('Content-Type', contentType);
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
      return failure(response.status, `${serviceLabel} is temporarily unavailable`, outgoing);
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
      const safe = action && location && redirectLocation(action, location, origin);
      if (!safe) return isGoogleFlow ? googleFailure(502) : failure(502, 'Unexpected authentication redirect');
      if (isGoogleFlow) outgoing.append('Set-Cookie', googleLinkMarker(0, secure));
      outgoing.set('Location', safe);
      return new Response(null, { status: response.status, headers: outgoing });
    }
    if (image && response.ok) {
      if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0].trim() !== 'image/webp' || !response.body) {
        await response.body?.cancel();
        return failure(502, 'Unexpected attachment response');
      }
      outgoing.set('Content-Type', 'image/webp');
      outgoing.set('X-Content-Type-Options', 'nosniff');
      outgoing.set('Cross-Origin-Resource-Policy', 'same-origin');
      return new Response(response.body, { headers: outgoing });
    }
    if (!response.headers.get('Content-Type')?.includes('application/json')) {
      await response.body?.cancel();
      return failure(502, `Unexpected ${serviceLabel.toLowerCase()} response`);
    }
    const result = await response.json();
    if (action === 'google/link' && response.ok) {
      const url = result?.data?.authorizationUrl;
      if (typeof url !== 'string' || !redirectLocation('google', url, origin)) {
        return failure(502, 'Unexpected authentication redirect');
      }
      if (result.success === true) {
        outgoing.append('Set-Cookie', googleLinkMarker(900, secure));
      }
    }
    return Response.json(result, { status: response.status, headers: outgoing });
  } catch {
    if (isGoogleFlow) return googleFailure(timeout.aborted ? 504 : 502);
    return timeout.aborted
      ? failure(504, `${serviceLabel} request timed out`)
      : failure(502, `${serviceLabel} is temporarily unavailable`);
  }
}
