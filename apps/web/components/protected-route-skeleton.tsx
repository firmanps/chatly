'use client';

import { usePathname } from 'next/navigation';
import { AppPageSkeleton } from '@/components/page-skeleton';

export function ProtectedRouteSkeleton() {
  const path = usePathname();
  if (path === '/profile') return <AppPageSkeleton screen="profile" />;
  if (path === '/search') return <AppPageSkeleton screen="search" />;
  if (path?.startsWith('/chat/')) return <AppPageSkeleton screen="conversation" />;
  return <AppPageSkeleton screen="chats" />;
}
