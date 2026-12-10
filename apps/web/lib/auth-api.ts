import { apiClient } from './api-client';
import { isAxiosError, type InternalAxiosRequestConfig } from 'axios';
import { saveAuthFlow } from './auth-flow';

export interface AuthProfile {
  id: string;
  name: string;
  username: string;
  email: string;
  avatar: string | null;
  emailVerifiedAt: string | null;
}

export class AuthError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function recoveryLimitMessage(path: string, retryAfter: unknown) {
  const requestCode = path === '/forgot-password';
  const reason = requestCode
    ? 'You’ve requested too many reset codes.'
    : 'You’ve tried to reset your password too many times.';
  const seconds = Number(retryAfter);
  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    return `${reason} Please wait up to an hour before trying again.`;
  }
  const unit = seconds < 60 ? 'second' : 'minute';
  const amount = seconds < 60 ? seconds : Math.ceil(seconds / 60);
  const nextAction = requestCode ? 'request another code' : 'try again';
  return `${reason} You can ${nextAction} in about ${amount} ${unit}${amount === 1 ? '' : 's'}.`;
}

async function request<T>(path: string, method: 'GET' | 'POST', body?: object): Promise<T> {
  let response;
  try {
    response = await apiClient.request<{
      success?: boolean;
      data?: T;
      message?: string | string[];
    } | null>({
      url: `/auth${path}`,
      method,
      headers: method === 'POST'
        ? { 'X-CSRF-Protection': '1', 'Content-Type': 'application/json' }
        : undefined,
      data: body,
      validateStatus: () => true,
    });
  } catch {
    throw new AuthError(0, 'Could not reach the authentication service. Try again.');
  }

  const result = response.data;
  if (response.status >= 400 || result?.success !== true) {
    if (response.status === 429 && (path === '/forgot-password' || path === '/reset-password')) {
      throw new AuthError(429, recoveryLimitMessage(path, response.headers['retry-after']));
    }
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
  register: (name: string, username: string, email: string, password: string) =>
    request<{ registrationId: string; email: string }>('/register', 'POST', { name, username, email, password }),
  verify: (registrationId: string, otp: string) =>
    request('/verify-email', 'POST', { registrationId, otp }),
  resend: (registrationId: string) => request('/resend-otp', 'POST', { registrationId }),
  forgot: (email: string) => request('/forgot-password', 'POST', { email }),
  reset: (email: string, code: string, newPassword: string) =>
    request('/reset-password', 'POST', { email, code, newPassword }),
  logout: () => request('/logout', 'POST'),
  linkGoogle: (password: string) => request<{ authorizationUrl: string }>('/google/link', 'POST', { password }),
  googleUrl: '/api/auth/google',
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
export const sessionEndedEvent = 'chatly:session-ended';

export function notifySessionEnded() {
  saveAuthFlow(null);
  window.dispatchEvent(new Event(sessionEndedEvent));
  try {
    localStorage.setItem(sessionEndedEvent, crypto.randomUUID());
  } catch {
    // The current tab still receives the event if storage is unavailable.
  }
}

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

  if (!navigator.locks) return refresh();

  // Bound the wait for another tab without refreshing concurrently.
  const signal = AbortSignal.timeout(25_000);
  try {
    return await navigator.locks.request('chatly:auth-refresh', { signal }, refresh);
  } catch (error) {
    if (error !== signal.reason) throw error;
    const current = await readProfile();
    if (current) return current;
    throw new AuthError(0, 'Could not restore your session. Please try again.');
  }
}

export function readSession(): Promise<AuthProfile | null> {
  if (!pendingSession) {
    pendingSession = loadSession().finally(() => { pendingSession = undefined; });
  }
  return pendingSession;
}

type RetryableRequest = InternalAxiosRequestConfig & { sessionRetried?: boolean };

apiClient.interceptors.response.use(undefined, async (error: unknown) => {
  if (typeof window === 'undefined' || !isAxiosError(error)) throw error;
  const config: RetryableRequest | undefined = error.config;
  if (
    error.response?.status !== 401 ||
    !config?.url?.startsWith('/') ||
    config.url.startsWith('//') ||
    config.url.startsWith('/auth') ||
    config.sessionRetried ||
    config.signal?.aborted
  ) {
    throw error;
  }

  if (!(await readSession())) {
    notifySessionEnded();
    throw error;
  }
  if (config.signal?.aborted) throw error;
  config.sessionRetried = true;
  return apiClient.request(config);
});

export async function logout() {
  try {
    await authApi.logout();
  } catch (error) {
    if (!(error instanceof AuthError) || error.status !== 401) throw error;
    if (await readSession()) await authApi.logout();
  }
  notifySessionEnded();
}
