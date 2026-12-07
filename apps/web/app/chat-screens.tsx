'use client';

import {
  ArrowLeft, Camera, CheckCheck, ChevronDown, Lock, LogOut, Mail, MessageCircle,
  MessageSquarePlus, Search, SendHorizontal, ShieldAlert, ShieldCheck, UserRound, UserRoundSearch, X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Field } from './auth-screen';
import { demoPeople, useDemo } from './demo';

const tabs = [
  { href: '/chats', label: 'Chats', icon: MessageCircle },
  { href: '/search', label: 'Search', icon: Search },
  { href: '/profile', label: 'Profile', icon: UserRound },
];

function BottomNav() {
  const path = usePathname();
  return <nav className="bottom-nav" aria-label="Main navigation">
    {tabs.map(({ href, label, icon: Icon }) => <Link key={href} href={href} aria-current={path === href ? 'page' : undefined}>
      <span><Icon size={20} /></span>{label}
    </Link>)}
  </nav>;
}

function Avatar({ name, size = 48, online, photo }: { name: string; size?: number; online?: boolean; photo?: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  return <div className="avatar" style={{ width: size, height: size, fontSize: size * 0.36 }} aria-hidden="true">
    {photo ? <div className="avatar-photo" style={{ backgroundImage: `url("${photo}")` }} /> : initials}
    {online && <span className="online" />}
  </div>;
}

function EmptyState({ icon, title, children, action }: { icon: ReactNode; title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="empty-state">
    <span className="empty-icon">{icon}</span><h2>{title}</h2><p>{children}</p>{action}
  </div>;
}

function BackLink() {
  return <Link className="icon-button" href="/chats" aria-label="Back"><ArrowLeft size={20} /></Link>;
}

function timeLabel(date: string) {
  return new Date(date).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function Chats() {
  const { profile, messages } = useDemo();
  const threads = demoPeople.flatMap(person => {
    const last = messages[person.id]?.at(-1);
    return last ? [{ person, last }] : [];
  }).sort((a, b) => b.last.sentAt.localeCompare(a.last.sentAt));

  return <>
    <header className="chat-list-header">
      <h1><span className="brand-mark" aria-hidden="true" />Chatly</h1>
      <div className="header-actions">
        <Link className="icon-button" href="/search" aria-label="Search users"><Search size={20} /></Link>
        <Link href="/profile" aria-label="Your profile"><Avatar name={profile.name} photo={profile.photo} size={34} /></Link>
      </div>
    </header>
    <main className="scroll-area chat-list">
      {threads.length ? <ul>{threads.map(({ person, last }) => <li key={person.id}>
        <Link className="person-row" href={`/chat/${person.id}`}>
          <Avatar name={person.name} online={person.online} size={52} />
          <div className="thread-details">
            <div className="thread-title"><strong>{person.name}</strong><time dateTime={last.sentAt}>{timeLabel(last.sentAt)}</time></div>
            <p className="thread-preview"><CheckCheck size={16} /><span>{last.text}</span></p>
          </div>
        </Link>
      </li>)}</ul> : <EmptyState icon={<MessageSquarePlus size={36} />} title="No conversations yet"
        action={<Link className="primary empty-action" href="/search">Start a chat</Link>}>
        Find someone by name or email and say hello.
      </EmptyState>}
    </main>
    <Link className="new-chat" href="/search" aria-label="New conversation"><MessageSquarePlus size={24} /></Link>
    <BottomNav />
  </>;
}

export function SearchPeople() {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = demoPeople.filter(person => `${person.name} ${person.email}`.toLowerCase().includes(term));

  return <>
    <header className="search-header">
      <BackLink />
      <div className="search-box">
        <Search size={16} />
        <input autoFocus type="text" aria-label="Search by name or email" placeholder="Search by name or email"
          value={query} onChange={event => setQuery(event.target.value)} />
        {query && <button type="button" aria-label="Clear" onClick={() => setQuery('')}><X size={16} /></button>}
      </div>
    </header>
    <main className="scroll-area">
      {!term ? <EmptyState icon={<UserRoundSearch size={36} />} title="Find people">Search by name or email to start a private conversation.</EmptyState>
        : matches.length ? <ul>{matches.map(person => <li key={person.id}>
          <Link className="person-row" href={`/chat/${person.id}`}>
            <Avatar name={person.name} online={person.online} />
            <div className="person-details"><strong>{person.name}</strong><p>{person.email}</p></div>
          </Link>
        </li>)}</ul>
        : <EmptyState icon={<Search size={36} />} title="No results">No one matches “{query}”. Try another name or email.</EmptyState>}
    </main>
    <BottomNav />
  </>;
}

export function Conversation({ id }: { id: string }) {
  const { messages, send } = useDemo();
  const [draft, setDraft] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const person = demoPeople.find(candidate => candidate.id === id);
  const thread = messages[id] ?? [];

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [thread.length]);

  function sendDraft() {
    if (!draft.trim()) return;
    send(id, draft.trim());
    setDraft('');
  }

  if (!person) return <main className="missing-chat"><p>Conversation not found.</p><Link href="/chats">Back to chats</Link></main>;

  return <>
    <header className="conversation-header">
      <BackLink /><Avatar name={person.name} size={40} />
      <div><strong>{person.name}</strong><p>{person.online ? 'online' : 'offline'}</p></div>
    </header>
    <main className="scroll-area wallpaper" aria-label="Conversation">
      {thread.length ? <div className="day-label"><span>Today</span></div>
        : <p className="conversation-hint">Say hi to {person.name.split(' ')[0]} 👋 Messages appear here.</p>}
      {thread.map(message => <div className="message-row" key={message.id}>
        <div className="bubble">{message.text}<time dateTime={message.sentAt}>{timeLabel(message.sentAt)} <CheckCheck size={14} /></time></div>
      </div>)}
      <div ref={end} />
    </main>
    <form className="composer" onSubmit={event => { event.preventDefault(); sendDraft(); }}>
      <textarea aria-label="Message" rows={1} placeholder="Message" value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            sendDraft();
          }
        }} />
      <button className="primary" aria-label="Send" disabled={!draft.trim()}><SendHorizontal size={20} /></button>
    </form>
  </>;
}

