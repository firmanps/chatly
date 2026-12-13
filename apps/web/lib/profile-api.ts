import { isAxiosError } from 'axios';
import { apiClient } from './api-client';
import { AuthError, type AuthProfile } from './auth-api';

type ProfileUpdate = Pick<AuthProfile, 'id' | 'name' | 'username' | 'avatar'>;
type Envelope<T> = { success: boolean; data: T; message?: string | string[] };
const csrf = { 'X-CSRF-Protection': '1' };

async function unwrap<T>(request: Promise<{ data: Envelope<T> }>): Promise<T> {
  try {
    const { data } = await request;
    if (data.success !== true) throw new AuthError(502, 'Unexpected account response. Try again.');
    return data.data;
  } catch (error) {
    if (!isAxiosError<Envelope<T>>(error)) throw error;
    const status = error.response?.status ?? 0;
    const message = error.response?.data?.message;
    if (status === 413) throw new AuthError(status, 'Choose an image no larger than 2 MiB.');
    if (status === 415) throw new AuthError(status, 'Choose a JPEG, PNG, or WebP image.');
    throw new AuthError(
      status,
      Array.isArray(message)
        ? message.join(' ')
        : message || 'Could not reach the account service. Try again.',
    );
  }
}

export const profileApi = {
  update: (fields: Partial<Pick<AuthProfile, 'name' | 'username'>>) =>
    unwrap(apiClient.patch<Envelope<ProfileUpdate>>('/users/me', fields, { headers: csrf })),
  uploadAvatar: (file: File, onProgress: (percent: number) => void) => {
    const body = new FormData();
    body.append('file', file);
    return unwrap(
      apiClient.patch<Envelope<ProfileUpdate>>('/users/me/avatar', body, {
        headers: csrf,
        onUploadProgress: ({ progress }) => {
          if (progress !== undefined) onProgress(Math.round(progress * 100));
        },
      }),
    );
  },
  googleStatus: (signal: AbortSignal) =>
    unwrap(
      apiClient.get<Envelope<{ linked: boolean; hasPassword: boolean }>>('/auth/google/status', {
        signal,
      }),
    ),
};
