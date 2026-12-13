'use client';

import { infiniteQueryOptions, isCancelledError, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChatSocket } from '@/components/chat-socket';
import { AuthError } from './auth-api';
import { compareSequence, mergeMessages, mergeReadPointer, type ChatMessage, type ImagePayload, type ReadPointer, type ReadReceipt, type TextPayload } from './chat-messages';
import { conversationApi, conversationHistoryStart, conversationKeys, type HiddenMessageEvent, type Page } from './conversation-api';
import { useChatActivity } from './use-chat-activity';

type OutgoingState = {
  createdAt: string;
  error?: string;
  retryable?: boolean;
};
type Outgoing =
  | (TextPayload & OutgoingState & { kind: 'TEXT' })
  | (ImagePayload & OutgoingState & { kind: 'IMAGE'; progress: number });

export function isConversationUnavailable(error: unknown) {
  return error instanceof AuthError && [403, 404].includes(error.status);
}

function historyKey(accountId: string, id: string, historyScope: string) {
  return [...conversationKeys.messages(accountId, id), historyScope] as const;
}

export function historyOptions(accountId: string, id: string, historyScope: string, before?: string) {
  const key = historyKey(accountId, id, historyScope);
  return infiniteQueryOptions({
    queryKey: before ? [...key, 'before', before] as const : key,
    initialPageParam: before,
    queryFn: ({ pageParam, signal }) => conversationApi.history(id, pageParam, signal),
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    gcTime: 5_000,
    staleTime: 3_000,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
}

export function useMessageThread(
  accountId: string,
  id: string,
  membershipStart: string,
  serverPointers: readonly ReadPointer[],
  peerId?: string,
  group?: { joinedAt?: string; version: number },
) {
  const { socket, connection, queueRoom, revokeGroup } = useChatSocket();
  const version = group?.version;
  const joinedAt = group?.joinedAt;
  const historyScope = version === undefined ? membershipStart : `${membershipStart}:${joinedAt ?? ''}:${version}`;
  const queryClient = useQueryClient();
  const [live, setLive] = useState<ChatMessage[]>([]);
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set());
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [imagePreviews, setImagePreviews] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [denied, setDenied] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [syncAttempt, setSyncAttempt] = useState(0);
  const [joinedId, setJoinedId] = useState<string>();
  const [historyWindow, setHistoryWindow] = useState<{ before?: string; page: Page<ChatMessage> }>();
  const [liveReadPointers, setLiveReadPointers] = useState<Record<string, string>>({});
  const imagePreviewsRef = useRef<ReadonlyMap<string, string>>(new Map());
  const readPointers = serverPointers.reduce(mergeReadPointer, liveReadPointers);
  const readSequence = readPointers[accountId] ?? membershipStart;
  const confirmedSequence = useRef<string | null>(null);
  const earliestLive = useRef<string | undefined>(undefined);
  const confirmedRead = useRef(readSequence);
  const pendingReads = useRef(new Set<string>());
  const lifetime = useRef<AbortController | null>(null);
  const inFlight = useRef(new Set<string>());
  const before = historyWindow?.before;
  const history = useInfiniteQuery({
    ...historyOptions(accountId, id, historyScope, before),
    enabled: !denied,
    initialData: historyWindow && { pages: [historyWindow.page], pageParams: [before] },
    refetchOnMount: !historyWindow,
  });
  const unavailable = denied || isConversationUnavailable(history.error);
  const connectedRoom = !unavailable && connection === 'online' && socket.id === joinedId ? joinedId : undefined;
  const activity = useChatActivity(id, connectedRoom, peerId);
  const historyAccessLost = version !== undefined && isConversationUnavailable(history.error);

  useEffect(() => {
    imagePreviewsRef.current = imagePreviews;
  }, [imagePreviews]);

  useEffect(() => () => {
    for (const previewUrl of imagePreviewsRef.current.values()) URL.revokeObjectURL(previewUrl);
  }, []);

  const removeOutgoing = useCallback((clientIds: ReadonlySet<string>) => {
    if (!clientIds.size) return;
    setOutgoing((previous) => previous.filter((item) => !clientIds.has(item.clientMessageId)));
  }, []);

  const releaseImagePreview = useCallback((clientMessageId: string) => {
    setImagePreviews((previous) => {
      const previewUrl = previous.get(clientMessageId);
      if (!previewUrl) return previous;
      URL.revokeObjectURL(previewUrl);
      const next = new Map(previous);
      next.delete(clientMessageId);
      return next;
    });
  }, []);

  const clearOutgoing = useCallback(() => {
    setImagePreviews((previous) => {
      for (const previewUrl of previous.values()) URL.revokeObjectURL(previewUrl);
      return new Map();
    });
    setOutgoing([]);
  }, []);

  useEffect(() => {
    if (historyAccessLost) revokeGroup(id);
  }, [historyAccessLost, id, revokeGroup]);

  useEffect(() => {
    earliestLive.current = live[0]?.sequence;
  }, [live]);

  const rememberHidden = useCallback((ids: string[]) => {
    if (!ids.length) return;
    setHiddenIds((previous) => ids.every((id) => previous.has(id)) ? previous : new Set([...previous, ...ids]));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    function onRevoked({ conversationId }: { conversationId: string }) {
      if (conversationId !== id) return;
      controller.abort();
      setDenied(true);
      setLive([]);
      clearOutgoing();
    }
    function onRead(event: ReadReceipt) {
      if (event.conversationId !== id || controller.signal.aborted) return;
      setLiveReadPointers((previous) => mergeReadPointer(previous, event));
    }
    function onHidden(event: HiddenMessageEvent) {
      if (event.conversationId === id && event.userId === accountId && !controller.signal.aborted) {
        rememberHidden([event.messageId]);
      }
    }
    socket.on('group:membership-revoked', onRevoked);
    socket.on('message:read', onRead);
    socket.on('message:hidden', onHidden);
    return () => {
      controller.abort();
      socket.off('group:membership-revoked', onRevoked);
      socket.off('message:read', onRead);
      socket.off('message:hidden', onHidden);
    };
  }, [accountId, clearOutgoing, id, rememberHidden, socket]);

  useEffect(() => {
    if (connection !== 'online' || !socket.id || unavailable || !lifetime.current) return;
    const socketId = socket.id;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, lifetime.current.signal]);
    const buffered: ChatMessage[] = [];
    let synced = false;

    function accept(items: ChatMessage[]) {
      if (!items.length || signal.aborted) return;
      setLive((previous) => mergeMessages(previous, items));
      const acknowledged = new Set(
        items.filter((message) => message.senderId === accountId).map((message) => message.clientMessageId),
      );
      if (acknowledged.size) {
        removeOutgoing(acknowledged);
      }
    }

    function onMessage(message: ChatMessage) {
      if (message.conversationId !== id || signal.aborted) return;
      if (synced) accept([message]);
      else buffered.push(message);
    }

    async function catchUp() {
      const pages = await queryClient.ensureInfiniteQueryData(historyOptions(accountId, id, historyScope));
      if (signal.aborted) return;

      const loaded = pages.pages.flatMap(({ items }) => items);
      const checkpoint = confirmedSequence.current ?? pages.pages[0]?.items[0]?.sequence ?? membershipStart;
      // Revalidate the loaded window after joining, including edits made before the room ACK.
      const oldestLoaded = loaded.at(-1)?.sequence;
      const oldestLive = earliestLive.current;
      const oldest = oldestLive && (!oldestLoaded || compareSequence(oldestLive, oldestLoaded) < 0)
        ? oldestLive : oldestLoaded;
      let cursor = oldest && compareSequence(oldest, checkpoint) <= 0
        ? (BigInt(oldest) - BigInt(1)).toString()
        : checkpoint;
      let confirmed = checkpoint;
      do {
        const page = await conversationApi.catchUp(id, cursor, signal);
        if (signal.aborted) return;
        if (page.hiddenIds) rememberHidden(page.hiddenIds);
        accept(page.items);
        const last = page.lastSequence ?? page.items.at(-1)?.sequence;
        if (last && compareSequence(last, confirmed) > 0) confirmed = last;
        if (!page.hasMore) break;
        if (!page.nextCursor || compareSequence(page.nextCursor, cursor) <= 0) {
          throw new Error('Could not continue syncing messages.');
        }
        cursor = page.nextCursor;
      } while (!signal.aborted);

      if (signal.aborted) return;
      confirmedSequence.current = confirmed;
      synced = true;
      accept(buffered.splice(0));
      void queryClient.invalidateQueries({ queryKey: [...historyKey(accountId, id, historyScope), 'before'] });
      setSyncError('');
    }

    socket.on('message:new', onMessage);
    socket.on('message:updated', onMessage);
    socket.on('message:deleted', onMessage);
    queueRoom(async () => {
      if (signal.aborted || socket.id !== socketId) return;
      try {
        if (version !== undefined || confirmedSequence.current !== null) {
          const detailKey = conversationKeys.detail(accountId, id, version ?? 0);
          const detail = version === undefined
            ? await queryClient.fetchQuery({
              queryKey: detailKey,
              queryFn: ({ signal }) => conversationApi.detail(id, signal),
            })
            : await conversationApi.detail(id, signal);
          if (signal.aborted || socket.id !== socketId) return;
          if (conversationHistoryStart(detail) !== membershipStart ||
            (version !== undefined && detail.membershipJoinedAt !== joinedAt)) {
            void queryClient.invalidateQueries({ queryKey: detailKey });
            return;
          }
        }
        const ack = await socket.timeout(10_000).emitWithAck('conversation:join', { conversationId: id });
        if (!ack.success) {
          if (ack.code === 'CONVERSATION_NOT_FOUND') {
            throw new AuthError(404, 'This conversation is unavailable.');
          }
          throw new Error(ack.message);
        }
        if (signal.aborted) return;
        setJoinedId(socketId);
        // Leave operations only wait for room ACKs, not for history pagination.
        void catchUp().catch(handleSyncError);
      } catch (error) {
        handleSyncError(error);
      }
    });

    function handleSyncError(error: unknown) {
      if (signal.aborted || isCancelledError(error)) return;
      if (isConversationUnavailable(error)) {
        lifetime.current?.abort();
        setDenied(true);
        setLive([]);
        clearOutgoing();
        if (version !== undefined) revokeGroup(id);
      } else {
        setSyncError(error instanceof Error ? error.message : 'Could not sync messages. Try again.');
      }
    }

    return () => {
      controller.abort();
      socket.off('message:new', onMessage);
      socket.off('message:updated', onMessage);
      socket.off('message:deleted', onMessage);
      queueRoom(async () => {
        // A timed-out join might still have been applied by the server.
        if (socket.id === socketId && socket.connected) {
          await socket.timeout(3000).emitWithAck('conversation:leave', { conversationId: id });
        }
      });
    };
  }, [accountId, clearOutgoing, connection, historyScope, id, joinedAt, membershipStart, queryClient, queueRoom, rememberHidden, removeOutgoing, revokeGroup, socket, syncAttempt, unavailable, version]);

  async function send(payload: TextPayload) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || denied || inFlight.current.has(payload.clientMessageId)) return;
    inFlight.current.add(payload.clientMessageId);
    setOutgoing((previous) => previous.some((item) => item.clientMessageId === payload.clientMessageId)
      ? previous.map((item) => item.clientMessageId === payload.clientMessageId ? { ...item, error: undefined } : item)
      : [...previous, { ...payload, kind: 'TEXT', createdAt: new Date().toISOString() }]);
    const { clientMessageId, content, replyToId } = payload;
    const text: TextPayload = { clientMessageId, content, ...(replyToId && { replyToId }) };
    try {
      let saved: ChatMessage;
      const event = { conversationId: id, ...text };
      const wireBytes = new TextEncoder().encode(JSON.stringify(['message:send', event])).length;
      if (socket.connected && socket.id === joinedId && wireBytes <= 16 * 1024 - 64) {
        const ack = await socket.timeout(10_000).emitWithAck('message:send', event);
        if (!ack.success) {
          const status = ack.code === 'CONVERSATION_NOT_FOUND' ? 404 :
            ['MESSAGE_IDEMPOTENCY_CONFLICT', 'CONFLICT'].includes(ack.code) ? 409 :
              ack.code === 'INVALID_PAYLOAD' ? 400 : 0;
          throw new AuthError(status, ack.message);
        }
        saved = ack.data;
      } else {
        saved = await conversationApi.sendText(id, text, signal);
        void queryClient.invalidateQueries({ queryKey: conversationKeys.list(accountId) });
      }
      if (signal.aborted) return;
      setLive((previous) => mergeMessages(previous, [saved]));
      removeOutgoing(new Set([text.clientMessageId]));
      return true;
    } catch (error) {
      if (signal.aborted) return;
      if (isConversationUnavailable(error)) {
        lifetime.current?.abort();
        setDenied(true);
        setLive([]);
        clearOutgoing();
        if (version !== undefined) revokeGroup(id);
        return;
      }
      const message = error instanceof AuthError
        ? error.message
        : 'Delivery could not be confirmed. You can retry this message.';
      const retryable = !(error instanceof AuthError && [400, 409].includes(error.status));
      setOutgoing((previous) => previous.map((item) =>
        item.clientMessageId === text.clientMessageId ? { ...item, error: message, retryable } : item,
      ));
    } finally {
      inFlight.current.delete(text.clientMessageId);
    }
  }

  async function sendImage(payload: ImagePayload) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || denied || inFlight.current.has(payload.clientMessageId)) return;
    inFlight.current.add(payload.clientMessageId);
    setImagePreviews((previous) => previous.has(payload.clientMessageId)
      ? previous : new Map(previous).set(payload.clientMessageId, payload.previewUrl));
    setOutgoing((previous) => previous.some((item) => item.clientMessageId === payload.clientMessageId)
      ? previous.map((item) => item.clientMessageId === payload.clientMessageId
        ? { ...item, error: undefined, retryable: undefined, progress: 0 } : item)
      : [...previous, { ...payload, kind: 'IMAGE', progress: 0, createdAt: new Date().toISOString() }]);
    try {
      const saved = await conversationApi.sendImage(id, payload, signal, (progress) => {
        setOutgoing((previous) => previous.map((item) => item.clientMessageId === payload.clientMessageId && item.kind === 'IMAGE'
          ? { ...item, progress } : item));
      });
      if (signal.aborted) return;
      setLive((previous) => mergeMessages(previous, [saved]));
      removeOutgoing(new Set([payload.clientMessageId]));
      void queryClient.invalidateQueries({ queryKey: conversationKeys.list(accountId) });
      return true;
    } catch (error) {
      if (signal.aborted) return;
      if (isConversationUnavailable(error)) {
        lifetime.current?.abort();
        setDenied(true);
        setLive([]);
        clearOutgoing();
        if (version !== undefined) revokeGroup(id);
        return;
      }
      const message = error instanceof AuthError && error.status >= 500
        ? 'Image service is temporarily unavailable. Retry with the same image.'
        : error instanceof AuthError ? error.message
          : 'Upload could not be confirmed. Retry with the same image.';
      const retryable = !(error instanceof AuthError && [400, 409, 413, 415].includes(error.status));
      setOutgoing((previous) => previous.map((item) => item.clientMessageId === payload.clientMessageId
        ? { ...item, error: message, retryable } : item));
    } finally {
      inFlight.current.delete(payload.clientMessageId);
    }
  }

  function retrySync() {
    if (connection !== 'online') return;
    setJoinedId(undefined);
    setSyncAttempt((attempt) => attempt + 1);
  }

  async function mutateMessage(messageId: string, change: { content: string } | { delete: true }) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || unavailable) return;
    const target = { conversationId: id, messageId };
    const editing = 'content' in change;
    const wireBytes = editing ? new TextEncoder().encode(JSON.stringify(['message:edit', { ...target, ...change }])).length : 0;
    let saved: ChatMessage;

    if (socket.connected && socket.id === connectedRoom && wireBytes <= 16 * 1024 - 64) {
      const ack = await (editing
        ? socket.timeout(10_000).emitWithAck('message:edit', { ...target, ...change })
        : socket.timeout(10_000).emitWithAck('message:delete', target));
      if (!ack.success) throw new AuthError(0, ack.message);
      saved = ack.data;
    } else {
      saved = editing
        ? await conversationApi.editMessage(id, messageId, change.content, signal)
        : await conversationApi.deleteMessage(id, messageId, signal);
    }

    if (signal.aborted) return;
    setLive((previous) => mergeMessages(previous, [saved]));
    void queryClient.invalidateQueries({ queryKey: conversationKeys.list(accountId) });
  }

  async function hideMessage(messageId: string) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || unavailable) return;
    const hidden = await conversationApi.hideMessage(id, messageId, signal);
    if (signal.aborted) return;
    rememberHidden([hidden.messageId]);
    const list = { queryKey: conversationKeys.list(accountId) };
    await queryClient.cancelQueries(list);
    void queryClient.invalidateQueries(list);
  }

  const markRead = useCallback(async (sequence: string) => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || unavailable || document.visibilityState !== 'visible') return;
    if (compareSequence(sequence, readSequence) <= 0 || compareSequence(sequence, confirmedRead.current) <= 0) return;
    if ([...pendingReads.current].some((pending) => compareSequence(sequence, pending) <= 0)) return;

    pendingReads.current.add(sequence);
    try {
      const receipt = await conversationApi.markRead(id, sequence, signal);
      if (signal.aborted) return;
      setLiveReadPointers((previous) => mergeReadPointer(previous, receipt));
      if (compareSequence(receipt.sequence, confirmedRead.current) > 0) {
        confirmedRead.current = receipt.sequence;
        const list = { queryKey: conversationKeys.list(accountId) };
        await queryClient.cancelQueries(list);
        void queryClient.invalidateQueries(list);
      }
    } catch {
      // A later visibility change, scroll, or reconnect can retry the read pointer.
    } finally {
      pendingReads.current.delete(sequence);
    }
  }, [accountId, id, queryClient, readSequence, unavailable]);

  const pages = history.data?.pages;
  const oldestLoaded = history.hasNextPage ? pages?.at(-1)?.items.at(-1)?.sequence : undefined;
  const merged = useMemo(() => mergeMessages(...(pages ?? []).map(({ items }) => items), live), [pages, live]);
  const messages = useMemo(() => merged.filter(({ id, sequence }) => !hiddenIds.has(id) &&
    (version === undefined || compareSequence(sequence, membershipStart) > 0) &&
    (!oldestLoaded || compareSequence(sequence, oldestLoaded) >= 0) &&
    (!before || compareSequence(sequence, before) < 0)), [merged, hiddenIds, version, membershipStart, oldestLoaded, before]);
  const ownIds = useMemo(() => new Set(
    merged.filter(({ senderId }) => senderId === accountId).map(({ clientMessageId }) => clientMessageId),
  ), [merged, accountId]);

  async function openSearchResult(target: ChatMessage, signal: AbortSignal) {
    const session = lifetime.current?.signal;
    if (!session || session.aborted || unavailable || target.conversationId !== id || hiddenIds.has(target.id)) return false;
    const loaded = messages.find((message) => message.id === target.id);
    if (loaded) return !loaded.deletedAt;

    // History's cursor is exclusive, so the target is the first item in this window.
    const sequence = BigInt(target.sequence);
    const cursor = sequence < BigInt('9223372036854775807') ? (sequence + BigInt(1)).toString() : undefined;
    const requestSignal = AbortSignal.any([session, signal]);
    const page = await conversationApi.history(id, cursor, requestSignal);
    if (requestSignal.aborted || !page.items.some((message) => message.id === target.id && !message.deletedAt)) return false;
    setHistoryWindow({ before: cursor, page });
    return true;
  }

  return {
    history,
    draftKey: [...conversationKeys.messages(accountId, id), 'draft', historyScope] as const,
    messages,
    outgoing: before ? [] : outgoing.filter(({ clientMessageId }) => !ownIds.has(clientMessageId)),
    isHistorical: Boolean(before),
    returnToLatest: () => setHistoryWindow(undefined),
    openSearchResult,
    connection,
    syncError,
    retrySync,
    denied: unavailable,
    markRead,
    mutateMessage,
    hideMessage,
    hiddenIds,
    imagePreviews,
    releaseImagePreview,
    peerReadSequence: peerId ? readPointers[peerId] : undefined,
    ...activity,
    send,
    sendImage,
    discardOutgoing: (clientMessageId: string) => {
      releaseImagePreview(clientMessageId);
      removeOutgoing(new Set([clientMessageId]));
    },
  };
}
