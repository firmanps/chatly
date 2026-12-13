'use client';

import { MessageSquarePlus } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';

export default function ChatsPage() {
  return (
    <div className="hidden min-w-0 flex-1 bg-muted/30 md:flex">
      <EmptyState icon={<MessageSquarePlus size={36} />} title="Select a conversation">
        Choose a chat from the list to open it.
      </EmptyState>
    </div>
  );
}
