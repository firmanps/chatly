'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ChevronDown, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { DropdownMenu } from 'radix-ui';
import { useState } from 'react';
import { conversationApi, conversationKeys, type ConversationAction } from '@/lib/conversation-api';
import { ErrorAlert } from './error-alert';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';

const menuItem = 'flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground';

export function ConversationActions({ id, name, accountId, archived, selected }: {
  id: string;
  name: string;
  accountId: string;
  archived: boolean;
  selected: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const client = useQueryClient();
  const router = useRouter();
  const update = useMutation({
    mutationFn: (action: ConversationAction) => conversationApi.updateState(id, action, accountId),
    onSuccess: async (_result, action) => {
      setConfirm(false);
      if (selected && action === 'delete') router.replace('/chats');
      await Promise.all([
        client.invalidateQueries({ queryKey: conversationKeys.list(accountId) }),
        client.invalidateQueries({ queryKey: conversationKeys.detail(accountId, id) }),
      ]);
    },
  });

  return (
    <>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <Button className="absolute end-3 top-1/2 -translate-y-1/2" aria-label={`Chat actions for ${name}`}
            variant="ghost" size="icon" disabled={update.isPending}>
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={4} className="z-40 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-md">
            <DropdownMenu.Item className={menuItem} onSelect={() => update.mutate(archived ? 'unarchive' : 'archive')}>
              {archived ? <ArchiveRestore size={16} aria-hidden="true" /> : <Archive size={16} aria-hidden="true" />}
              {archived ? 'Unarchive chat' : 'Archive chat'}
            </DropdownMenu.Item>
            <DropdownMenu.Item className={menuItem} onSelect={() => { update.reset(); setConfirm(true); }}>
              <Trash2 size={16} aria-hidden="true" /> Delete chat
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {!confirm && update.error && <div className="px-4 py-2"><ErrorAlert message={update.error.message} /></div>}
      {confirm && (
        <Dialog open onOpenChange={(open) => { if (!open && !update.isPending) setConfirm(false); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete chat with {name}?</DialogTitle>
              <DialogDescription>
                This removes the chat and its current messages from your account on all devices. Other participants keep their history.
              </DialogDescription>
            </DialogHeader>
            {update.error && <ErrorAlert message={update.error.message} />}
            <DialogFooter>
              <Button type="button" variant="outline" autoFocus disabled={update.isPending} onClick={() => setConfirm(false)}>Cancel</Button>
              <Button type="button" variant="destructive" disabled={update.isPending} onClick={() => update.mutate('delete')}>Delete chat</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
