'use client';

import { AppPageSkeleton } from '@/components/page-skeleton';
import { Item } from '@/components/ui/item';
import { ScreenScroll } from '@/components/screen-scroll';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Search, UserRoundSearch, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { conversationApi, conversationKeys } from '@/lib/conversation-api';
import { avatarUrl } from '@/lib/avatar-url';
import { Avatar } from '@/components/avatar';
import { ProtectedPage, useActiveProfile } from '@/components/auth-gate';
import { BackLink } from '@/components/back-link';
import { BottomNav } from '@/components/bottom-nav';
import { EmptyState } from '@/components/empty-state';
import { ErrorAlert } from '@/components/error-alert';

function SearchContent() {
  const { profile } = useActiveProfile();
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [settledTerm, setSettledTerm] = useState('');
  const term = query.trim().replace(/^@/, '').toLowerCase();
  const ready = term.length >= 2 && term === settledTerm;

  useEffect(() => {
    const timeout = setTimeout(() => setSettledTerm(term), 300);
    return () => clearTimeout(timeout);
  }, [term]);

  const results = useInfiniteQuery({
    queryKey: conversationKeys.search(profile.id, term),
    enabled: ready,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => conversationApi.search(term, pageParam, signal),
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
  });
  const direct = useMutation({ mutationFn: conversationApi.openDirect });
  const matches = [...new Map(
    results.data?.pages.flatMap(({ items }) => items.map((person) => [person.id, person] as const)),
  ).values()];

  return (
    <>
      <header className="search-header">
        <BackLink />
        <div className="search-box">
          <Search size={18} aria-hidden="true" />
          <input
            ref={searchInput}
            autoFocus
            type="text"
            aria-label="Search by username"
            placeholder="Search by username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={41}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <Button
              variant="ghost"
              size="icon"
              className="rounded-full"
              type="button"
              aria-label="Clear"
              onClick={() => {
                setQuery('');
                searchInput.current?.focus();
              }}
            >
              <X size={16} />
            </Button>
          )}
        </div>
      </header>
      <ScreenScroll>
        {direct.error && <div className="p-4"><ErrorAlert message={direct.error.message} /></div>}
        {term.length < 2 ? (
          <EmptyState icon={<UserRoundSearch size={36} />} title="Find people">
            Enter at least two characters of a username to start a private conversation.
          </EmptyState>
        ) : !ready || results.isPending ? (
          <div role="status" className="grid gap-3 p-4">
            <span className="sr-only">Searching people</span>
            <Skeleton className="h-12 rounded-xl" />
            <Skeleton className="h-12 rounded-xl" />
          </div>
        ) : results.isError && !results.data ? (
          <div className="grid gap-3 p-4">
            <ErrorAlert message={results.error.message} />
            <Button variant="outline" onClick={() => void results.refetch()}>Try again</Button>
          </div>
        ) : matches.length ? (
          <>
            <ul>
              {matches.map((person) => (
                <li key={person.id}>
                  <Item asChild className="person-row flex-nowrap">
                    <Button
                      variant="ghost"
                      size={null}
                      className="w-full justify-start text-left"
                      disabled={direct.isPending}
                      onClick={() => direct.mutate(person.id, {
                        onSuccess: ({ id }) => {
                          void queryClient.invalidateQueries({ queryKey: conversationKeys.list(profile.id) });
                          router.push(`/chat/${encodeURIComponent(id)}`);
                        },
                      })}
                    >
                      <Avatar name={person.name} photo={avatarUrl(person.avatar)} />
                      <div className="grid min-w-0 gap-0.5">
                        <strong className="truncate">{person.name}</strong>
                        <span className="truncate text-sm text-muted-foreground">@{person.username}</span>
                      </div>
                    </Button>
                  </Item>
                </li>
              ))}
            </ul>
            <div className="grid gap-3 p-4">
              {results.isFetchNextPageError && <ErrorAlert message={results.error.message} />}
              {results.hasNextPage && (
                <Button variant="outline" disabled={results.isFetching} onClick={() => void results.fetchNextPage()}>
                  {results.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </Button>
              )}
            </div>
          </>
        ) : (
          <EmptyState icon={<Search size={36} />} title="No results">
            No username starts with “{term}”.
          </EmptyState>
        )}
      </ScreenScroll>
      <BottomNav />
    </>
  );
}

export default function SearchPage() {
  return (
    <ProtectedPage fallback={<AppPageSkeleton screen="search" />}>
      <SearchContent />
    </ProtectedPage>
  );
}
