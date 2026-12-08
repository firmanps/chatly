const apiUrl = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4002').replace(/\/+$/, '');

export interface AuthProfile {
  id: string;
  name: string;
  email: string;
  avatar: string | null;
  emailVerifiedAt: string | null;
}

export class AuthError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, method: 'GET' | 'POST', body?: object): Promise<T> {
  const headers = new Headers();
  if (method === 'POST') headers.set('X-CSRF-Protection', '1');
  if (body) headers.set('Content-Type', 'application/json');

  let response: Response;
  try {
    response = await fetch(`${apiUrl}/auth${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'include',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AuthError(0, 'Could not reach the authentication service. Try again.');
  }

  const result = await response.json().catch(() => null) as {
    success?: boolean;
    data?: T;
    message?: string | string[];
  } | null;
  if (!response.ok || result?.success !== true) {
    const message = Array.isArray(result?.message) ? result.message.join(' ') : result?.message;
    throw new AuthError(
      response.status,
      response.status >= 500 ? 'Authentication is temporarily unavailable. Try again.' : message || 'Authentication request failed.',
    );
  }
  return result.data as T;
}

export const authApi = {
  login: (email: string, password: string) => request('/login', 'POST', { email, password }),
  register: (name: string, email: string, password: string) =>
    request<{ registrationId: string; email: string }>('/register', 'POST', { name, email, password }),
  verify: (registrationId: string, otp: string) =>
    request('/verify-email', 'POST', { registrationId, otp }),
  resend: (registrationId: string) => request('/resend-otp', 'POST', { registrationId }),
  forgot: (email: string) => request('/forgot-password', 'POST', { email }),
  reset: (email: string, code: string, newPassword: string) =>
    request('/reset-password', 'POST', { email, code, newPassword }),
  logout: () => request('/logout', 'POST'),
  googleUrl: `${apiUrl}/auth/google`,
};

async function readProfile() {
  try {
    return await request<AuthProfile>('/me', 'GET');
  } catch (error) {
    if (error instanceof AuthError && error.status === 401) return null;
    throw error;
  }
}

let pendingSession: Promise<AuthProfile | null> | undefined;

async function loadSession() {
  const profile = await readProfile();
  if (profile) return profile;

  async function refresh() {
    // Another tab may already have rotated the shared refresh cookie.
    const current = await readProfile();
    if (current) return current;
    try {
      await request('/refresh', 'POST');
    } catch (error) {
      if (error instanceof AuthError && error.status === 401) return null;
      throw error;
    }
    return readProfile();
  }

  return navigator.locks ? navigator.locks.request('chatly:auth-refresh', refresh) : refresh();
}

export function readSession(): Promise<AuthProfile | null> {
  if (!pendingSession) {
    pendingSession = loadSession().finally(() => { pendingSession = undefined; });
  }
  return pendingSession;
}

export async function logout() {
  try {
    await authApi.logout();
  } catch (error) {
    if (!(error instanceof AuthError) || error.status !== 401) throw error;
    if (await readSession()) await authApi.logout();
  }
}
