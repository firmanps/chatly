'use client';

import {
  Camera,
  Lock,
  LogOut,
  Mail,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { AuthError, logout } from '@/app/lib/auth-api';
import { useDemo } from '@/components/demo-provider';
import { Avatar } from '@/components/avatar';
import { ProtectedPage } from '@/components/auth-gate';
import { BottomNav } from '@/components/bottom-nav';
import { Field } from '@/components/form-fields';

function ProfileContent() {
  const router = useRouter();
  const { profile, updateProfile } = useDemo();
  const [name, setName] = useState(profile.name);
  const [photo, setPhoto] = useState(profile.photo);
  const [status, setStatus] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  async function signOut() {
    setLoggingOut(true);
    setStatus('');
    try {
      await logout();
      router.replace('/login');
    } catch (error) {
      setStatus(
        error instanceof AuthError
          ? error.message
          : 'Could not log out. Try again.',
      );
      setLoggingOut(false);
    }
  }

  return (
    <>
      <header className="profile-header">
        <h1>Profile</h1>
      </header>
      <main className="scroll-area profile-content">
        <div className="profile-photo">
          <button
            className="photo-button"
            aria-label="Change profile picture"
            onClick={() => file.current?.click()}
          >
            <Avatar
              name={name.trim() || profile.name}
              photo={photo}
              size={120}
            />
            <span>
              <Camera size={16} />
            </span>
          </button>
          <input
            ref={file}
            hidden
            type="file"
            accept="image/*"
            onChange={(event) => {
              const image = event.target.files?.[0];
              if (!image || !image.type.startsWith('image/')) return;
              const reader = new FileReader();
              reader.onload = () => setPhoto(String(reader.result));
              reader.readAsDataURL(image);
            }}
          />
          <p>Tap to change photo</p>
        </div>
        <div className="profile-fields">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              updateProfile({ name: name.trim(), photo });
              setStatus('Profile preview updated.');
            }}
          >
            <Field
              label="Display name"
              maxLength={40}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
            <div className="profile-email">
              <span>Email</span>
              <div>
                <Mail size={16} />
                {profile.email}
              </div>
            </div>
            <button
              className="primary"
              disabled={
                !name.trim() ||
                (name.trim() === profile.name && photo === profile.photo)
              }
            >
              Save changes
            </button>
          </form>
          <section className="account">
            <h2>Account</h2>
            <div className="account-card account-row">
              <span className="account-icon" data-verified={profile.verified}>
                {profile.verified ? (
                  <ShieldCheck size={16} />
                ) : (
                  <ShieldAlert size={16} />
                )}
              </span>
              <div>
                <strong>
                  {profile.verified ? 'Email verified' : 'Email not verified'}
                </strong>
                <small>{profile.email}</small>
              </div>
              {!profile.verified && (
                <Link
                  className="primary verify-action"
                  href={`/verify?${new URLSearchParams({ email: profile.email })}`}
                >
                  Verify email
                </Link>
              )}
            </div>
            <Link className="account-card account-row" href="/forgot-password">
              <span className="account-icon">
                <Lock size={16} />
              </span>
              <div>
                <strong>Reset password</strong>
                <small>Request a verification code by email</small>
              </div>
            </Link>
          </section>
          {status && (
            <p className="profile-status" role="status">
              {status}
            </p>
          )}
          <button
            type="button"
            className="logout w-full"
            onClick={signOut}
            disabled={loggingOut}
          >
            <LogOut size={16} /> {loggingOut ? 'Logging out…' : 'Log out'}
          </button>
        </div>
      </main>
      <BottomNav />
    </>
  );
}

export default function ProfilePage() {
  return (
    <ProtectedPage>
      <ProfileContent />
    </ProtectedPage>
  );
}
