'use client';

import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { notifySessionEnded, readSession } from '@/lib/auth-api';
import { conversationKeys, type Conversation, type ConversationStateEvent, type HiddenMessageEvent, type Page } from '@/lib/conversation-api';
import type { ChatMessage, ReadReceipt, TextPayload } from '@/lib/chat-messages';

type RejectedAck = { success: false; code: string; message: string };
type RoomAck = { success: true } | RejectedAck;
type DataAck<T> = { success: true; data: T } | RejectedAck;
type Room = { conversationId: string };
type MessageTarget = Room & { messageId: string };
export type TypingUpdate = Room & { userId: string; isTyping: boolean };
export type Presence = { userId: string; status: 'online' | 'offline'; lastSeenAt: string | null };

interface ServerEvents {
  'message:new': (message: ChatMessage) => void;
  'message:updated': (message: ChatMessage) => void;
  'message:deleted': (message: ChatMessage) => void;
  'message:hidden': (event: HiddenMessageEvent) => void;
  'message:read': (event: ReadReceipt) => void;
  'typing:updated': (event: TypingUpdate) => void;
  'presence:updated': (event: Presence) => void;
  'conversation:updated': (event: Room) => void;
  'conversation:state': (event: ConversationStateEvent) => void;
  'group:updated': (event: Room) => void;
  'group:membership-revoked': (event: Room) => void;
}

interface ClientEvents {
  'conversation:join': (payload: Room, ack: (result: RoomAck) => void) => void;
  'conversation:leave': (payload: Room, ack: (result: RoomAck) => void) => void;
  'message:send': (payload: Room & TextPayload, ack: (result: DataAck<ChatMessage>) => void) => void;
  'message:edit': (payload: MessageTarget & { content: string }, ack: (result: DataAck<ChatMessage>) => void) => void;
  'message:delete': (payload: MessageTarget, ack: (result: DataAck<ChatMessage>) => void) => void;
  'typing:start': (payload: Room) => void;
  'typing:stop': (payload: Room) => void;
  'presence:get': (payload: Room, ack: (result: DataAck<Presence>) => void) => void;
}

type ChatSocket = Socket<ServerEvents, ClientEvents>;
type Connection = 'connecting' | 'online' | 'offline';
const typingExpiryMs = 8000;
const ChatSocketContext = createContext<{
  socket: ChatSocket;
  connection: Connection;
  queueRoom: (work: () => Promise<void>) => void;
  typingByConversation: ReadonlyMap<string, ReadonlySet<string>>;
  membershipVersions: ReadonlyMap<string, number>;
  revokeGroup: (conversationId: string) => void;
} | null>(null);

