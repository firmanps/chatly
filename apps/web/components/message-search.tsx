'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '@/lib/chat-messages';
import { conversationApi, conversationKeys } from '@/lib/conversation-api';
import { ErrorAlert } from './error-alert';
import { Button } from './ui/button';

const resultTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function MessageSnippet({ content, term }: { content: string; term: string }) {
  const match = new RegExp(term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'iu').exec(content);
  const index = match?.index ?? 0;
  const start = Math.max(0, index - 36);
  const end = Math.min(content.length, index + (match?.[0].length ?? 0) + 100);

  return (
    <span className="line-clamp-2 break-words">
      {start > 0 && '…'}{content.slice(start, index)}
      {match && <mark className="rounded-sm bg-accent text-accent-foreground">{match[0]}</mark>}
      {content.slice(index + (match?.[0].length ?? 0), end)}{end < content.length && '…'}
    </span>
  );
}

export function MessageSearch({ accountId, conversationId, membershipStart, hiddenIds, onClose, onSelect }: {
  accountId: string;
  conversationId: string;
  membershipStart: string;
  hiddenIds: ReadonlySet<string>;
  onClose: () => void;
  onSelect: (message: ChatMessage, signal: AbortSignal) => Promise<boolean>;
}) {
  const [query, setQuery] = useState('');
  const [settled, setSettled] = useState('');
  const [selecting, setSelecting] = useState<string>();
  const [selectionError, setSelectionError] = useState('');
  const selection = useRef<AbortController>(null);
  const input = useRef<HTMLInputElement>(null);
  const term = query.trim();
  const ready = term.length >= 3 && term === settled;

  useEffect(() => {
    if (term.length < 3) return;
    const timer = setTimeout(() => setSettled(term), 300);
    return () => clearTimeout(timer);
  }, [term]);

  useEffect(() => () => selection.current?.abort(), []);

  const search = useInfiniteQuery({
    queryKey: [...conversationKeys.messageSearch(accountId, conversationId), membershipStart, term],
    queryFn: ({ pageParam, signal }) => conversationApi.searchMessages(conversationId, term, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: ready,
    gcTime: 0,
  });
  const results = [...new Map(
    search.data?.pages.flatMap(({ items }) => items.map((message) => [message.id, message] as const)),
  ).values()].filter(({ id, deletedAt }) => !hiddenIds.has(id) && !deletedAt);

  function changeQuery(value: string) {
    selection.current?.abort();
    setQuery(value);
    setSelecting(undefined);
    setSelectionError('');
  }

  async function select(message: ChatMessage) {
    selection.current?.abort();
    const controller = new AbortController();
    selection.current = controller;
    setSelecting(message.id);
    setSelectionError('');
    try {
      const opened = await onSelect(message, controller.signal);
      if (!controller.signal.aborted && !opened) {
        setSelectionError('This message is no longer available.');
        void search.refetch();
      }
    } catch {
      if (!controller.signal.aborted) setSelectionError('Could not open this message. Try again.');
    } finally {
      if (!controller.signal.aborted) setSelecting(undefined);
    }
  }

  return (
    <section id="thread-message-search" aria-label="Search in conversation"
      className="absolute inset-0 z-20 flex flex-col bg-background"
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) onClose(); }}>
      <div className="shrink-0 border-b px-3 py-2">
        <div className="search-box">
          <Search size={18} aria-hidden="true" />
          <input ref={input} autoFocus type="text" aria-label="Search messages"
            placeholder="Search messages" value={query} maxLength={100}
            onChange={(event) => changeQuery(event.target.value)} />
          {query && (
            <Button type="button" variant="ghost" size="icon" className="rounded-full" aria-label="Clear message search"
              onClick={() => { changeQuery(''); input.current?.focus(); }}>
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {selectionError && <div className="px-4 py-2"><ErrorAlert message={selectionError} /></div>}
        {term.length < 3 ? (
          <p className="p-4 text-sm text-muted-foreground">Enter at least three characters.</p>
        ) : !ready || search.isPending ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">Searching messages…</p>
        ) : search.isError && !search.data ? (
          <div className="grid gap-2 p-4">
            <ErrorAlert message={search.error.message} />
            <Button variant="outline" onClick={() => void search.refetch()}>Try again</Button>
          </div>
        ) : (
          <>
            {results.length ? (
              <ul aria-label="Matching messages" className="divide-y">
                {results.map((message) => (
                  <li key={message.id}>
                    <button type="button" disabled={Boolean(selecting)} onClick={() => void select(message)}
                      className="grid w-full gap-1 py-3! pe-4! ps-[29px]! text-start text-sm hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                      <time className="text-xs text-muted-foreground" dateTime={message.createdAt}>{resultTime.format(new Date(message.createdAt))}</time>
                      <MessageSnippet content={message.content ?? ''} term={term} />
                      {selecting === message.id && <span role="status" className="text-xs text-muted-foreground">Opening message…</span>}
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p role="status" className="p-4 text-sm text-muted-foreground">No matching messages.</p>}
            {(search.hasNextPage || search.isFetchNextPageError) && (
              <div className="grid gap-2 p-4">
                {search.isFetchNextPageError && <ErrorAlert message={search.error.message} />}
                <Button variant="outline" disabled={search.isFetching || Boolean(selecting)}
                  onClick={() => void search.fetchNextPage()}>
                  {search.isFetchingNextPage ? 'Loading…' : 'Load more results'}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
