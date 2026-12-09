import { isAxiosError } from 'axios';
import { apiClient } from './api-client';
import { AuthError } from './auth-api';

export type PublicUser = { id: string; name: string; avatar: string | null };

export type Conversation = {
  id: string;
  type: 'DIRECT' | 'GROUP';
  name: string | null;
  participants: PublicUser[];
  unreadCount: number;
  lastMessageAt: string | null;
  createdAt: string;
  lastMessage: {
    id: string;
    senderId: string;
    type: 'TEXT' | 'IMAGE';
    content: string | null;
    createdAt: string;
    deletedAt: string | null;
  } | null;
};

type Page<T> = { items: T[]; nextCursor: string | null; hasMore: boolean };
type Envelope<T> = { success: boolean; data: T; message?: string | string[] };

async function unwrap<T>(request: Promise<{ data: Envelope<T> }>): Promise<T> {
  try {
    const { data } = await request;
    if (data?.success !== true || data.data == null) {
      throw new AuthError(502, 'The service returned an unexpected response.');
    }
    return data.data;
  } catch (error) {
    if (!isAxiosError<Envelope<T>>(error) || error.code === 'ERR_CANCELED') throw error;
    const status = error.response?.status ?? 0;
    if (status === 429) {
      const wait = Number(error.response?.headers['retry-after']);
      const hint = Number.isFinite(wait) && wait > 0
        ? `Try again in about ${Math.ceil(wait)} seconds.`
        : 'Wait a moment and try again.';
      throw new AuthError(status, `You’ve made several requests in a short time. ${hint}`);
    }
    const message = error.response?.data?.message;
    throw new AuthError(
      status,
      status === 0 || status >= 500
        ? 'The service is temporarily unavailable. Try again.'
        : Array.isArray(message) ? message.join(' ') : message || 'Could not complete your request.',
    );
  }
}

export const conversationKeys = {
  list: (accountId: string) => ['account', accountId, 'conversations'] as const,
  detail: (accountId: string, id: string) =>
    ['account', accountId, 'conversation', id] as const,
  search: (accountId: string, term: string) =>
    ['account', accountId, 'user-search', term] as const,
};

export const conversationApi = {
  search: (q: string, cursor: string | undefined, signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<Page<PublicUser>>>('/users/search', {
      params: { q, limit: 20, cursor }, signal,
    })),
  list: (cursor: string | undefined, signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<Page<Conversation>>>('/conversations', {
      params: { limit: 20, cursor }, signal,
    })),
  detail: (id: string, signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<Conversation>>(`/conversations/${encodeURIComponent(id)}`, { signal })),
  openDirect: (recipientId: string) =>
    unwrap(apiClient.post<Envelope<{ id: string; type: 'DIRECT'; created: boolean }>>(
      '/conversations/direct', { recipientId },
      { headers: { 'X-CSRF-Protection': '1' } },
    )),
};

export function conversationTitle(conversation: Conversation, accountId: string) {
  const peer = conversation.participants.find(({ id }) => id !== accountId);
  if (conversation.type === 'GROUP') {
    return { name: conversation.name || 'Group chat', photo: undefined };
  }
  return { name: peer?.name ?? 'Direct conversation', photo: peer?.avatar };
}

export function messagePreview(message: Conversation['lastMessage']) {
  if (!message) return 'No messages yet';
  if (message.deletedAt) return 'Message deleted';
  return message.type === 'IMAGE' ? 'Photo' : message.content ?? '';
}