export function Profile() {
  const { profile, updateProfile } = useDemo();
  const [name, setName] = useState(profile.name);
  const [photo, setPhoto] = useState(profile.photo);
  const [status, setStatus] = useState('');
  const file = useRef<HTMLInputElement>(null);

  function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (data.get('password') !== data.get('confirm')) {
      setStatus("Passwords don't match.");
      return;
    }
    form.reset();
    setStatus('Password change simulated.');
  }

  return <>
    <header className="profile-header"><h1>Profile</h1></header>
    <main className="scroll-area profile-content">
      <div className="profile-photo">
        <button className="photo-button" aria-label="Change profile picture" onClick={() => file.current?.click()}>
          <Avatar name={name.trim() || profile.name} photo={photo} size={120} /><span><Camera size={16} /></span>
        </button>
        <input ref={file} hidden type="file" accept="image/*" onChange={event => {
          const image = event.target.files?.[0];
          if (!image || !image.type.startsWith('image/')) return;
          const reader = new FileReader();
          reader.onload = () => setPhoto(String(reader.result));
          reader.readAsDataURL(image);
        }} />
        <p>Tap to change photo</p>
      </div>
      <div className="profile-fields">
        <form onSubmit={event => {
          event.preventDefault();
          updateProfile({ name: name.trim(), photo });
          setStatus('Profile saved');
        }}>
          <Field label="Display name" maxLength={40} value={name} onChange={event => setName(event.target.value)} required />
          <div className="profile-email"><span>Email</span><div><Mail size={16} />{profile.email}</div></div>
          <button className="primary" disabled={!name.trim() || (name.trim() === profile.name && photo === profile.photo)}>Save changes</button>
        </form>
        <section className="account">
          <h2>Account</h2>
          <div className="account-card account-row">
            <span className="account-icon" data-verified={profile.verified}>{profile.verified ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}</span>
            <div><strong>{profile.verified ? 'Email verified' : 'Email not verified'}</strong><small>{profile.email}</small></div>
            {!profile.verified && <Link className="primary verify-action" href={`/verify?${new URLSearchParams({ email: profile.email })}`}>Verify email</Link>}
          </div>
          <details className="account-card">
            <summary className="account-row">
              <span className="account-icon"><Lock size={16} /></span><div><strong>Reset password</strong><small>Change the password you log in with</small></div><ChevronDown size={16} />
            </summary>
            <form className="stack password-form" onSubmit={changePassword}>
              <Field label="Current password" type="password" autoComplete="current-password" placeholder="Your current password" required />
              <Field label="New password" name="password" type="password" autoComplete="new-password" placeholder="At least 8 characters" minLength={8} required />
              <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password" placeholder="Repeat new password" required />
              <button className="primary">Update password</button>
            </form>
          </details>
        </section>
        {status && <p className="profile-status" role="status">{status}</p>}
        <Link className="logout" href="/login"><LogOut size={16} /> Log out</Link>
      </div>
    </main>
    <BottomNav />
  </>;
}
