'use client';

import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { historyOptions } from '@/lib/use-message-thread';
import { Archive, ArrowLeft, MessageSquarePlus, Search, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useLayoutEffect, useEffect, useRef, useState, type ReactNode } from 'react';
import { avatarUrl } from '@/lib/avatar-url';
import {
  conversationApi,
  conversationKeys,
  conversationHistoryStart,
  conversationTitle,
  messagePreview,
} from '@/lib/conversation-api';
import { ProtectedPage, useActiveProfile } from './auth-gate';
import { AppPageSkeleton } from './page-skeleton';
import { Avatar } from './avatar';
import { useChatSocket } from './chat-socket';
import { ConversationActions } from './conversation-actions';
import { BottomNav } from './bottom-nav';
import { EmptyState } from './empty-state';
import { ErrorAlert } from './error-alert';
import { NewGroup } from './group-dialogs';
import { ScreenScroll } from './screen-scroll';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Item } from './ui/item';
import { Skeleton } from './ui/skeleton';

const formatTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function ConversationList({ selectedId, hideSelected }: { selectedId?: string; hideSelected?: boolean }) {
  const { profile } = useActiveProfile();
  const { typingByConversation, connection, membershipVersions } = useChatSocket();
  const client = useQueryClient();
  const listFreshnessMs = connection === 'online' ? 15_000 : 0;
  const [query, setQuery] = useState('');
  const [settled, setSettled] = useState('');
  const [archived, setArchived] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const term = query.trim();
  const searchReady = term.length >= 2 && term === settled;

  useEffect(() => {
    if (term.length < 2) return;
    const timer = setTimeout(() => setSettled(term), 300);
    return () => clearTimeout(timer);
  }, [term]);

  function clearSearch() {
    setQuery('');
    setSettled('');
  }

  const baseKey = conversationKeys.list(profile.id);
  const listKey = archived ? [...baseKey, 'archived'] : baseKey;
  const archivedUnread = useQuery({
    staleTime: listFreshnessMs,
    queryKey: conversationKeys.archivedUnread(profile.id),
    queryFn: ({ signal }) => conversationApi.archivedUnread(signal),
  }).data?.count ?? 0;
  const list = useInfiniteQuery({
    staleTime: listFreshnessMs,
    queryKey: term ? [...listKey, 'search', term] : listKey,
    enabled: !term || searchReady,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => conversationApi.list(pageParam, signal, term || undefined, archived),
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
  });
  const { fetchNextPage, hasNextPage, isFetchNextPageError, isFetchingNextPage } = list;
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;

    const root = sentinel.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void fetchNextPage();
    }, { root, rootMargin: '160px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetchNextPageError, isFetchingNextPage, hideSelected, selectedId, list.data]);
  const threads = [...new Map(
    list.data?.pages.flatMap(({ items }) => items.map((item) => [item.id, item] as const)),
  ).values()].filter((thread) => !hideSelected || thread.id !== selectedId);

  return (
    <>
      <header className="chat-list-header">
        <h1><span className="brand-mark" aria-hidden="true" /> Chatly</h1>
        <div className="header-actions">
          <NewGroup accountId={profile.id} />
          <Link href="/profile" aria-label="Your profile">
            <Avatar name={profile.name} photo={avatarUrl(profile.avatar)} size={34} />
          </Link>
        </div>
      </header>
      <div className="px-4 pb-3">
        <div className="search-box">
          <Search size={18} aria-hidden="true" />
          <input ref={searchInput} type="text" aria-label="Search names or messages"
            placeholder="Search names or messages" maxLength={100} value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
              clearSearch();
              event.currentTarget.blur();
            }} />
          {query && (
            <Button variant="ghost" size="icon" className="rounded-full" aria-label="Clear chat search"
              onClick={() => { clearSearch(); searchInput.current?.focus(); }}>
              <X size={16} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <div className="px-4 pb-2">
        <Button size="lg" variant="ghost" className="w-full justify-start" onClick={() => setArchived(!archived)}>
          {archived ? <ArrowLeft aria-hidden="true" /> : <Archive aria-hidden="true" />}
          {archived ? 'Back to chats' : 'Archived chats'}
          {!archived && archivedUnread > 0 && (
            <span className="ml-auto tabular-nums font-semibold text-[var(--green)]">
              {archivedUnread}<span className="sr-only"> {archivedUnread === 1 ? 'chat' : 'chats'} with unread messages</span>
            </span>
          )}
        </Button>
      </div>
      <ScreenScroll as={selectedId ? 'section' : 'main'} className="chat-list" aria-label="Conversations">
        {term.length === 1 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Enter at least two characters.</p>
        ) : (term && !searchReady) || list.isPending ? (
          <div role="status" className="grid gap-3 p-4">
            <span className="sr-only">{term ? 'Searching chats' : 'Loading conversations'}</span>
            {[0, 1, 2].map((row) => <Skeleton key={row} className="h-14 rounded-xl" />)}
          </div>
        ) : list.isError && !list.data ? (
          <div className="grid gap-3 p-4">
            <ErrorAlert message={list.error.message} />
            <Button variant="outline" onClick={() => void list.refetch()}>Try again</Button>
          </div>
        ) : threads.length ? (
          <>
            <ul>
              {threads.map((thread) => {
                const { name, photo } = conversationTitle(thread, profile.id);
                const time = thread.lastMessageAt ?? thread.createdAt;
                const selected = selectedId === thread.id;
                const threadArchived = thread.archived;
                const match = thread.matchedMessage;
                const typing = !match && Boolean(typingByConversation.get(thread.id)?.size);
                return (
                  <li key={thread.id} className="relative">
                    <Item asChild className="person-row flex-nowrap pe-14! aria-[current=page]:bg-accent">
                      <Link
                        href={`/chat/${encodeURIComponent(thread.id)}`}
                        onNavigate={() => {
                          if (selectedId === thread.id) return;
                          const version = membershipVersions.get(thread.id) ?? 0;
                          const start = conversationHistoryStart(thread);
                          const scope = thread.type === 'GROUP' ? `${start}:${thread.membershipJoinedAt ?? ''}:${version}` : start;
                          void client.prefetchQuery({
                            queryKey: conversationKeys.detail(profile.id, thread.id, version),
                            queryFn: ({ signal }) => conversationApi.detail(thread.id, signal),
                            gcTime: 5_000,
                          });
                          void client.prefetchInfiniteQuery(historyOptions(profile.id, thread.id, scope));
                        }}
                        aria-current={selected ? 'page' : undefined}
                      >
                        <Avatar name={name} photo={avatarUrl(photo)} size={48} />
                        <div className="thread-details">
                          <div className="thread-title">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <strong className="truncate">{name}</strong>
                              {!archived && threadArchived && <Badge variant="secondary" className="shrink-0">Archived</Badge>}
                            </div>
                            <time dateTime={time}>{formatTime.format(new Date(time))}</time>
                          </div>
                          <p className="thread-preview">
                            <span className={match ? 'chat-search-match' : typing ? 'font-medium text-[var(--accent-text)]' : undefined}>
                              {match ?? (typing ? (thread.type === 'DIRECT' ? 'Typing…' : 'Someone is typing…') : messagePreview(thread.lastMessage))}
                            </span>
                            {thread.unreadCount > 0 && (
                              <Badge aria-label={`${thread.unreadCount} unread messages`} className="ml-auto shrink-0">
                                {thread.unreadCount}
                              </Badge>
                            )}
                          </p>
                        </div>
                      </Link>
                    </Item>
                    <ConversationActions id={thread.id} name={name} accountId={profile.id} archived={threadArchived} selected={selected} />
                  </li>
                );
              })}
            </ul>
            {isFetchNextPageError ? (
              <div className="grid gap-3 p-4">
                <ErrorAlert message={list.error.message} />
                <Button variant="outline" onClick={() => void fetchNextPage()}>Try again</Button>
              </div>
            ) : hasNextPage ? (
              <div ref={loadMoreRef} data-testid="conversation-list-sentinel" className="grid gap-3 p-4">
                {isFetchingNextPage && (
                  <div role="status">
                    <span className="sr-only">Loading more conversations</span>
                    <Skeleton className="h-14 rounded-xl" />
                  </div>
                )}
              </div>
            ) : null}
          </>
        ) : term ? (
          <EmptyState icon={<Search size={34} />} title="No matching chats">
            Try another name or message.
          </EmptyState>
        ) : archived ? (
          <EmptyState icon={<Archive size={34} />} title="No archived chats">
            Archived conversations will appear here.
          </EmptyState>
        ) : (
          <EmptyState icon={<MessageSquarePlus size={36} />} title="No conversations yet"
            action={<Button asChild className="primary empty-action"><Link href="/search">Start a chat</Link></Button>}
          >
            Find someone by name to start a conversation.
          </EmptyState>
        )}
      </ScreenScroll>
      <BottomNav />
    </>
  );
}

