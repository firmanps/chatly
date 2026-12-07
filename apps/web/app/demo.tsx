'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';

export const demoPeople = [
  { id: 'maya', name: 'Maya Chen', email: 'maya@example.com', online: true },
  { id: 'alex', name: 'Alex Rivera', email: 'alex@example.com', online: false },
  { id: 'sam', name: 'Sam Wilson', email: 'sam@example.com', online: true },
];

const defaultProfile = { name: 'Demo User', email: 'demo@example.com', photo: '', verified: true };
type Profile = typeof defaultProfile;
type Message = { id: string; text: string; sentAt: string };

const DemoContext = createContext<{
  profile: Profile;
  updateProfile: (patch: Partial<Profile>) => void;
  messages: Record<string, Message[]>;
  send: (personId: string, text: string) => void;
} | null>(null);

export function DemoProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState(defaultProfile);
  const [messages, setMessages] = useState<Record<string, Message[]>>({});

  function send(personId: string, text: string) {
    const message = { id: crypto.randomUUID(), text, sentAt: new Date().toISOString() };
    setMessages(previous => ({ ...previous, [personId]: [...(previous[personId] ?? []), message] }));
  }

  return <DemoContext.Provider value={{
    profile, messages, send,
    updateProfile: patch => setProfile(previous => ({ ...previous, ...patch })),
  }}>{children}</DemoContext.Provider>;
}

export function useDemo() {
  const demo = useContext(DemoContext);
  if (!demo) throw new Error('DemoProvider is required.');
  return demo;
}
