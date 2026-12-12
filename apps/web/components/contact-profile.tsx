'use client';

import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ImageIcon, Link2, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { avatarUrl } from '@/lib/avatar-url';
import { conversationApi, conversationKeys, type GroupMember, type SharedContentKind } from '@/lib/conversation-api';
import { Avatar } from './avatar';
import { useChatSocket } from './chat-socket';
import { ErrorAlert } from './error-alert';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './ui/dialog';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
export const contactInfoPanelClass = 'fixed inset-x-0 bottom-0 top-auto z-50 mx-auto flex h-[min(90dvh,48rem)] max-h-[90dvh] w-full max-w-none translate-x-0 translate-y-0 flex-col overflow-y-auto overscroll-contain rounded-t-2xl bg-popover p-0 pb-[env(safe-area-inset-bottom)] text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none sm:max-w-md lg:inset-y-0 lg:right-0 lg:left-auto lg:top-0 lg:mx-0 lg:h-dvh lg:max-h-dvh lg:w-[min(100vw,30rem)] lg:max-w-none lg:rounded-none';

export function ContactProfile({ accountId, contact, children }: {
  accountId: string;
  contact: GroupMember;
  children?: ReactNode;
}) {
  const [kind, setKind] = useState<SharedContentKind>('photos');
  return (
    <div className="space-y-4 bg-muted/30 pb-4">
      <section aria-label="Contact profile" className="grid justify-items-center gap-2 bg-popover px-4 pb-6 pt-7 text-center">
        <Avatar name={contact.name} photo={avatarUrl(contact.avatar)} size={96} />
        <h2 className="max-w-full break-words text-xl font-semibold">{contact.name}</h2>
        {contact.username && <p className="max-w-full break-all text-muted-foreground">@{contact.username}</p>}
        {children}
      </section>
      <section aria-label="Shared content" className="space-y-3 bg-popover px-4 py-4">
        <h2 className="text-base font-semibold">Shared content</h2>
        <div className="flex gap-2" role="group" aria-label="Content type">
          <Button type="button" size="sm" variant={kind === 'photos' ? 'secondary' : 'ghost'} aria-pressed={kind === 'photos'} onClick={() => setKind('photos')}>
            <ImageIcon aria-hidden="true" /> Photos
          </Button>
          <Button type="button" size="sm" variant={kind === 'links' ? 'secondary' : 'ghost'} aria-pressed={kind === 'links'} onClick={() => setKind('links')}>
            <Link2 aria-hidden="true" /> Links
          </Button>
        </div>
        <SharedContent key={kind} accountId={accountId} peerId={contact.id} kind={kind} />
      </section>
    </div>
  );
}

