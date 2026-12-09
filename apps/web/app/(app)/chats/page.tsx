'use client';

import { AppPageSkeleton } from '@/components/page-skeleton';
import { ProtectedPage } from '@/components/auth-gate';
import { ConversationShell } from '@/components/conversation-shell';

export default function ChatsPage() {
  return (
    <ProtectedPage fallback={<AppPageSkeleton screen="chats" />}>
      <ConversationShell />
    </ProtectedPage>
  );
}
