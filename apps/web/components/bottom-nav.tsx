'use client';

import { Button } from '@/components/ui/button';
import { MessageCircle, Search, UserRound } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const tabs = [
  { href: '/chats', label: 'Chats', icon: MessageCircle },
  { href: '/search', label: 'Search', icon: Search },
  { href: '/profile', label: 'Profile', icon: UserRound },
];

export function BottomNav() {
  const path = usePathname();
  return (
    <nav className="bottom-nav" aria-label="Main navigation">
      {tabs.map(({ href, label, icon: Icon }) => (
        <Button key={href} asChild variant="ghost" size={null}>
          <Link
            href={href}
            aria-current={path === href ? 'page' : href === '/chats' && path.startsWith('/chat/') ? 'location' : undefined}
          >
            <span>
              <Icon size={20} aria-hidden="true" />
            </span>
            {label}
          </Link>
        </Button>
      ))}
    </nav>
  );
}
