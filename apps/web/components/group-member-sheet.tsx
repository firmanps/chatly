'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, MessageCircle, ShieldCheck, UserRound, UserRoundMinus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { avatarUrl } from '@/lib/avatar-url';
import { conversationApi, conversationKeys, type GroupMember } from '@/lib/conversation-api';
import { Avatar } from './avatar';
import { ContactProfile, contactInfoPanelClass } from './contact-profile';
import { ErrorAlert } from './error-alert';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';

export function GroupMemberSheet({ accountId, member, canManage, onClose, onRestoreFocus, onRoleChange, onRemove }: {
  accountId: string;
  member: GroupMember;
  canManage: boolean;
  onClose: () => void;
  onRestoreFocus: () => void;
  onRoleChange: () => void;
  onRemove: () => void;
}) {
  const [showContact, setShowContact] = useState(false);
  const focusOnClose = useRef(true);
  const backButton = useRef<HTMLButtonElement>(null);
  const contactButton = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const client = useQueryClient();
  const direct = useMutation({
    mutationFn: () => conversationApi.openDirect(member.id),
  });
  function messageContact() {
    direct.mutate(undefined, {
      onSuccess: ({ id }) => {
        void client.invalidateQueries({ queryKey: conversationKeys.list(accountId) });
        focusOnClose.current = false;
        onClose();
        router.push(`/chat/${encodeURIComponent(id)}`);
      },
    });
  }
  function showProfile(open: boolean) {
    setShowContact(open);
    direct.reset();
    requestAnimationFrame(() => (open ? backButton : contactButton).current?.focus());
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !direct.isPending) onClose(); }}>
      <DialogContent
        data-member-sheet=""
        data-info-panel
        className={`${contactInfoPanelClass} duration-200 data-open:slide-in-from-bottom-full data-open:zoom-in-100 motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none lg:data-open:slide-in-from-right`}
        showCloseButton={!direct.isPending}
        onEscapeKeyDown={(event) => { if (direct.isPending) event.preventDefault(); }}
        onInteractOutside={(event) => { if (direct.isPending) event.preventDefault(); }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (focusOnClose.current) onRestoreFocus();
        }}>
        <div className="mx-auto mt-2 h-1 w-9 rounded-full bg-border lg:hidden" aria-hidden="true" />
        <DialogDescription className="sr-only">{showContact ? 'Public contact details.' : 'Actions for this group member.'}</DialogDescription>
        {showContact ? (
          <>
            <header className="sticky top-0 z-10 flex items-center gap-2 border-b bg-popover px-3 pb-2 pt-1 pr-12">
              <Button ref={backButton} type="button" variant="ghost" size="icon" aria-label="Back to member actions"
                disabled={direct.isPending} onClick={() => showProfile(false)}>
                <ArrowLeft aria-hidden="true" />
              </Button>
              <DialogTitle>Contact Info</DialogTitle>
            </header>
            <ContactProfile accountId={accountId} contact={member}>
              <Button type="button" variant="outline" className="mt-3 min-w-36" disabled={direct.isPending} onClick={messageContact}>
                <MessageCircle aria-hidden="true" />
                {direct.isPending ? 'Opening chat…' : 'Message'}
              </Button>
              {direct.error && <ErrorAlert message={direct.error.message} />}
            </ContactProfile>
          </>
        ) : (
          <>
            <div className="sticky top-0 z-10 flex min-w-0 items-center gap-3 border-b bg-popover px-4 pb-3 pt-2 pr-12">
              <Avatar name={member.name} photo={avatarUrl(member.avatar)} size={44} />
              <div className="min-w-0">
                <DialogTitle className="truncate" aria-label={`Member actions for ${member.name}`}>{member.name}</DialogTitle>
                {member.username && <p className="truncate text-muted-foreground">@{member.username}</p>}
              </div>
            </div>
            <div className="grid gap-1 p-2">
              <Button ref={contactButton} type="button" variant="ghost" className="h-12 justify-start px-3" onClick={() => showProfile(true)}>
                <UserRound aria-hidden="true" /> Contact Info
              </Button>
              {canManage && (
                <>
                  <Button type="button" variant="ghost" className="h-12 justify-start px-3" onClick={() => {
                    focusOnClose.current = false;
                    onRoleChange();
                  }}>
                    <ShieldCheck aria-hidden="true" /> {member.role === 'ADMIN' ? 'Dismiss as admin' : 'Make admin'}
                  </Button>
                  <Button type="button" variant="ghost" className="h-12 justify-start px-3 text-destructive hover:text-destructive" onClick={() => {
                    focusOnClose.current = false;
                    onRemove();
                  }}>
                    <UserRoundMinus aria-hidden="true" /> Remove from group
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
