'use client';

import { Search, UserRoundSearch, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { demoPeople } from '@/app/lib/demo-data';
import { Avatar } from '@/components/avatar';
import { ProtectedPage } from '@/components/auth-gate';
import { BackLink } from '@/components/back-link';
import { BottomNav } from '@/components/bottom-nav';
import { EmptyState } from '@/components/empty-state';

function SearchContent() {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = demoPeople.filter((person) =>
    `${person.name} ${person.email}`.toLowerCase().includes(term),
  );

  return (
    <>
      <header className="search-header">
        <BackLink />
        <div className="search-box">
          <Search size={16} />
          <input
            autoFocus
            type="text"
            aria-label="Search by name or email"
            placeholder="Search by name or email"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear"
              onClick={() => setQuery('')}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </header>
      <main className="scroll-area">
        {!term ? (
          <EmptyState icon={<UserRoundSearch size={36} />} title="Find people">
            Search by name or email to start a private conversation.
          </EmptyState>
        ) : matches.length ? (
          <ul>
            {matches.map((person) => (
              <li key={person.id}>
                <Link className="person-row" href={`/chat/${person.id}`}>
                  <Avatar name={person.name} online={person.online} />
                  <div className="person-details">
                    <strong>{person.name}</strong>
                    <p>{person.email}</p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Search size={36} />} title="No results">
            No one matches “{query}”. Try another name or email.
          </EmptyState>
        )}
      </main>
      <BottomNav />
    </>
  );
}

export default function SearchPage() {
  return (
    <ProtectedPage>
      <SearchContent />
    </ProtectedPage>
  );
}