export function ChatSocketProvider({ accountId, children }: { accountId: string; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [socket] = useState<ChatSocket>(() => io('/chat', {
    path: '/socket.io/',
    withCredentials: true,
    transports: ['websocket'],
    autoConnect: false,
    forceNew: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 750,
    reconnectionDelayMax: 8000,
    randomizationFactor: 0.5,
    timeout: 10_000,
  }));
  const [connection, setConnection] = useState<Connection>('connecting');
  const [typingByConversation, setTypingByConversation] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const [membershipVersions, setMembershipVersions] = useState<ReadonlyMap<string, number>>(new Map());
  const revokeGroup = useCallback((id: string) => {
    setMembershipVersions((previous) => new Map(previous).set(id, (previous.get(id) ?? 0) + 1));
    setTypingByConversation((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Map(previous);
      next.delete(id);
      return next;
    });

    const detail = { queryKey: conversationKeys.detail(accountId, id) };
    const history = { queryKey: conversationKeys.messages(accountId, id) };
    const list = { queryKey: conversationKeys.list(accountId) };
    void queryClient.cancelQueries(detail);
    void queryClient.cancelQueries(history);
    void queryClient.cancelQueries(list);
    queryClient.removeQueries(detail);
    queryClient.removeQueries(history);
    queryClient.setQueriesData<InfiniteData<Page<Conversation>>>(list, (data) => data?.pages && ({
      ...data,
      pages: data.pages.map((page) => ({ ...page, items: page.items.filter((thread) => thread.id !== id) })),
    }));
    void queryClient.resetQueries({ queryKey: conversationKeys.archivedUnread(accountId) });
    void queryClient.invalidateQueries(list);
  }, [accountId, queryClient]);
  const roomOperations = useRef(Promise.resolve());
  const queueRoom = useCallback((work: () => Promise<void>) => {
    // A late join must finish before the corresponding leave is sent.
    roomOperations.current = roomOperations.current.then(work).catch(() => {});
  }, []);
  useEffect(() => {
    let active = true;
    let recovering = false;
    let lastAuthRecovery = 0;
    let recoveryDelay = 1000;
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
    let activityTimer: ReturnType<typeof setTimeout> | undefined;
    const changedRooms = new Set<string>();
    function queueActivityRefresh(roomId?: string) {
      if (roomId) changedRooms.add(roomId);
      if (activityTimer) return;
      activityTimer = setTimeout(() => {
        activityTimer = undefined;
        void queryClient.invalidateQueries({ queryKey: conversationKeys.list(accountId) });
        for (const id of changedRooms) {
          void queryClient.invalidateQueries({ queryKey: conversationKeys.detail(accountId, id) });
        }
        changedRooms.clear();
      }, 120);
    }
    const typingTimers = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();

    function clearTypingTimers(conversationId?: string) {
      if (conversationId === undefined) {
        for (const timers of typingTimers.values()) for (const timer of timers.values()) clearTimeout(timer);
        typingTimers.clear();
        return;
      }
      for (const timer of typingTimers.get(conversationId)?.values() ?? []) clearTimeout(timer);
      typingTimers.delete(conversationId);
    }

    function onTyping({ conversationId, userId, isTyping }: TypingUpdate) {
      if (userId === accountId) return;
      const timers = typingTimers.get(conversationId) ?? new Map();
      clearTimeout(timers.get(userId));
      if (isTyping) {
        timers.set(userId, setTimeout(() => onTyping({ conversationId, userId, isTyping: false }), typingExpiryMs));
        typingTimers.set(conversationId, timers);
      } else {
        timers.delete(userId);
        if (!timers.size) typingTimers.delete(conversationId);
      }
      setTypingByConversation((previous) => {
        const current = previous.get(conversationId);
        if (Boolean(current?.has(userId)) === isTyping) return previous;
        const typers = new Set(current);
        if (isTyping) typers.add(userId);
        else typers.delete(userId);
        const next = new Map(previous);
        if (typers.size) next.set(conversationId, typers);
        else next.delete(conversationId);
        return next;
      });
    }

    function scheduleRecovery(delay: number) {
      if (!active || recoveryTimer) return;
      recoveryTimer = setTimeout(() => {
        recoveryTimer = undefined;
        void recoverSession(true);
      }, delay);
    }

    async function recoverSession(serverDisconnected = false) {
      if (!active) return;
      if (recovering) {
        if (serverDisconnected) scheduleRecovery(1000);
        return;
      }
      const cooldown = 5000 - (Date.now() - lastAuthRecovery);
      if (cooldown > 0) {
        if (serverDisconnected) scheduleRecovery(cooldown);
        return;
      }
      recovering = true;
      lastAuthRecovery = Date.now();
      try {
        const profile = await readSession();
        if (!active) return;
        if (profile?.id !== accountId) {
          notifySessionEnded();
        } else {
          recoveryDelay = 1000;
          if (!socket.connected) socket.connect();
        }
      } catch {
        if (serverDisconnected) {
          scheduleRecovery(recoveryDelay);
          recoveryDelay = Math.min(recoveryDelay * 2, 8000);
        }
      } finally {
        recovering = false;
      }
    }

    function onConnect() {
      if (recoveryTimer) clearTimeout(recoveryTimer);
      recoveryTimer = undefined;
      recoveryDelay = 1000;
      setConnection('online');
      void queryClient.invalidateQueries({ queryKey: conversationKeys.list(accountId) });
      void queryClient.invalidateQueries({ queryKey: conversationKeys.details(accountId) });
    }
    function onDisconnect(reason: string) {
      clearTypingTimers();
      setTypingByConversation(new Map());
      setConnection('offline');
      if (reason === 'io server disconnect') void recoverSession(true);
    }
    function onConnectError(error: Error) {
      setConnection('offline');
      if (error.message === 'Unauthorized') void recoverSession();
    }
    function onConversationUpdated({ conversationId }: Room) {
      void queryClient.invalidateQueries({ queryKey: conversationKeys.list(accountId) });
      void queryClient.invalidateQueries({ queryKey: conversationKeys.detail(accountId, conversationId) });
    }
    function onGroupUpdated(event: Room) {
      void queryClient.cancelQueries({ queryKey: conversationKeys.detail(accountId, event.conversationId) });
      void queryClient.cancelQueries({ queryKey: conversationKeys.list(accountId) });
      onConversationUpdated(event);
    }
    function onMembershipRevoked(event: Room) {
      clearTypingTimers(event.conversationId);
      revokeGroup(event.conversationId);
    }
    function onMessageChanged(event?: Room) {
      queueActivityRefresh();
      if (event) void queryClient.invalidateQueries({ queryKey: conversationKeys.messageSearch(accountId, event.conversationId) });
    }
    function onNewMessage(event: Room) {
      void queryClient.invalidateQueries({ queryKey: conversationKeys.messageSearch(accountId, event.conversationId) });
    }
    function onRead(event: ReadReceipt) {
      if (event.userId === accountId) onMessageChanged();
    }
    function onHidden(event: HiddenMessageEvent) {
      if (event.userId === accountId) onMessageChanged(event);
    }
    function onState(event: ConversationStateEvent) {
      if (event.userId === accountId) onConversationUpdated(event);
    }

    function onActivity(event: Room) {
      queueActivityRefresh(event.conversationId);
    }

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.on('conversation:updated', onActivity);
    socket.on('group:updated', onGroupUpdated);
    socket.on('conversation:state', onState);
    socket.on('message:new', onNewMessage);
    socket.on('message:updated', onMessageChanged);
    socket.on('message:deleted', onMessageChanged);
    socket.on('message:read', onRead);
    socket.on('message:hidden', onHidden);
    socket.on('typing:updated', onTyping);
    socket.on('group:membership-revoked', onMembershipRevoked);
    socket.connect();
    return () => {
      active = false;
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('conversation:updated', onActivity);
      clearTimeout(activityTimer);
      socket.off('group:updated', onGroupUpdated);
      socket.off('conversation:state', onState);
      socket.off('message:new', onNewMessage);
      socket.off('message:updated', onMessageChanged);
      socket.off('message:deleted', onMessageChanged);
      socket.off('message:read', onRead);
      socket.off('message:hidden', onHidden);
      socket.off('typing:updated', onTyping);
      socket.off('group:membership-revoked', onMembershipRevoked);
      if (recoveryTimer) clearTimeout(recoveryTimer);
      clearTypingTimers();
      socket.disconnect();
    };
  }, [accountId, queryClient, revokeGroup, socket]);

  return (
    <ChatSocketContext.Provider value={{ socket, connection, queueRoom, typingByConversation, membershipVersions, revokeGroup }}>
      {children}
    </ChatSocketContext.Provider>
  );
}

export function useChatSocket() {
  const chat = useContext(ChatSocketContext);
  if (!chat) throw new Error('An authenticated chat socket is required.');
  return chat;
}
