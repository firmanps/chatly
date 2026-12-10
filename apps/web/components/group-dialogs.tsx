'use client';

import { useMutation, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { Camera, LogOut, Pencil, UserPlus, UsersRound, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { avatarUrl } from '@/lib/avatar-url';
import { conversationKeys, groupApi, type Conversation, type GroupChange, type Page, type SearchUser } from '@/lib/conversation-api';
import { useUserSearch } from '@/lib/use-user-search';
import { useActiveProfile } from './auth-gate';
import { Avatar } from './avatar';
import { AvatarCrop } from './avatar-crop';
import { useChatSocket } from './chat-socket';
import { ErrorAlert } from './error-alert';
import { GroupMemberSheet } from './group-member-sheet';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Progress } from './ui/progress';

const maxMembers = 100;
const dialogClass = 'max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md';

function validGroupName(name: string) {
  const length = [...name.trim()].length;
  return length >= 1 && length <= 100;
}

function updateCachedConversation(
  client: QueryClient,
  accountId: string,
  conversationId: string,
  updates: Partial<Pick<Conversation, 'name' | 'avatar'>>,
) {
  client.setQueriesData<Conversation>(
    { queryKey: conversationKeys.detail(accountId, conversationId) },
    (current) => current ? { ...current, ...updates } : current,
  );
  client.setQueriesData<InfiniteData<Page<Conversation>>>(
    { queryKey: conversationKeys.list(accountId) },
    (current) => current && Array.isArray(current.pages)
      ? {
          ...current,
          pages: current.pages.map((page) => ({
            ...page,
            items: page.items.map((conversation) =>
              conversation.id === conversationId ? { ...conversation, ...updates } : conversation),
          })),
        }
      : current,
  );
}

function MemberPicker({ accountId, excluded, disabled, onPick }: {
  accountId: string;
  excluded: ReadonlySet<string>;
  disabled: boolean;
  onPick: (person: SearchUser) => void;
}) {
  const inputId = useId();
  const [query, setQuery] = useState('');
  const { term, ready, results, matches } = useUserSearch(accountId, query);
  const available = matches.filter(({ id }) => id !== accountId && !excluded.has(id));
  return (
    <div className="grid gap-2">
      <Label htmlFor={inputId}>Find members by username</Label>
      <Input id={inputId} value={query} onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }}
        placeholder="Search by username" autoCapitalize="none" autoComplete="off" spellCheck={false}
        maxLength={41} disabled={disabled} />
      {term.length === 1 && <p className="text-muted-foreground">Enter at least two characters.</p>}
      {term.length >= 2 && (!ready || results.isPending) && <p role="status">Searching…</p>}
      {ready && results.isError && <ErrorAlert message={results.error.message} />}
      {ready && results.isError && !results.data && (
        <Button type="button" variant="outline" disabled={disabled} onClick={() => void results.refetch()}>Try again</Button>
      )}
      {ready && results.isSuccess && !available.length && <p className="text-muted-foreground">No matching users available to add.</p>}
      {ready && available.length > 0 && (
        <ul className="grid max-h-52 gap-1 overflow-auto">
          {available.map((person) => (
            <li key={person.id}>
              <Button type="button" variant="ghost" className="h-auto w-full justify-start py-2" disabled={disabled}
                onClick={() => onPick(person)}>
                <Avatar name={person.name} photo={avatarUrl(person.avatar)} size={32} />
                <span className="grid min-w-0 text-start">
                  <strong className="truncate">{person.name}</strong>
                  <span className="truncate text-muted-foreground">@{person.username}</span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {ready && results.hasNextPage && (
        <Button type="button" variant="outline" disabled={disabled || results.isFetching}
          onClick={() => void results.fetchNextPage()}>{results.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button>
      )}
    </div>
  );
}

export function NewGroup({ accountId }: { accountId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label="New group" title="New group">
          <UsersRound aria-hidden="true" />
        </Button>
      </DialogTrigger>
      {open && <CreateGroupForm accountId={accountId} close={() => setOpen(false)} />}
    </Dialog>
  );
}

function CreateGroupForm({ accountId, close }: { accountId: string; close: () => void }) {
  const [name, setName] = useState('');
  const [members, setMembers] = useState<SearchUser[]>([]);
  const router = useRouter();
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: () => groupApi.create(name.trim(), members.map(({ id }) => id)),
    onSuccess: ({ id }) => {
      void client.invalidateQueries({ queryKey: conversationKeys.list(accountId) });
      close();
      router.push(`/chat/${encodeURIComponent(id)}`);
    },
  });
  const excluded = new Set(members.map(({ id }) => id));
  const full = members.length >= maxMembers - 1;
  return (
    <DialogContent className={dialogClass}
      onEscapeKeyDown={(event) => { if (create.isPending) event.preventDefault(); }}
      onInteractOutside={(event) => { if (create.isPending) event.preventDefault(); }}
      showCloseButton={!create.isPending}>
      <DialogHeader>
        <DialogTitle>New group</DialogTitle>
        <DialogDescription>Choose a group name and add up to 99 other people.</DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={(event) => {
        event.preventDefault();
        if (validGroupName(name) && !create.isPending) create.mutate();
      }}>
        <div className="grid gap-2">
          <Label htmlFor="new-group-name">Group name</Label>
          <Input id="new-group-name" required value={name} aria-invalid={Boolean(name) && !validGroupName(name)}
            disabled={create.isPending} onChange={(event) => setName(event.target.value)} />
          {name && !validGroupName(name) && <ErrorAlert message="Use 1 to 100 characters for the group name." />}
        </div>
        {members.length > 0 && <ul aria-label="Selected members" className="flex flex-wrap gap-1.5">
          {members.map((person) => <li key={person.id}>
            <Button type="button" variant="secondary" size="sm" disabled={create.isPending}
              aria-label={`Remove @${person.username} from selection`}
              onClick={() => setMembers((previous) => previous.filter(({ id }) => id !== person.id))}>
              @{person.username} <X aria-hidden="true" />
            </Button>
          </li>)}
        </ul>}
        <MemberPicker accountId={accountId} excluded={excluded} disabled={create.isPending || full}
          onPick={(person) => setMembers((previous) => previous.length < maxMembers - 1 &&
            !previous.some(({ id }) => id === person.id) ? [...previous, person] : previous)} />
        {full && <p role="status">The group has reached 100 members including you.</p>}
        {create.error && <ErrorAlert message={create.error.message} />}
        <Button type="submit" disabled={!validGroupName(name) || create.isPending}>
          {create.isPending ? 'Creating…' : 'Create group'}
        </Button>
      </form>
    </DialogContent>
  );
}

type Confirmation =
  | { kind: 'role'; userId: string; role: 'ADMIN' | 'MEMBER' }
  | { kind: 'remove'; userId: string }
  | { kind: 'leave' };
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
const maxAvatarBytes = 2 * 1024 * 1024;
const avatarRequirements = 'Choose a JPEG, PNG, or WebP image up to 2 MiB.';
const groupPanelClass = 'fixed inset-x-0 bottom-0 left-0 top-auto z-50 flex h-[min(90dvh,48rem)] w-full max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden rounded-t-2xl bg-popover p-0 text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none sm:max-w-none lg:inset-y-0 lg:right-0 lg:left-auto lg:top-0 lg:h-dvh lg:max-h-dvh lg:w-[min(100vw,30rem)] lg:rounded-none';

export function GroupInfo({ conversation }: { conversation: Conversation }) {
  const [open, setOpen] = useState(false);
  const memberCount = conversation.participants.length + 1;
  const name = conversation.name || 'Group chat';
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" className="min-w-0 flex-1 justify-start gap-3 text-left"
          aria-label={`Group info: ${name}`}>
          <Avatar name={name} photo={avatarUrl(conversation.avatar)} size={40} />
          <span className="grid min-w-0">
            <span className="truncate font-semibold">{name}</span>
            <span className="truncate text-xs text-muted-foreground">{memberCount} {memberCount === 1 ? 'member' : 'members'}</span>
          </span>
        </Button>
      </DialogTrigger>
      {open && <GroupInfoContent conversation={conversation} close={() => setOpen(false)} />}
    </Dialog>
  );
}

function GroupInfoContent({ conversation, close }: { conversation: Conversation; close: () => void }) {
  const { profile } = useActiveProfile();
  const { revokeGroup } = useChatSocket();
  const router = useRouter();
  const client = useQueryClient();
  const [nameDraft, setNameDraft] = useState(conversation.name ?? '');
  const [editingName, setEditingName] = useState(false);
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation>();
  const [selectedMemberId, setSelectedMemberId] = useState<string>();
  const [avatarFile, setAvatarFile] = useState<File>();
  const [selectedPhoto, setSelectedPhoto] = useState<File>();
  const [avatarPreview, setAvatarPreview] = useState<string>();
  const [avatarError, setAvatarError] = useState('');
  const [uploadProgress, setUploadProgress] = useState(0);
  const avatarInput = useRef<HTMLInputElement>(null);
  const avatarButton = useRef<HTMLButtonElement>(null);
  const avatarPreviewUrl = useRef<string | undefined>(undefined);
  const memberTrigger = useRef<HTMLButtonElement>(null);
  const groupTitle = useRef<HTMLHeadingElement>(null);
  const { id, participants, myRole } = conversation;
  const groupName = conversation.name ?? '';
  const canManage = myRole === 'ADMIN';
  const selectedMember = participants.find(({ id }) => id === selectedMemberId);
  const confirmationTarget = confirm && 'userId' in confirm
    ? participants.find(({ id }) => id === confirm.userId) : undefined;
  const confirmationName = confirmationTarget?.username ? `@${confirmationTarget.username}` : confirmationTarget?.name ?? 'this member';
  const canConfirm = confirm?.kind === 'leave' || (canManage && Boolean(confirmationTarget));
  const memberCount = participants.length + 1;
  const excluded = new Set([profile.id, ...participants.map((member) => member.id)]);
  const leavingAsLastAdmin = confirm?.kind === 'leave' && myRole === 'ADMIN' && participants.length > 0 &&
    participants.every(({ role }) => role !== 'ADMIN');
  const detail = { queryKey: conversationKeys.detail(profile.id, id) };
  useEffect(() => () => {
    if (avatarPreviewUrl.current) URL.revokeObjectURL(avatarPreviewUrl.current);
  }, []);
  function clearAvatarSelection() {
    if (avatarPreviewUrl.current) URL.revokeObjectURL(avatarPreviewUrl.current);
    avatarPreviewUrl.current = undefined;
    setAvatarFile(undefined);
    setAvatarPreview(undefined);
    setUploadProgress(0);
  }
  function startAvatarUpload(file: File) {
    setSelectedPhoto(undefined);
    clearAvatarSelection();
    setAvatarFile(file);
    const previewUrl = URL.createObjectURL(file);
    avatarPreviewUrl.current = previewUrl;
    setAvatarPreview(previewUrl);
    setUploadProgress(0);
    setAvatarError('');
    changeAvatar.mutate(file);
  }

  const changeGroup = useMutation({
    mutationFn: (change: GroupChange) => groupApi.change(id, change),
    onSuccess: async (_result, change) => {
      if (change.kind === 'remove') memberTrigger.current = null;
      setConfirm(undefined);
      if (change.kind === 'leave') {
        revokeGroup(id);
        close();
        router.replace('/chats');
        return;
      }
      if (change.kind === 'add') setAdding(false);
      if (change.kind === 'rename') {
        setNameDraft(change.name);
        setEditingName(false);
        updateCachedConversation(client, profile.id, id, { name: change.name });
      }
      await Promise.all([
        client.invalidateQueries(detail),
        client.invalidateQueries({ queryKey: conversationKeys.list(profile.id) }),
      ]);
    },
    onError: () => { void client.invalidateQueries(detail); },
  });
  const changeAvatar = useMutation({
    mutationFn: (file: File) => groupApi.uploadAvatar(id, file, setUploadProgress),
    onSuccess: async ({ avatar }) => {
      updateCachedConversation(client, profile.id, id, { avatar });
      clearAvatarSelection();
      setAvatarError('');
      await Promise.all([
        client.invalidateQueries(detail),
        client.invalidateQueries({ queryKey: conversationKeys.list(profile.id) }),
      ]);
    },
  });
  const busy = changeGroup.isPending || changeAvatar.isPending;

  function restoreMemberFocus() {
    const trigger = memberTrigger.current;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
    else groupTitle.current?.focus();
  }

  function confirmMemberAction(action: Confirmation) {
    setSelectedMemberId(undefined);
    changeGroup.reset();
    setConfirm(action);
  }

  return (
    <>
    <DialogContent className={groupPanelClass} showCloseButton={false}
      onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
      onInteractOutside={(event) => { if (busy) event.preventDefault(); }}>
      <header className="flex items-center gap-3 border-b px-4 py-3">
        <DialogClose asChild>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" disabled={busy}>
            <X aria-hidden="true" />
          </Button>
        </DialogClose>
        <DialogTitle ref={groupTitle} tabIndex={-1}>Group Info</DialogTitle>
        <DialogDescription className="sr-only">Group avatar, name, members, and management actions.</DialogDescription>
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-5">
        <section className="grid justify-items-center gap-2 text-center" aria-label="Group information">
          <div className="relative">
            <Avatar name={groupName || 'Group'} photo={avatarPreview ?? avatarUrl(conversation.avatar)} size={88} />
            {canManage && (
              <>
                <Button type="button" size="icon-sm" className="absolute -bottom-1 -right-1 rounded-full"
                  aria-label="Change group avatar" title="Change avatar" disabled={busy}
                  ref={avatarButton}
                  onClick={() => avatarInput.current?.click()}>
                  <Camera aria-hidden="true" />
                </Button>
                <Input ref={avatarInput} hidden type="file" accept={imageTypes.join(',')}
                  aria-label="Choose group avatar" disabled={busy}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (!file) return;
                    if (!imageTypes.includes(file.type) || file.size > maxAvatarBytes) {
                      clearAvatarSelection();
                      setSelectedPhoto(undefined);
                      changeAvatar.reset();
                      setAvatarError(avatarRequirements);
                      return;
                    }
                    setAvatarError('');
                    changeAvatar.reset();
                    clearAvatarSelection();
                    setSelectedPhoto(file);
                  }} />
              </>
            )}
          </div>
          {canManage && (
            <Button type="button" variant="ghost" size="sm" className="text-muted-foreground"
              disabled={busy} onClick={() => avatarInput.current?.click()}>
              <Camera aria-hidden="true" /> Change avatar
            </Button>
          )}
          {avatarFile && (
            <div className="grid w-full max-w-xs gap-2">
              {changeAvatar.isPending ? (
                <>
                  <p role="status" className="text-muted-foreground">Uploading group avatar… {uploadProgress}%</p>
                  <Progress value={uploadProgress} aria-label="Group avatar upload" />
                </>
              ) : (
                <div className="flex justify-center gap-2">
                  <Button type="button" size="sm" disabled={busy || !avatarPreview}
                  onClick={() => changeAvatar.mutate(avatarFile)}>
                    {changeAvatar.error ? 'Retry upload' : 'Save avatar'}
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy}
                    onClick={() => { clearAvatarSelection(); setAvatarError(''); changeAvatar.reset(); }}>
                    Cancel
                  </Button>
                </div>
              )}
            </div>
          )}
          {(avatarError || changeAvatar.error) && (
            <ErrorAlert message={avatarError || changeAvatar.error?.message || 'Could not upload the group avatar.'} />
          )}
          {canManage ? (
            editingName ? (
              <form className="grid w-full max-w-sm gap-2" aria-busy={changeGroup.isPending}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!busy && validGroupName(nameDraft) && nameDraft.trim() !== groupName)
                    changeGroup.mutate({ kind: 'rename', name: nameDraft.trim() });
                }}>
                <Label htmlFor="rename-group" className="sr-only">Group name</Label>
                <div className="flex gap-2">
                  <Input id="rename-group" value={nameDraft} maxLength={100} disabled={busy}
                    onChange={(event) => setNameDraft(event.target.value)} aria-invalid={!validGroupName(nameDraft)} />
                  <Button type="submit" size="icon" variant="outline" aria-label="Save group name"
                    disabled={busy || !validGroupName(nameDraft) || nameDraft.trim() === groupName}>
                    <Pencil aria-hidden="true" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" aria-label="Cancel group name edit"
                    disabled={busy} onClick={() => { setNameDraft(groupName); setEditingName(false); }}>
                    <X aria-hidden="true" />
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex max-w-full items-center gap-1">
                <h2 className="break-all text-lg font-semibold">{groupName || 'Group chat'}</h2>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Edit group name"
                  disabled={busy} onClick={() => { setNameDraft(groupName); setEditingName(true); }}>
                  <Pencil aria-hidden="true" />
                </Button>
              </div>
            )
          ) : <h2 className="break-all text-lg font-semibold">{groupName || 'Group chat'}</h2>}
          <p className="text-muted-foreground">{memberCount} {memberCount === 1 ? 'member' : 'members'}</p>
        </section>

        {changeGroup.error && !confirm && <ErrorAlert message={changeGroup.error.message} />}

        {canManage && (
          <div className="border-t pt-4">
            <Button type="button" variant="ghost" className="w-full justify-start text-ring"
              disabled={busy || memberCount >= maxMembers}
              onClick={() => { changeGroup.reset(); setAdding(true); }}>
              <UserPlus aria-hidden="true" /> Add members
            </Button>
            {memberCount >= maxMembers && <p className="px-3 pt-1 text-xs text-muted-foreground">This group has reached its 100-member limit.</p>}
          </div>
        )}

        <ul aria-label="Group members" className="grid">
          {[{ id: profile.id, name: profile.name, username: profile.username, avatar: profile.avatar, role: myRole }, ...participants].map((member) => {
            const self = member.id === profile.id;
            const row = (
              <>
                <Avatar name={member.name} photo={avatarUrl(member.avatar)} size={40} />
                <span className="grid min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium">{member.name}</span>
                    {self && <Badge variant="secondary">You</Badge>}
                  </span>
                  {member.username && <span id={`group-member-${member.id}`} className="truncate text-muted-foreground">@{member.username}</span>}
                </span>
                <span className="shrink-0 text-muted-foreground">{member.role === 'ADMIN' ? 'Admin' : 'Member'}</span>
              </>
            );
            return (
              <li key={member.id} className="min-w-0 border-b last:border-b-0">
                {self ? <div className="flex min-h-16 items-center gap-3 px-3 py-2">{row}</div> : (
                  <Button type="button" variant="ghost" disabled={busy} aria-haspopup="dialog"
                    aria-label={`Actions for ${member.name}`}
                    aria-describedby={member.username ? `group-member-${member.id}` : undefined}
                    className="h-auto min-h-16 w-full justify-start gap-3 px-3 py-2 text-start font-normal"
                    onClick={(event) => {
                      memberTrigger.current = event.currentTarget;
                      setSelectedMemberId(member.id);
                    }}>
                    {row}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {myRole && (
        <footer className="border-t p-4">
          <Button type="button" variant="ghost" className="w-full justify-start text-destructive hover:text-destructive"
            disabled={busy} onClick={() => { changeGroup.reset(); setConfirm({ kind: 'leave' }); }}>
            <LogOut aria-hidden="true" /> Exit group
          </Button>
        </footer>
      )}

      <Dialog open={adding} onOpenChange={(open) => { if (!busy) setAdding(open); }}>
        <DialogContent className={dialogClass} showCloseButton={!busy}
          onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
          onInteractOutside={(event) => { if (busy) event.preventDefault(); }}>
          <DialogHeader>
            <DialogTitle>Add members</DialogTitle>
            <DialogDescription>Search verified users by username to add them to this group.</DialogDescription>
          </DialogHeader>
          <MemberPicker accountId={profile.id} excluded={excluded} disabled={busy}
            onPick={({ id: userId }) => changeGroup.mutate({ kind: 'add', userId })} />
          {changeGroup.error && <ErrorAlert message={changeGroup.error.message} />}
        </DialogContent>
      </Dialog>

      {selectedMember && (
        <GroupMemberSheet key={selectedMember.id} accountId={profile.id} member={selectedMember} canManage={canManage}
          onClose={() => setSelectedMemberId(undefined)} onRestoreFocus={restoreMemberFocus}
          onRoleChange={() => confirmMemberAction({ kind: 'role', userId: selectedMember.id,
            role: selectedMember.role === 'ADMIN' ? 'MEMBER' : 'ADMIN' })}
          onRemove={() => confirmMemberAction({ kind: 'remove', userId: selectedMember.id })} />
      )}

      <Dialog open={Boolean(confirm)} onOpenChange={(open) => {
        if (!open && !busy) { setConfirm(undefined); changeGroup.reset(); }
      }}>
        <DialogContent className="sm:max-w-md" showCloseButton={!busy}
          onCloseAutoFocus={(event) => {
            if (confirm?.kind !== 'leave') {
              event.preventDefault();
              restoreMemberFocus();
            }
          }}
          onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
          onInteractOutside={(event) => { if (busy) event.preventDefault(); }}>
          <DialogHeader>
            <DialogTitle>
              {confirm?.kind === 'role'
                ? confirm.role === 'ADMIN' ? `Make ${confirmationName} an admin?` : `Dismiss ${confirmationName} as admin?`
                : confirm?.kind === 'remove'
                  ? `Remove ${confirmationName} from the group?`
                  : `Exit ${groupName || 'this group'}?`}
            </DialogTitle>
            <DialogDescription>
              {confirm?.kind === 'role'
                ? 'This change affects the member’s group permissions.'
                : confirm?.kind === 'remove'
                  ? 'They will lose access to this group and its messages.'
                  : 'You will lose access to this group and its messages.'}
            </DialogDescription>
          </DialogHeader>
          {leavingAsLastAdmin && (
            <p className="text-muted-foreground">Another member will become an admin when you exit.</p>
          )}
          {changeGroup.error && <ErrorAlert message={changeGroup.error.message} />}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy}
              onClick={() => { setConfirm(undefined); changeGroup.reset(); }}>Cancel</Button>
            <Button type="button" variant={confirm?.kind === 'role' ? 'default' : 'destructive'} disabled={busy || !canConfirm}
              onClick={() => { if (confirm && canConfirm) changeGroup.mutate(confirm); }}>
              {busy ? 'Please wait…' : confirm?.kind === 'role'
                ? confirm.role === 'ADMIN' ? 'Make admin' : 'Dismiss as admin'
                : confirm?.kind === 'remove' ? 'Remove from group' : 'Exit group'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </DialogContent>
    {selectedPhoto && (
      <AvatarCrop
        file={selectedPhoto}
        title="Crop group photo"
        confirmLabel="Crop and upload"
        onCancel={() => setSelectedPhoto(undefined)}
        onConfirm={startAvatarUpload}
        onRestoreFocus={() => avatarButton.current?.focus()}
      />
    )}
    </>
  );
}