function SharedContent({ accountId, peerId, kind }: { accountId: string; peerId: string; kind: SharedContentKind }) {
  const client = useQueryClient();
  const { socket } = useChatSocket();
  const [selected, setSelected] = useState<string>();
  const query = useInfiniteQuery({
    queryKey: conversationKeys.shared(accountId, peerId, kind),
    queryFn: ({ pageParam, signal }) => conversationApi.shared(peerId, kind, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
  });
  const conversationId = query.data?.pages[0]?.conversationId;
  const items = [...new Map(query.data?.pages.flatMap(({ items }) => items.map((item) => [item.id, item] as const))).values()];
  const photo = items.find((item) => item.id === selected);

  useEffect(() => {
    const filters = { queryKey: conversationKeys.shared(accountId, peerId, kind) };
    const refresh = ({ conversationId: changed }: { conversationId: string }) => {
      if (!conversationId || changed === conversationId) void client.invalidateQueries(filters);
    };
    const clear = ({ conversationId: changed }: { conversationId: string }) => {
      if (!conversationId || changed === conversationId) void client.resetQueries(filters);
    };
    const reconnect = () => { void client.resetQueries(filters); };
    socket.on('message:new', refresh);
    socket.on('message:updated', clear);
    socket.on('message:deleted', clear);
    socket.on('message:hidden', clear);
    socket.on('conversation:state', clear);
    socket.on('connect', reconnect);
    return () => {
      socket.off('message:new', refresh);
      socket.off('message:updated', clear);
      socket.off('message:deleted', clear);
      socket.off('message:hidden', clear);
      socket.off('conversation:state', clear);
      socket.off('connect', reconnect);
    };
  }, [accountId, client, conversationId, kind, peerId, socket]);

  if (query.isPending) return <p role="status" className="text-muted-foreground">Loading shared {kind}…</p>;
  if (query.isError && !query.data) return (
    <div className="space-y-2">
      <ErrorAlert message={query.error.message} />
      <Button type="button" variant="outline" size="sm" disabled={query.isFetching}
        onClick={() => void query.refetch()}>Try again</Button>
    </div>
  );

  const source = (attachmentId: string) => `/api/conversations/${encodeURIComponent(conversationId ?? '')}/attachments/${encodeURIComponent(attachmentId)}`;
  if (conversationId && photo?.attachmentId) return (
    <div className="space-y-2">
      <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(undefined)}><ArrowLeft aria-hidden="true" /> Back to photos</Button>
      <SharedImage key={photo.id} src={source(photo.attachmentId)} date={photo.createdAt} expanded />
    </div>
  );

  return (
    <>
      {!items.length && !query.hasNextPage && <p className="py-3 text-sm text-muted-foreground">No shared {kind} yet.</p>}
      {(query.isFetchNextPageError || query.isRefetchError) && (
        <div className="space-y-2">
          <ErrorAlert message={query.error.message} />
          <Button type="button" variant="outline" size="sm" disabled={query.isFetching}
            onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}>Try again</Button>
        </div>
      )}
      {kind === 'photos' && conversationId ? (
        <ul className="grid grid-cols-3 gap-1.5" aria-label="Shared photos">
          {items.map(({ id, attachmentId, createdAt }) => attachmentId && (
            <li key={id}>
              <button type="button" aria-label={`View photo from ${dateFormat.format(new Date(createdAt))}`}
                className="block w-full rounded-lg focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setSelected(id)}>
                <SharedImage src={source(attachmentId)} date={createdAt} />
              </button>
            </li>
          ))}
        </ul>
      ) : kind === 'links' && items.length > 0 && (
        <ul className="divide-y" aria-label="Shared links">
          {items.flatMap(({ id, links, createdAt }) => links.map((link) => (
            <li key={`${id}-${link}`}>
              <a href={link} target="_blank" rel="noopener noreferrer" className="flex min-w-0 items-center gap-3 rounded py-3 hover:bg-muted">
                <Link2 className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{new URL(link).hostname}</span>
                  <span className="truncate text-xs text-muted-foreground">{link}</span>
                </span>
                <time className="shrink-0 text-xs text-muted-foreground" dateTime={createdAt}>{dateFormat.format(new Date(createdAt))}</time>
              </a>
            </li>
          )))}
        </ul>
      )}
      {query.hasNextPage && <Button type="button" variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
      </Button>}
    </>
  );
}

function SharedImage({ src, date, expanded = false }: { src: string; date: string; expanded?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="grid aspect-square place-items-center rounded-lg bg-muted p-2 text-center text-xs text-muted-foreground">Photo unavailable</span>;
  return (
    // Private images are authorized by the same-origin BFF on every read.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={expanded ? `Shared photo from ${dateFormat.format(new Date(date))}` : ''} loading={expanded ? 'eager' : 'lazy'}
      className={expanded ? 'max-h-[52dvh] w-full rounded-lg bg-muted object-contain' : 'aspect-square w-full rounded-lg bg-muted object-cover'}
      onError={() => setFailed(true)} />
  );
}

export function DirectContactInfo({ accountId, contact, activity }: { accountId: string; contact: GroupMember; activity: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" aria-label={`Contact info: ${contact.name}`} className="h-auto min-w-0 flex-1 justify-start gap-3 text-start">
          <Avatar name={contact.name} photo={avatarUrl(contact.avatar)} size={40} />
          <span className="grid min-w-0">
            <span role="heading" aria-level={1} className="truncate font-semibold">{contact.name}</span>
            <span role="status" className="truncate empty:hidden" data-chat-activity>{activity}</span>
          </span>
        </Button>
      </DialogTrigger>
      {open && <DialogContent className={contactInfoPanelClass} showCloseButton={false}>
        <header className="sticky top-0 z-10 flex items-center justify-between border-b bg-popover px-4 py-3">
          <DialogTitle>Contact Info</DialogTitle>
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Close">
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </header>
        <DialogDescription className="sr-only">Contact profile and shared photos and links.</DialogDescription>
        <ContactProfile accountId={accountId} contact={contact} />
      </DialogContent>}
    </Dialog>
  );
}
