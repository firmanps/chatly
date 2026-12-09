'use client';

import { useQuery } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import Link from 'next/link';
import { Suspense, use } from 'react';
import { AuthError } from '@/app/lib/auth-api';
import { avatarUrl } from '@/app/lib/avatar-url';
import {
  conversationApi,
  conversationKeys,
  conversationTitle,
  messagePreview,
} from '@/app/lib/conversation-api';
import { ProtectedPage, useActiveProfile } from '@/components/auth-gate';
import { Avatar } from '@/components/avatar';
import { BackLink } from '@/components/back-link';
import { ConversationShell } from '@/components/conversation-shell';
import { EmptyState } from '@/components/empty-state';
import { ErrorAlert } from '@/components/error-alert';
import { AppPageSkeleton } from '@/components/page-skeleton';
import { ScreenScroll } from '@/components/screen-scroll';
import { Button } from '@/components/ui/button';

function Conversation({ id }: { id: string }) {
  const { profile } = useActiveProfile();
  const detail = useQuery({
    queryKey: conversationKeys.detail(profile.id, id),
    queryFn: ({ signal }) => conversationApi.detail(id, signal),
    refetchOnMount: 'always',
    gcTime: 0,
  });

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

  const conversation = detail.data;
  const { name, photo } = conversationTitle(conversation, profile.id);
  const latest = conversation.lastMessage;

  return (
    <ConversationShell selectedId={id}>
      <header className="conversation-header">
        <BackLink />
        <Avatar name={name} photo={avatarUrl(photo)} size={40} />
        <h1 className="min-w-0 truncate font-semibold">{name}</h1>
      </header>
      <ScreenScroll className="wallpaper" aria-label="Conversation">
        {latest ? (
          <section className="grid gap-2 p-4" aria-label="Latest message">
            <p className="text-xs text-muted-foreground">Latest message</p>
            <p className="max-w-full justify-self-start whitespace-pre-wrap rounded-2xl bg-background px-4 py-2 [overflow-wrap:anywhere]">
              {messagePreview(latest)}
            </p>
          </section>
        ) : (
          <EmptyState icon={<MessageCircle size={36} />} title="No messages yet">
            Messages in this conversation will appear here.
          </EmptyState>
        )}
      </ScreenScroll>
    </ConversationShell>
  );
}

function ChatRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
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
