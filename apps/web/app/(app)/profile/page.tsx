'use client';

import { AppPageSkeleton } from '@/components/page-skeleton';
import { ScreenScroll } from '@/components/screen-scroll';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { ErrorAlert } from '@/components/error-alert';
import { Button } from '@/components/ui/button';
import { Camera, LogOut, Mail, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { AuthError, logout } from '@/lib/auth-api';
import { profileApi } from '@/lib/profile-api';
import { usernameInput } from '@/lib/username';
import { avatarUrl } from '@/lib/avatar-url';
import { useAuthAction } from '@/lib/use-auth-action';
import { Avatar } from '@/components/avatar';
import { ProtectedPage, useActiveProfile } from '@/components/auth-gate';
import { BottomNav } from '@/components/bottom-nav';
import { Field } from '@/components/form-fields';
import { toast } from 'sonner';
import { AvatarCrop } from '@/components/avatar-crop';
import { ProfileSecurity } from './profile-security';

const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
const maxAvatarBytes = 2 * 1024 * 1024;
const avatarRequirements = 'Choose a JPEG, PNG, or WebP image up to 2 MiB.';

function ProfileContent() {
  const { profile, updateProfile } = useActiveProfile();
  const [draft, setDraft] = useState<string | null>(null);
  const [usernameDraft, setUsernameDraft] = useState<string | null>(null);
  const [preview, setPreview] = useState<string>();
  const [selectedPhoto, setSelectedPhoto] = useState<File>();
  const [progress, setProgress] = useState(0);
  const action = useAuthAction();
  const photoAction = useAuthAction();
  const pending = action.pending || photoAction.pending;
  const file = useRef<HTMLInputElement>(null);
  const photoButton = useRef<HTMLButtonElement>(null);
  const name = draft ?? profile.name;
  const username = usernameDraft ?? profile.username;
  const nextUsername = username.toLowerCase();
  const changed = name.trim() !== profile.name || nextUsername !== profile.username;
  const verified = Boolean(profile.emailVerifiedAt);
  const VerificationIcon = verified ? ShieldCheck : ShieldAlert;

  function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextName = name.trim();
    if (!nextName || !changed) return;
    void action.run(async () => {
      const update = await profileApi.update({
        ...(nextName !== profile.name && { name: nextName }),
        ...(nextUsername !== profile.username && { username: nextUsername }),
      });
      updateProfile(update);
      setDraft(null);
      setUsernameDraft(null);
      toast.success('Profile updated.');
    });
  }

  function selectPhoto(image?: File) {
    if (!image || pending) return;
    if (!imageTypes.includes(image.type) || image.size > maxAvatarBytes) {
      photoAction.setError(avatarRequirements);
      return;
    }
    photoAction.setError('');
    setSelectedPhoto(image);
  }

  function upload(image: File) {
    setSelectedPhoto(undefined);
    void photoAction.run(
      async () => {
        const url = URL.createObjectURL(image);
        setPreview(url);
        setProgress(0);
        try {
          updateProfile(await profileApi.uploadAvatar(image, setProgress));
          toast.success('Profile photo updated.');
        } finally {
          setPreview(undefined);
          URL.revokeObjectURL(url);
        }
      },
      (error) => {
        if (
          error instanceof AuthError &&
          (error.status === 413 || error.status === 415)
        ) {
          photoAction.setError(avatarRequirements);
        }
      },
    );
  }

  return (
    <>
      <ScreenScroll className="profile-content">
        <div className="profile-photo">
          <Button
            variant="ghost"
            type="button"
            ref={photoButton}
            className="relative size-auto rounded-full [&_svg:not([class*='size-'])]:size-4"
            aria-label="Change profile picture"
            disabled={pending}
            onClick={() => file.current?.click()}
          >
            <Avatar
              name={profile.name}
              photo={preview ?? avatarUrl(profile.avatar)}
              size={120}
            />
            <span className="absolute right-1 bottom-1 z-10 grid size-10 place-items-center rounded-full border-4 border-white bg-primary text-primary-foreground">
              <Camera size={16} aria-hidden="true" />
            </span>
          </Button>
          <Input
            ref={file}
            hidden
            type="file"
            accept={imageTypes.join(',')}
            onChange={(event) => {
              const image = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              selectPhoto(image);
            }}
          />
          {preview && (
            <>
              <p className="profile-photo-progress">
                {progress === 100
                  ? 'Processing photo…'
                  : `Uploading photo… ${progress}%`}
              </p>
              <Progress
                value={progress}
                aria-label="Avatar upload"
                className="w-30"
              />
            </>
          )}
          {photoAction.error && <ErrorAlert message={photoAction.error} />}
        </div>
        <div className="profile-fields">
          <form onSubmit={saveProfile} aria-busy={action.pending}>
            <Field
              label="Name"
              maxLength={50}
              value={name}
              disabled={pending}
              onChange={(event) => setDraft(event.target.value)}
              required
            />
            <Field label="Username" value={username} disabled={pending}
              onChange={(event) => setUsernameDraft(event.target.value)} {...usernameInput} required />
            <div className="profile-email">
              <span>Email</span>
              <div>
                <Mail size={16} aria-hidden="true" />
                {profile.email}
              </div>
            </div>
            <Button
              type="submit"
              className="primary"
              disabled={pending || !name.trim() || !changed}
            >
              Save changes
            </Button>
          </form>
          {action.error && <ErrorAlert message={action.error} />}
          <section className="account">
            <h2>Account</h2>
            <Card className="account-card account-row flex-row shadow-none">
              <span className="account-icon" data-verified={verified}>
                <VerificationIcon size={16} aria-hidden="true" />
              </span>
              <div>
                <strong>
                  {verified ? 'Email verified' : 'Email not verified'}
                </strong>
                <small>{profile.email}</small>
              </div>
            </Card>
            <ProfileSecurity profile={profile} disabled={pending} />
          </section>
          <Button
            variant="ghost"
            type="button"
            className="logout w-full"
            disabled={pending}
            onClick={() =>
              void action.run(logout)
            }
          >
            <LogOut size={16} aria-hidden="true" /> Log out
          </Button>
        </div>
      </ScreenScroll>
      {selectedPhoto && (
        <AvatarCrop
          file={selectedPhoto}
          onCancel={() => setSelectedPhoto(undefined)}
          onConfirm={upload}
          onRestoreFocus={() => photoButton.current?.focus()}
        />
      )}
      <BottomNav />
    </>
  );
}

export default function ProfilePage() {
  return (
    <>
      <header className="profile-header">
        <h1>Profile</h1>
      </header>
      <ProtectedPage fallback={<AppPageSkeleton screen="profile" showHeader={false} />}>
        <ProfileContent />
      </ProtectedPage>
    </>
  );
}
