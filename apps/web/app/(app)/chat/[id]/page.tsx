'use client';

import { AppPageSkeleton } from '@/components/page-skeleton';
import { ScreenScroll } from '@/components/screen-scroll';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { CheckCheck, SendHorizontal } from 'lucide-react';
import Link from 'next/link';
import { Suspense, use, useEffect, useRef, useState } from 'react';
import { demoPeople, timeLabel } from '@/app/lib/demo-data';
import { useDemo } from '@/components/demo-provider';
import { Avatar } from '@/components/avatar';
import { ProtectedPage } from '@/components/auth-gate';
import { BackLink } from '@/components/back-link';

function Conversation({ id }: { id: string }) {
  const { messages, send } = useDemo();
  const [draft, setDraft] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const person = demoPeople.find((candidate) => candidate.id === id);
  const thread = messages[id] ?? [];

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [thread.length]);

  function sendDraft() {
    if (!draft.trim()) return;
    send(id, draft.trim());
    setDraft('');
  }

  if (!person)
    return (
      <main className="missing-chat">
        <p>Conversation not found.</p>
        <Link href="/chats">Back to chats</Link>
      </main>
    );

  return (
    <>
      <header className="conversation-header">
        <BackLink />
        <Avatar name={person.name} size={40} />
        <div>
          <strong>{person.name}</strong>
          <p>{person.online ? 'online' : 'offline'}</p>
        </div>
      </header>
      <ScreenScroll className="wallpaper" aria-label="Conversation">
        {thread.length ? (
          <div className="day-label">
            <Badge variant="secondary">Today</Badge>
          </div>
        ) : (
          <p className="conversation-hint">
            Say hi to {person.name.split(' ')[0]} 👋 Messages appear here.
          </p>
        )}
        {thread.map((message) => (
          <div className="message-row" key={message.id}>
            <div className="bubble">
              {message.text}
              <time dateTime={message.sentAt}>
                {timeLabel(message.sentAt)} <CheckCheck size={14} />
              </time>
            </div>
          </div>
        ))}
        <div ref={end} />
      </ScreenScroll>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          sendDraft();
        }}
      >
        <Textarea
          aria-label="Message"
          rows={1}
          placeholder="Message"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              sendDraft();
            }
          }}
        />
        <Button
          type="submit"
          className="primary"
          aria-label="Send"
          disabled={!draft.trim()}
        >
          <SendHorizontal size={20} />
        </Button>
      </form>
    </>
  );
}

function ChatRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <Conversation key={id} id={id} />;
}

export default function ConversationPage(props: {
  params: Promise<{ id: string }>;
}) {
  return (
    <ProtectedPage fallback={<AppPageSkeleton screen="conversation" />}>
      <Suspense fallback={<AppPageSkeleton screen="conversation" />}>
        <ChatRoute {...props} />
      </Suspense>
    </ProtectedPage>
  );
}
