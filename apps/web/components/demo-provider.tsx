'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import type { AuthProfile } from '@/app/lib/auth-api';

type Profile = {
  name: string;
  email: string;
  photo: string;
  verified: boolean;
};
type Message = { id: string; text: string; sentAt: string };

const DemoContext = createContext<{
  profile: Profile | null;
  updateProfile: (patch: Partial<Profile>) => void;
  messages: Record<string, Message[]>;
  send: (personId: string, text: string) => void;
} | null>(null);

export function DemoProvider({
  children,
  account,
}: {
  children: ReactNode;
  account: AuthProfile | null;
}) {
  const [profileEdits, setProfileEdits] = useState<Partial<Profile>>({});
  const profile = account
    ? {
        name: account.name,
        email: account.email,
        photo: account.avatar ?? '',
        verified: account.emailVerifiedAt !== null,
        ...profileEdits,
      }
    : null;
  const [messages, setMessages] = useState<Record<string, Message[]>>({});

  function send(personId: string, text: string) {
    const message = {
      id: crypto.randomUUID(),
      text,
      sentAt: new Date().toISOString(),
    };
    setMessages((previous) => ({
      ...previous,
      [personId]: [...(previous[personId] ?? []), message],
    }));
  }

  return (
    <DemoContext.Provider
      value={{
        profile,
        messages,
        send,
        updateProfile: (patch) =>
          setProfileEdits((previous) => ({ ...previous, ...patch })),
      }}
    >
      {children}
    </DemoContext.Provider>
  );
}

export function useDemo() {
  const demo = useContext(DemoContext);
  if (!demo?.profile)
    throw new Error('DemoProvider requires an authenticated account.');
  return { ...demo, profile: demo.profile };
}
