'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { conversationApi, conversationKeys } from './conversation-api';

export function useUserSearch(accountId: string, query: string) {
  const term = query.trim().replace(/^@/, '').toLowerCase();
  const [settledTerm, setSettledTerm] = useState('');
  const ready = term.length >= 2 && term === settledTerm;

  useEffect(() => {
    const timeout = setTimeout(() => setSettledTerm(term), 300);
    return () => clearTimeout(timeout);
  }, [term]);

  const results = useInfiniteQuery({
    queryKey: conversationKeys.search(accountId, term),
    enabled: ready,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => conversationApi.search(term, pageParam, signal),
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
  });
  const matches = [...new Map(
    results.data?.pages.flatMap(({ items }) => items.map((person) => [person.id, person] as const)),
  ).values()];
  return { term, ready, results, matches };
}
