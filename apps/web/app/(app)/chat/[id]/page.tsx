'use client';

import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import Link from 'next/link';
import { Suspense, use, useEffect, useRef, useState } from 'react';
import { AuthError } from '@/lib/auth-api';
import { avatarUrl } from '@/lib/avatar-url';
import type { ChatMessage } from '@/lib/chat-messages';
import {
  conversationApi,
  conversationKeys,
  conversationHistoryStart,
  conversationTitle,
  type Conversation as ConversationDetails,
} from '@/lib/conversation-api';
import { isConversationUnavailable, useMessageThread } from '@/lib/use-message-thread';
import { ProtectedPage, useActiveProfile } from '@/components/auth-gate';
import { Avatar } from '@/components/avatar';
import { BackLink } from '@/components/back-link';
import { useChatSocket } from '@/components/chat-socket';
import { ConversationShell } from '@/components/conversation-shell';
import { GroupInfo } from '@/components/group-dialogs';
import { DirectContactInfo } from '@/components/contact-profile';
import { MessageThread } from '@/components/message-thread';
import { MessageSearch } from '@/components/message-search';
import { ErrorAlert } from '@/components/error-alert';
import { AppPageSkeleton } from '@/components/page-skeleton';
import { ScreenScroll } from '@/components/screen-scroll';
import { Button } from '@/components/ui/button';

const formatLastSeen = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Conversation({ id }: { id: string }) {
  const { profile } = useActiveProfile();
  const { membershipVersions, revokeGroup } = useChatSocket();
  const version = membershipVersions.get(id) ?? 0;
  const detail = useQuery({
    queryKey: conversationKeys.detail(profile.id, id, version),
    queryFn: ({ signal }) => conversationApi.detail(id, signal),
    refetchOnMount: 'always',
    gcTime: 0,
  });

  const groupAccessLost = detail.data?.type === 'GROUP' && isConversationUnavailable(detail.error);
  useEffect(() => {
    if (groupAccessLost) revokeGroup(id);
  }, [groupAccessLost, id, revokeGroup]);

  if (detail.isError) {
    const unavailable =
      detail.error instanceof AuthError && [400, 403, 404].includes(detail.error.status);
    return (
      <ConversationShell selectedId={id} hideSelected>
        <header className="conversation-header"><BackLink /></header>
        <ScreenScroll>
          <div className="grid gap-3 p-4">
            <ErrorAlert message={unavailable ? 'This conversation is unavailable.' : detail.error.message} />
            {unavailable ? (
              <Button asChild variant="outline"><Link href="/chats">Back to chats</Link></Button>
            ) : (
              <Button variant="outline" onClick={() => void detail.refetch()}>Try again</Button>
            )}
          </div>
        </ScreenScroll>
      </ConversationShell>
    );
  }

  if (!detail.isSuccess || !detail.isFetchedAfterMount) {
    return (
      <ConversationShell selectedId={id} hideSelected>
        <AppPageSkeleton screen="conversation" />
      </ConversationShell>
    );
  }

  return <ActiveConversation
    key={`${id}:${version}:${conversationHistoryStart(detail.data)}:${detail.data.membershipJoinedAt ?? ''}`}
    conversation={detail.data}
    accountId={profile.id}
    version={version}
  />;
}

function ActiveConversation({ conversation, accountId, version }: {
  conversation: ConversationDetails; accountId: string; version: number;
}) {
  const id = conversation.id;
  const isGroup = conversation.type === 'GROUP';
  const membershipStart = conversationHistoryStart(conversation);
  const peerId = conversation.type === 'DIRECT'
    ? conversation.participants.find(({ id }) => id !== accountId)?.id
    : undefined;
  const thread = useMessageThread(accountId, id, membershipStart, conversation.readPointers ?? [], peerId,
    isGroup ? { joinedAt: conversation.membershipJoinedAt, version } : undefined);
  const [searchOpen, setSearchOpen] = useState(false);
  const [jump, setJump] = useState<{ id: string }>();
  const searchButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!jump) return;
    const timer = setTimeout(() => setJump(undefined), 3000);
    return () => clearTimeout(timer);
  }, [jump]);

  function closeSearch() {
    setSearchOpen(false);
    searchButton.current?.focus({ preventScroll: true });
  }

  async function selectSearchResult(message: ChatMessage, signal: AbortSignal) {
    const opened = await thread.openSearchResult(message, signal);
    if (!opened || signal.aborted) return false;
    setJump({ id: message.id });
    closeSearch();
    return true;
  }

  if (thread.denied) {
    return (
      <ConversationShell selectedId={id} hideSelected>
        <header className="conversation-header"><BackLink /></header>
        <ScreenScroll>
          <div className="grid gap-3 p-4">
            <ErrorAlert message="This conversation is unavailable." />
            <Button asChild variant="outline"><Link href="/chats">Back to chats</Link></Button>
          </div>
        </ScreenScroll>
      </ConversationShell>
    );
  }
  const { name, photo } = conversationTitle(conversation, accountId);
  const peer = conversation.participants.find(({ id }) => id === peerId);
  const presence = thread.presence;
  const activity = thread.isTyping ? (peerId ? 'Typing…' : 'Someone is typing…') :
    presence?.status === 'online' ? 'Online' :
      presence?.lastSeenAt ? `Last seen ${formatLastSeen.format(new Date(presence.lastSeenAt))}` : '';

  return (
    <ConversationShell selectedId={id}>
      <header className="conversation-header">
        <BackLink />
        {isGroup ? <GroupInfo conversation={conversation} /> : peer ? (
          <DirectContactInfo accountId={accountId} contact={peer} activity={activity} />
        ) : (
        <>
          <Avatar name={name} photo={avatarUrl(photo)} size={40} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-semibold">{name}</h1>
            <p role="status" className="truncate empty:hidden" data-chat-activity>{activity}</p>
          </div>
        </>
        )}
        {conversation.type === 'DIRECT' && (
          <Button ref={searchButton} type="button" variant="ghost" size="icon" className="icon-button me-2"
            aria-label={searchOpen ? 'Close message search' : 'Search in chat'} aria-expanded={searchOpen}
            aria-controls={searchOpen ? 'thread-message-search' : undefined}
            onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}>
            {searchOpen ? <X aria-hidden="true" /> : <Search aria-hidden="true" />}
          </Button>
        )}
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div inert={searchOpen} className="flex min-h-0 flex-1 flex-col">
          <MessageThread thread={thread} accountId={accountId} jump={jump} searchOpen={searchOpen}
            groupMembers={isGroup ? conversation.participants : undefined} />
        </div>
        {searchOpen && (
          <MessageSearch conversationId={id} accountId={accountId} membershipStart={membershipStart}
            hiddenIds={thread.hiddenIds} onSelect={selectSearchResult} onClose={closeSearch} />
        )}
      </div>
    </ConversationShell>
  );
}

function ChatRoute({ params }: { params: Promise<{ id: string }> }) {
  const id = use(params).id.toLowerCase();
  return <Conversation key={id} id={id} />;
}

export default function ConversationPage(props: { params: Promise<{ id: string }> }) {
  return (
    <ProtectedPage fallback={<AppPageSkeleton screen="conversation" />}>
      <Suspense fallback={<AppPageSkeleton screen="conversation" />}>
        <ChatRoute {...props} />
      </Suspense>
    </ProtectedPage>
  );
}
