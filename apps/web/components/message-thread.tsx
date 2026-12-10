'use client';

import { ArrowDown, Ellipsis, MessageCircle, SendHorizontal, X } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { AuthError } from '@/lib/auth-api';
import { asTextPayload, compareSequence, type ChatMessage } from '@/lib/chat-messages';
import { messagePreview } from '@/lib/conversation-api';
import type { useMessageThread } from '@/lib/use-message-thread';
import { EmptyState } from './empty-state';
import { ErrorAlert } from './error-alert';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { ScrollArea } from './ui/scroll-area';
import { Skeleton } from './ui/skeleton';
import { Textarea } from './ui/textarea';

const formatTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const actionClass = 'cursor-default rounded-md px-2 py-1.5 outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground';

function ReplyPreview({ message, removed }: { message?: ChatMessage; removed?: boolean }) {
  return (
    <blockquote className="min-w-0 border-s-2 border-primary ps-2 text-xs">
      <p className="truncate">{removed ? 'Message deleted' : message ? messagePreview(message) : 'Quoted message unavailable'}</p>
    </blockquote>
  );
}

export function MessageThread({
  thread,
  accountId,
  jump,
  searchOpen,
  groupMembers,
}: {
  thread: ReturnType<typeof useMessageThread>;
  accountId: string;
  jump?: { id: string };
  searchOpen: boolean;
  groupMembers?: readonly { id: string; name: string }[];
}) {
  const { history, messages, outgoing, markRead, connection, isHistorical } = thread;
  const area = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastJump = useRef<typeof jump>(undefined);
  const anchor = useRef<{ element: HTMLElement; top: number; pageCount: number } | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [draft, setDraft] = useState('');
  const [replyId, setReplyId] = useState<string>();
  const [action, setAction] = useState<{ kind: 'edit' | 'delete' | 'hide'; id: string }>();
  const [editDraft, setEditDraft] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const groupNames = groupMembers && new Map(groupMembers.map(({ id, name }) => [id, name]));
  const reply = replyId ? messagesById.get(replyId) : undefined;
  const actionTarget = action ? messagesById.get(action.id) : undefined;
  const latest = outgoing.at(-1)?.clientMessageId ?? messages.at(-1)?.id;
  const pageCount = history.data?.pages.length ?? 0;
  const tooLong = Array.from(draft.trim()).length > 4000;

  function viewport() {
    return area.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]');
  }

  useLayoutEffect(() => {
    const element = area.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]');
    if (!element) return;
    if (anchor.current) {
      const saved = anchor.current;
      if (pageCount === saved.pageCount) return;
      anchor.current = null;
      if (saved.element.isConnected) {
        element.scrollTop += saved.element.getBoundingClientRect().top - saved.top;
      }
    } else if (pinned.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [latest, pageCount, messages.length, outgoing.length, isHistorical]);

  useLayoutEffect(() => {
    if (!jump || searchOpen || lastJump.current === jump) return;
    const element = area.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]');
    const target = element?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(jump.id)}"]`);
    if (!element || !target) return;
    lastJump.current = jump;
    anchor.current = null;
    pinned.current = false;
    element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top
      - (element.clientHeight - target.offsetHeight) / 2;
  }, [jump, searchOpen, messages.length]);

  const latestSequence = messages.at(-1)?.sequence;
  useEffect(() => {
    const element = area.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]');
    if (!element || !latestSequence || searchOpen) return;
    let timer: ReturnType<typeof setTimeout>;

    function checkVisibleMessages() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!element || document.visibilityState !== 'visible') return;
        const viewportBounds = element.getBoundingClientRect();
        if (viewportBounds.height === 0) return;
        const items = element.querySelectorAll<HTMLElement>('[data-message-sequence]');
        for (let index = items.length - 1; index >= 0; index--) {
          const item = items[index];
          const bounds = item.getBoundingClientRect();
          const sequence = item.dataset.messageSequence;
          if (sequence && bounds.bottom > viewportBounds.top && bounds.top < viewportBounds.bottom) {
            void markRead(sequence);
            break;
          }
        }
      }, 150);
    }

    checkVisibleMessages();
    element.addEventListener('scroll', checkVisibleMessages, { passive: true });
    document.addEventListener('visibilitychange', checkVisibleMessages);
    window.addEventListener('online', checkVisibleMessages);
    window.addEventListener('resize', checkVisibleMessages);
    return () => {
      clearTimeout(timer);
      element.removeEventListener('scroll', checkVisibleMessages);
      document.removeEventListener('visibilitychange', checkVisibleMessages);
      window.removeEventListener('online', checkVisibleMessages);
      window.removeEventListener('resize', checkVisibleMessages);
    };
  }, [connection, latestSequence, markRead, pageCount, searchOpen]);

  function updateScrollState() {
    const element = viewport();
    if (!element) return;
    pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    setShowJump(!pinned.current);
  }

  function jumpToLatest() {
    const element = viewport();
    pinned.current = true;
    anchor.current = null;
    setShowJump(false);
    if (isHistorical) {
      thread.returnToLatest();
      return;
    }
    if (element) element.scrollTop = element.scrollHeight;
  }

  async function loadOlder() {
    const element = viewport();
    const top = element?.getBoundingClientRect().top;
    if (element && top !== undefined) {
      const first = Array.from(element.querySelectorAll<HTMLElement>('[data-message-id]'))
        .find((item) => item.getBoundingClientRect().bottom > top);
      if (first) anchor.current = { element: first, top: first.getBoundingClientRect().top, pageCount };
    }
    const result = await history.fetchNextPage();
    if (result.isFetchNextPageError) anchor.current = null;
  }

  function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const payload = asTextPayload(draft, reply?.id);
    if (!payload) return;
    jumpToLatest();
    setDraft('');
    setReplyId(undefined);
    thread.setTyping(false);
    void thread.send(payload);
  }

  function openAction(kind: 'edit' | 'delete' | 'hide', message: ChatMessage) {
    thread.setTyping(false);
    setActionError('');
    setEditDraft(kind === 'edit' ? message.content ?? '' : '');
    setAction({ kind, id: message.id });
  }

  async function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || !actionTarget || (action.kind !== 'hide' && actionTarget.deletedAt) || saving) return;
    const content = editDraft.trim();
    if (action.kind === 'edit' && (!content || Array.from(content).length > 4000)) return;
    setSaving(true);
    setActionError('');
    try {
      if (action.kind === 'hide') await thread.hideMessage(action.id);
      else await thread.mutateMessage(action.id, action.kind === 'edit' ? { content } : { delete: true });
      setAction(undefined);
    } catch (error) {
      setActionError(error instanceof AuthError ? error.message :
        'The change could not be confirmed. Check the message before trying again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {thread.syncError && thread.connection === 'online' && (
        <div role="status" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-sm text-muted-foreground">
          <span>{thread.syncError}</span>
          <Button size="sm" variant="outline" onClick={thread.retrySync}>Retry sync</Button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <ScrollArea ref={area} className="wallpaper min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!" onScrollCapture={updateScrollState}>
          <main aria-label="Message history" className="px-3 py-3">
            {history.isPending ? (
              <div role="status" className="grid gap-3 p-2">
                <span className="sr-only">Loading messages</span>
                <Skeleton className="h-11 w-2/3 rounded-2xl" />
                <Skeleton className="h-11 w-1/2 justify-self-end rounded-2xl" />
              </div>
            ) : (
              <>
                {history.isError && (
                  <div className="mb-3 grid gap-2">
                    <ErrorAlert message={history.error.message} />
                    {!history.isFetchNextPageError && (
                      <Button variant="outline" onClick={() => void history.refetch()}>Try again</Button>
                    )}
                  </div>
                )}
                {history.hasNextPage && (
                  <Button variant="outline" className="mx-auto mb-4 flex" disabled={history.isFetching} onClick={() => void loadOlder()}>
                    {history.isFetchingNextPage ? 'Loading…' : 'Load older messages'}
                  </Button>
                )}
                {!messages.length && !outgoing.length && !history.isError && (
                  <EmptyState icon={<MessageCircle size={34} />} title="No messages yet">
                    Send the first message to start the conversation.
                  </EmptyState>
                )}
              </>
            )}
            <ol aria-label="Messages" className="grid gap-2">
              {messages.map((message) => {
                const own = message.senderId === accountId;
                const seen = own && thread.peerReadSequence && compareSequence(thread.peerReadSequence, message.sequence) >= 0;
                const quoted = message.replyTo && !thread.hiddenIds.has(message.replyTo.id)
                  ? messagesById.get(message.replyTo.id) : undefined;
                return (
                  <li key={message.id} data-message-id={message.id} data-message-sequence={message.sequence} className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
                    <div data-search-target={jump?.id === message.id ? 'true' : undefined}
                      className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${own ? 'bg-accent text-accent-foreground' : 'bg-background text-foreground'} data-[search-target=true]:ring-2 data-[search-target=true]:ring-ring`}>
                      {!own && groupNames && <p className="mb-1 truncate font-semibold text-[var(--accent-text)]">
                        {groupNames.get(message.senderId) ?? 'Former member'}
                      </p>}
                      {!message.deletedAt && message.replyTo && (
                        <ReplyPreview message={quoted} removed={Boolean(message.replyTo.deletedAt || quoted?.deletedAt)} />
                      )}
                      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{messagePreview(message)}</p>
                      <div className="mt-1 flex items-center justify-end gap-2 text-xs text-muted-foreground">
                        <time dateTime={message.createdAt}>{formatTime.format(new Date(message.createdAt))}</time>
                        {!message.deletedAt && message.editedAt && <span>Edited</span>}
                        {!message.deletedAt && own && <span>{seen ? 'Read' : 'Sent'}</span>}
                        <DropdownMenu.Root modal={false}>
                          <DropdownMenu.Trigger asChild>
                            <Button aria-label="Message actions" variant="ghost" size="icon-sm">
                              <Ellipsis aria-hidden="true" />
                            </Button>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.Content align="end" sideOffset={4} className="z-40 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-md">
                              {!message.deletedAt && <DropdownMenu.Item className={actionClass} onSelect={() => {
                                setReplyId(message.id);
                                requestAnimationFrame(() => composer.current?.focus());
                              }}>Reply</DropdownMenu.Item>}
                              {!message.deletedAt && own && message.type === 'TEXT' && (
                                <DropdownMenu.Item className={actionClass} onSelect={() => openAction('edit', message)}>Edit</DropdownMenu.Item>
                              )}
                              <DropdownMenu.Item className={actionClass} onSelect={() => openAction('hide', message)}>Delete for me</DropdownMenu.Item>
                              {!message.deletedAt && own && <DropdownMenu.Item className={actionClass} onSelect={() => openAction('delete', message)}>Delete for everyone</DropdownMenu.Item>}
                            </DropdownMenu.Content>
                          </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                      </div>
                    </div>
                  </li>
                );
              })}
              {outgoing.map((item) => (
                <li key={item.clientMessageId} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl bg-accent px-3 py-2 text-sm text-accent-foreground">
                    {item.replyToId && <ReplyPreview message={messagesById.get(item.replyToId)} removed={Boolean(messagesById.get(item.replyToId)?.deletedAt)} />}
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.content}</p>
                    {item.error ? (
                      <div className="mt-2 grid gap-2">
                        <ErrorAlert message={item.error} />
                        {item.retryable && <Button variant="outline" size="sm" onClick={() => void thread.send(item)}>Retry message</Button>}
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">Sending…</span>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </main>
        </ScrollArea>
        {(showJump || isHistorical) && (
          <Button variant="outline" className="absolute right-3 bottom-3 z-10" aria-label="Jump to latest" onClick={jumpToLatest}>
            <ArrowDown aria-hidden="true" />
          </Button>
        )}
      </div>
      {reply && (
        <div className="flex items-center justify-between gap-2 border-t px-3 py-1.5">
          <ReplyPreview message={reply} removed={Boolean(reply.deletedAt)} />
          <Button aria-label="Cancel reply" variant="ghost" size="icon-sm" onClick={() => setReplyId(undefined)}><X aria-hidden="true" /></Button>
        </div>
      )}
      {tooLong && <div className="px-3"><ErrorAlert message="Use 4,000 characters or fewer." /></div>}
      <form className="composer" onSubmit={submit}>
        <Textarea
          ref={composer}
          aria-label="Message"
          placeholder="Message"
          rows={1}
          value={draft}
          onChange={(event) => {
            const value = event.target.value;
            setDraft(value);
            thread.setTyping(Boolean(value.trim()));
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <Button className="primary" type="submit" aria-label="Send message" disabled={!draft.trim() || tooLong}>
          <SendHorizontal aria-hidden="true" />
        </Button>
      </form>
      {action && (
        <Dialog open onOpenChange={(open) => { if (!open && !saving) setAction(undefined); }}>
          <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); composer.current?.focus(); }}>
            <form className="grid gap-4" onSubmit={submitAction}>
              <DialogHeader>
                <DialogTitle>{action.kind === 'edit' ? 'Edit message' : action.kind === 'hide' ? 'Delete for me?' : 'Delete for everyone?'}</DialogTitle>
                <DialogDescription>{action.kind === 'edit' ? 'Save the updated text.' : action.kind === 'hide'
                  ? 'This message will be hidden from your account on all devices.'
                  : 'Everyone in this conversation will see that the message was deleted.'}</DialogDescription>
              </DialogHeader>
              {action.kind === 'edit' && <Textarea aria-label="Edited message" value={editDraft} onChange={(event) => setEditDraft(event.target.value)} disabled={saving} />}
              {action.kind !== 'hide' && actionTarget?.deletedAt && <ErrorAlert message="This message has already been deleted." />}
              {actionError && <ErrorAlert message={actionError} />}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={saving} onClick={() => setAction(undefined)}>Cancel</Button>
                <Button type="submit" variant={action.kind === 'edit' ? 'default' : 'destructive'}
                  disabled={saving || !actionTarget || (action.kind !== 'hide' && Boolean(actionTarget.deletedAt)) ||
                    (action.kind === 'edit' && (!editDraft.trim() || Array.from(editDraft.trim()).length > 4000))}>
                  {action.kind === 'edit' ? 'Save changes' : action.kind === 'hide' ? 'Delete for me' : 'Delete for everyone'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
