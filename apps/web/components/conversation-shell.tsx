'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { MessageSquarePlus, Search } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { avatarUrl } from '@/app/lib/avatar-url';
import {
  conversationApi,
  conversationKeys,
  conversationTitle,
  messagePreview,
} from '@/app/lib/conversation-api';
import { useActiveProfile } from './auth-gate';
import { Avatar } from './avatar';
import { BottomNav } from './bottom-nav';
import { EmptyState } from './empty-state';
import { ErrorAlert } from './error-alert';
import { ScreenScroll } from './screen-scroll';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Item } from './ui/item';
import { Skeleton } from './ui/skeleton';

const formatTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function ConversationList({ selectedId, hideSelected }: { selectedId?: string; hideSelected?: boolean }) {
  const { profile } = useActiveProfile();
  const list = useInfiniteQuery({
    queryKey: conversationKeys.list(profile.id),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => conversationApi.list(pageParam, signal),
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
  });
  const threads = [...new Map(
    list.data?.pages.flatMap(({ items }) => items.map((item) => [item.id, item] as const)),
  ).values()].filter((thread) => !hideSelected || thread.id !== selectedId);

  return (
    <>
      <header className="chat-list-header">
        <h1><span className="brand-mark" aria-hidden="true" /> Chatly</h1>
        <div className="header-actions">
          <Button asChild variant="ghost" size="icon" className="icon-button">
            <Link href="/search" aria-label="Search users"><Search size={20} /></Link>
          </Button>
          <Link href="/profile" aria-label="Your profile">
            <Avatar name={profile.name} photo={avatarUrl(profile.avatar)} size={34} />
          </Link>
        </div>
      </header>
      <ScreenScroll as={selectedId ? 'section' : 'main'} className="chat-list" aria-label="Conversations">
        {list.isPending ? (
          <div role="status" className="grid gap-3 p-4">
            <span className="sr-only">Loading conversations</span>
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
                return (
                  <li key={thread.id}>
                    <Item asChild className="person-row flex-nowrap aria-[current=page]:bg-accent">
                      <Link
                        href={`/chat/${encodeURIComponent(thread.id)}`}
                        aria-current={selected ? 'page' : undefined}
                      >
                        <Avatar name={name} photo={avatarUrl(photo)} size={48} />
                        <div className="thread-details">
                          <div className="thread-title">
                            <strong className="truncate">{name}</strong>
                            <time dateTime={time}>{formatTime.format(new Date(time))}</time>
                          </div>
                          <p className="thread-preview">
                            <span>{messagePreview(thread.lastMessage)}</span>
                            {thread.unreadCount > 0 && (
                              <Badge aria-label={`${thread.unreadCount} unread messages`} className="ml-auto shrink-0">
                                {thread.unreadCount}
                              </Badge>
                            )}
                          </p>
                        </div>
                      </Link>
                    </Item>
                  </li>
                );
              })}
            </ul>
            <div className="grid gap-3 p-4">
              {list.isFetchNextPageError && <ErrorAlert message={list.error.message} />}
              {list.hasNextPage && (
                <Button variant="outline" disabled={list.isFetching} onClick={() => void list.fetchNextPage()}>
                  {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </Button>
              )}
            </div>
          </>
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

export function ConversationShell({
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
      <div className={`${selectedId ? 'hidden lg:flex' : 'flex'} min-h-0 w-full flex-col lg:w-88 lg:shrink-0 lg:border-r`}>
        <ConversationList selectedId={selectedId} hideSelected={hideSelected} />
      </div>
      {children ? (
        <section className="flex min-w-0 flex-1 flex-col" aria-label="Conversation details">
          {children}
        </section>
      ) : (
        <div className="hidden min-w-0 flex-1 bg-muted/30 lg:flex">
          <EmptyState icon={<MessageSquarePlus size={36} />} title="Select a conversation">
            Choose a chat from the list to open it.
          </EmptyState>
        </div>
      )}
    </div>
  );
}
