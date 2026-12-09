'use client';

import { useEffect, useRef, useState } from 'react';
import { useChatSocket, type Presence } from '@/components/chat-socket';

const typingIdleMs = 2000;
const typingRefreshMs = 3000;

export function useChatActivity(conversationId: string, joinedId?: string, peerId?: string) {
  const { socket, typingByConversation } = useChatSocket();
  const [presence, setPresence] = useState<{ socketId: string; value: Presence }>();
  const typers = typingByConversation.get(conversationId);
  const notifyTyping = useRef<(typing: boolean) => void>(null);

  useEffect(() => {
    if (!joinedId) return;
    const socketId = joinedId;
    const room = { conversationId };
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let lastStart: number | undefined;
    let active = true;
    let presenceEventReceived = false;

    function stopTyping() {
      clearTimeout(idleTimer);
      if (lastStart === undefined) return;
      lastStart = undefined;
      if (socket.id === socketId && socket.connected) socket.emit('typing:stop', room);
    }

    function updateTyping(typing: boolean) {
      if (!typing) return stopTyping();
      if (socket.id !== socketId || !socket.connected || document.hidden) return;
      const now = Date.now();
      if (lastStart === undefined || now - lastStart >= typingRefreshMs) {
        socket.emit('typing:start', room);
        lastStart = now;
      }
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stopTyping, typingIdleMs);
    }

    function onPresence(value: Presence) {
      if (!peerId || value.userId !== peerId) return;
      presenceEventReceived = true;
      setPresence({ socketId, value });
    }

    function onVisibility() {
      if (document.hidden) stopTyping();
    }

    notifyTyping.current = updateTyping;
    document.addEventListener('visibilitychange', onVisibility);
    socket.on('presence:updated', onPresence);
    if (peerId) {
      void socket.timeout(10_000).emitWithAck('presence:get', room).then((ack) => {
        if (active && socket.id === socketId && !presenceEventReceived && ack.success && ack.data.userId === peerId) {
          setPresence({ socketId, value: ack.data });
        }
      }).catch(() => {});
    }

    return () => {
      active = false;
      notifyTyping.current = null;
      stopTyping();
      document.removeEventListener('visibilitychange', onVisibility);
      socket.off('presence:updated', onPresence);
    };
  }, [conversationId, joinedId, peerId, socket]);

  return {
    presence: presence?.socketId === joinedId ? presence?.value : undefined,
    isTyping: Boolean(joinedId && (peerId ? typers?.has(peerId) : typers?.size)),
    setTyping: (typing: boolean) => notifyTyping.current?.(typing),
  };
}
