'use client';

import { AppPageSkeleton } from '@/components/page-skeleton';
import { Item } from '@/components/ui/item';
import { Button } from '@/components/ui/button';
import { ScreenScroll } from '@/components/screen-scroll';
import { CheckCheck, MessageSquarePlus, Search } from 'lucide-react';
import Link from 'next/link';
import { demoPeople, timeLabel } from '@/app/lib/demo-data';
import { useDemo } from '@/components/demo-provider';
import { Avatar } from '@/components/avatar';
import { ProtectedPage } from '@/components/auth-gate';
import { BottomNav } from '@/components/bottom-nav';
import { EmptyState } from '@/components/empty-state';

function ChatsContent() {
  const { profile, messages } = useDemo();
  const threads = demoPeople
    .flatMap((person) => {
      const last = messages[person.id]?.at(-1);
      return last ? [{ person, last }] : [];
    })
    .sort((a, b) => b.last.sentAt.localeCompare(a.last.sentAt));

  return (
    <>
      <header className="chat-list-header">
        <h1>
          <span className="brand-mark" aria-hidden="true" />
          Chatly
        </h1>
        <div className="header-actions">
          <Link
            className="icon-button"
            href="/search"
            aria-label="Search users"
          >
            <Search size={20} />
          </Link>
          <Link href="/profile" aria-label="Your profile">
            <Avatar name={profile.name} photo={profile.photo} size={34} />
          </Link>
        </div>
      </header>
      <ScreenScroll className="chat-list">
        {threads.length ? (
          <ul>
            {threads.map(({ person, last }) => (
              <li key={person.id}>
                <Item asChild className="person-row flex-nowrap">
                  <Link href={`/chat/${person.id}`}>
                    <Avatar
                      name={person.name}
                      online={person.online}
                      size={52}
                    />
                    <div className="thread-details">
                      <div className="thread-title">
                        <strong>{person.name}</strong>
                        <time dateTime={last.sentAt}>
                          {timeLabel(last.sentAt)}
                        </time>
                      </div>
                      <p className="thread-preview">
                        <CheckCheck size={16} />
                        <span>{last.text}</span>
                      </p>
                    </div>
                  </Link>
                </Item>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={<MessageSquarePlus size={36} />}
            title="No conversations yet"
            action={
              <Button asChild className="primary empty-action">
                <Link href="/search">Start a chat</Link>
              </Button>
            }
          >
            Find someone by name or email and say hello.
          </EmptyState>
        )}
      </ScreenScroll>
      <Button asChild className="new-chat">
        <Link href="/search" aria-label="New conversation">
          <MessageSquarePlus size={24} />
        </Link>
      </Button>
      <BottomNav />
    </>
  );
}

export default function ChatsPage() {
  return (
    <ProtectedPage fallback={<AppPageSkeleton screen="chats" />}>
      <ChatsContent />
    </ProtectedPage>
  );
}
