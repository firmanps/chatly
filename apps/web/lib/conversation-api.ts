import { isAxiosError } from 'axios';
import { apiClient } from './api-client';
import { AuthError } from './auth-api';
import type { ChatMessage, ImagePayload, ReadPointer, ReadReceipt, TextPayload } from './chat-messages';

export type PublicUser = { id: string; name: string; avatar: string | null };
export type SearchUser = PublicUser & { username: string };
export type GroupRole = 'ADMIN' | 'MEMBER';
export type GroupMember = PublicUser & { username?: string; role?: GroupRole };
export type GroupChange =
  | { kind: 'rename'; name: string }
  | { kind: 'add' | 'remove'; userId: string }
  | { kind: 'role'; userId: string; role: GroupRole }
  | { kind: 'leave' };

export type Conversation = {
  id: string;
  type: 'DIRECT' | 'GROUP';
  name: string | null;
  avatar?: string | null;
  participants: GroupMember[];
  myRole?: GroupRole;
  joinedAfterSequence?: string;
  membershipJoinedAt?: string;
  clearedThroughSequence?: string;
  archived: boolean;
  readPointers?: ReadPointer[];
  unreadCount: number;
  matchedMessage?: string;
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

export type Page<T> = { items: T[]; nextCursor: string | null; hasMore: boolean };
export type SharedContentKind = 'photos' | 'links';
export type SharedContentItem = { id: string; createdAt: string; attachmentId: string | null; links: string[] };
export type HiddenMessageEvent = { conversationId: string; messageId: string; userId: string };
export type ConversationStateEvent = { conversationId: string; userId: string };
export type ConversationAction = 'archive' | 'unarchive' | 'delete';
type CatchUpPage = Page<ChatMessage> & { hiddenIds?: string[]; lastSequence?: string };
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

const conversationDetailsKey = (accountId: string) => ['account', accountId, 'conversation'] as const;
const conversationListKey = (accountId: string) => ['account', accountId, 'conversations'] as const;

export const conversationKeys = {
  list: conversationListKey,
  archivedUnread: (accountId: string) => [...conversationListKey(accountId), 'archived-unread'] as const,
  details: conversationDetailsKey,
  detail: (accountId: string, id: string, version?: number) =>
    [...conversationDetailsKey(accountId), id, ...(version === undefined ? [] : [version])] as const,
  messages: (accountId: string, id: string) =>
    ['account', accountId, 'messages', id] as const,
  messageSearch: (accountId: string, id: string) =>
    ['account', accountId, 'messages', id, 'search'] as const,
  search: (accountId: string, term: string) =>
    ['account', accountId, 'user-search', term] as const,
  shared: (accountId: string, peerId: string, kind: SharedContentKind) =>
    ['account', accountId, 'shared-content', peerId, kind] as const,
};

export const conversationApi = {
  shared: (peerId: string, kind: SharedContentKind, before: string | undefined, signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<Page<SharedContentItem> & { conversationId: string | null }>>(
      `/conversations/direct/${encodeURIComponent(peerId)}/shared`, { params: { kind, before, limit: 12 }, signal },
    )),
  search: (q: string, cursor: string | undefined, signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<Page<SearchUser>>>('/users/search', {
      params: { q, limit: 20, cursor }, signal,
    })),
  list: (cursor: string | undefined, signal: AbortSignal, q?: string, archived = false) =>
    unwrap(apiClient.get<Envelope<Page<Conversation>>>('/conversations', {
      params: { limit: 20, cursor, q, archived: archived ? '1' : undefined }, signal,
    })),
  archivedUnread: (signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<{ count: number }>>('/conversations/archived/unread-count', { signal })),
  detail: (id: string, signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<Conversation>>(`/conversations/${encodeURIComponent(id)}`, { signal })),
  updateState: (id: string, action: ConversationAction, accountId: string) =>
    unwrap(apiClient.patch<Envelope<ConversationStateEvent>>(
      `/conversations/${encodeURIComponent(id)}/state`, { action, accountId },
      { headers: { 'X-CSRF-Protection': '1' } },
    )),
  openDirect: (recipientId: string) =>
    unwrap(apiClient.post<Envelope<{ id: string; type: 'DIRECT'; created: boolean }>>(
      '/conversations/direct', { recipientId },
      { headers: { 'X-CSRF-Protection': '1' } },
    )),
  history: (id: string, before: string | undefined, signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<Page<ChatMessage>>>(`/conversations/${encodeURIComponent(id)}/messages`, {
      params: { limit: 30, before }, signal,
    })),
  searchMessages: (id: string, q: string, before: string | undefined, signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<Page<ChatMessage>>>(`/conversations/${encodeURIComponent(id)}/messages/search`, {
      params: { q, before, limit: 20 }, signal,
    })),
  catchUp: (id: string, afterSequence: string, signal: AbortSignal) =>
    unwrap(apiClient.get<Envelope<CatchUpPage>>(`/conversations/${encodeURIComponent(id)}/messages`, {
      params: { limit: 100, afterSequence }, signal,
    })),
  sendText: (id: string, payload: TextPayload, signal: AbortSignal) =>
    unwrap(apiClient.post<Envelope<ChatMessage>>(
      `/conversations/${encodeURIComponent(id)}/messages`, payload,
      { headers: { 'X-CSRF-Protection': '1' }, signal },
    )),
  sendImage: (
    id: string,
    payload: ImagePayload,
    signal: AbortSignal,
    onProgress: (percent: number) => void,
  ) => {
    const body = new FormData();
    body.append('file', payload.file);
    body.append('clientMessageId', payload.clientMessageId);
    if (payload.replyToId) body.append('replyToId', payload.replyToId);
    return unwrap(apiClient.post<Envelope<ChatMessage>>(
      `/conversations/${encodeURIComponent(id)}/attachments`, body,
      {
        headers: { 'X-CSRF-Protection': '1' },
        signal,
        onUploadProgress: ({ progress }) => {
          if (progress !== undefined) onProgress(Math.round(progress * 100));
        },
      },
    ));
  },
  markRead: (id: string, sequence: string, signal: AbortSignal) =>
    unwrap(apiClient.post<Envelope<ReadReceipt>>(
      `/conversations/${encodeURIComponent(id)}/read`, { sequence },
      { headers: { 'X-CSRF-Protection': '1' }, signal },
    )),
  editMessage: (id: string, messageId: string, content: string, signal: AbortSignal) =>
    unwrap(apiClient.patch<Envelope<ChatMessage>>(
      `/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`, { content },
      { headers: { 'X-CSRF-Protection': '1' }, signal },
    )),
  deleteMessage: (id: string, messageId: string, signal: AbortSignal) =>
    unwrap(apiClient.delete<Envelope<ChatMessage>>(
      `/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`,
      { headers: { 'X-CSRF-Protection': '1' }, signal },
    )),
  hideMessage: (id: string, messageId: string, signal: AbortSignal) =>
    unwrap(apiClient.delete<Envelope<HiddenMessageEvent>>(
      `/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/me`,
      { headers: { 'X-CSRF-Protection': '1' }, signal },
    )),
};

const groupHeaders = { 'X-CSRF-Protection': '1' };

export const groupApi = {
  create: (name: string, memberIds: string[]) => unwrap(apiClient.post<Envelope<{ id: string }>>(
    '/conversations/group', { name, memberIds }, { headers: groupHeaders },
  )),
  uploadAvatar: (id: string, file: File, onProgress: (percent: number) => void) => {
    const body = new FormData();
    body.append('file', file);
    return unwrap(apiClient.patch<Envelope<{ conversationId: string; avatar: string }>>(
      `/conversations/${encodeURIComponent(id)}/avatar`, body, {
        headers: groupHeaders,
        onUploadProgress: ({ progress }) => {
          if (progress !== undefined) onProgress(Math.round(progress * 100));
        },
      },
    ));
  },
  change(id: string, change: GroupChange) {
    const path = `/conversations/${encodeURIComponent(id)}`;
    const options = { headers: groupHeaders };
    type Result = Envelope<{ conversationId: string; changed: boolean }>;
    switch (change.kind) {
      case 'rename': return unwrap(apiClient.patch<Result>(path, { name: change.name }, options));
      case 'add': return unwrap(apiClient.post<Result>(`${path}/members`, { userId: change.userId }, options));
      case 'remove': return unwrap(apiClient.delete<Result>(`${path}/members/${encodeURIComponent(change.userId)}`, options));
      case 'role': return unwrap(apiClient.patch<Result>(`${path}/members/${encodeURIComponent(change.userId)}`, { role: change.role }, options));
      case 'leave': return unwrap(apiClient.post<Result>(`${path}/leave`, undefined, options));
    }
  },
};

export function conversationHistoryStart({ joinedAfterSequence = '0', clearedThroughSequence = '0' }: Conversation) {
  return BigInt(clearedThroughSequence) > BigInt(joinedAfterSequence) ? clearedThroughSequence : joinedAfterSequence;
}

export function conversationTitle(conversation: Conversation, accountId: string) {
  const peer = conversation.participants.find(({ id }) => id !== accountId);
  if (conversation.type === 'GROUP') {
    return { name: conversation.name || 'Group chat', photo: conversation.avatar ?? undefined };
  }
  return { name: peer?.name ?? 'Direct conversation', photo: peer?.avatar };
}

export function messagePreview(message: Conversation['lastMessage']) {
  if (!message) return 'No messages yet';
  if (message.deletedAt) return 'Message deleted';
  return message.type === 'IMAGE' ? 'Photo' : message.content ?? '';
}