const VerifiedThreadContext = createContext<(id?: string) => void>(() => {});

export function useVerifiedThread(id?: string) {
  const setVerified = useContext(VerifiedThreadContext);
  useLayoutEffect(() => {
    setVerified(id);
    return () => setVerified(undefined);
  }, [id, setVerified]);
}

export function ChatLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const selectedId = path.match(/^\/chat\/([^/]+)\/?$/)?.[1]?.toLowerCase();
  const [verifiedId, setVerifiedId] = useState<string>();
  if (!selectedId && path !== '/chats') return children;
  return (
    <VerifiedThreadContext.Provider value={setVerifiedId}>
      <ConversationShell selectedId={selectedId} hideSelected={verifiedId !== selectedId}>
        {children}
      </ConversationShell>
    </VerifiedThreadContext.Provider>
  );
}

function ConversationShell({
  selectedId,
  hideSelected,
  children,
}: {
  selectedId?: string;
  hideSelected?: boolean;
  children?: ReactNode;
}) {
  return (
    <div data-chat-shell className="flex min-h-0 flex-1">
      <div className={`${selectedId ? 'hidden md:flex' : 'flex'} min-h-0 min-w-0 w-full flex-col md:w-[clamp(16rem,30vw,25rem)] md:shrink-0 md:border-r`}>
        <ProtectedPage fallback={<AppPageSkeleton screen="chats" />}>
          <ConversationList selectedId={selectedId} hideSelected={hideSelected} />
        </ProtectedPage>
      </div>
      {selectedId ? (
        <section className="flex min-w-0 flex-1 flex-col" aria-label="Conversation details">
          {children}
        </section>
      ) : (
        children
      )}
    </div>
  );
}
