import { randomUUID } from 'node:crypto';

export const usernamePattern = /^[a-z0-9_]{3,40}$/;
export const usernameMessage =
  'Username must have 3–40 letters, numbers, or underscores';
export const normalizeUsername = (value: unknown) =>
  typeof value === 'string' ? value.toLowerCase() : value;

export function generatedUsername(id: string = randomUUID()) {
  return 'user_' + id.replaceAll('-', '');
}
