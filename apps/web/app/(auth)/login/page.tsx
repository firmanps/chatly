'use client';

import { ErrorAlert } from '@/components/error-alert';
import { Separator } from '@/components/ui/separator';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, type FormEvent } from 'react';
import { toast } from 'sonner';
import { authApi } from '@/app/lib/auth-api';
import { saveAuthFlow, useAuthFlow } from '@/app/lib/auth-flow';
import { useAuthAction } from '@/app/lib/use-auth-action';
import { AuthFrame } from '@/components/auth-frame';
import { EmailField, Field } from '@/components/form-fields';

const googleMessages = new Map([
  [
    'expired',
    'Google sign-in was invalid or expired. Start again with “Continue with Google”.',
  ],
  [
    'cancelled',
    'Google sign-in was cancelled. You can try again or log in with your password.',
  ],
  [
    'account-exists',
    'This email already has an account. Log in with your password, then link Google from Profile.',
  ],
  [
    'email-unverified',
    'Use a verified Google account. To link it, the Google email must match your Chatly email.',
  ],
  [
    'rate-limited',
    'Too many Google sign-in attempts. Wait a moment and try again.',
  ],
  [
    'unavailable',
    'Google sign-in is temporarily unavailable. Try again or log in with your password.',
  ],
]);

function LoginAlert({ message }: { message: string }) {
  return (
    <ErrorAlert
      message={message}
      hint={
        message === 'Invalid email or password'
          ? 'Check your details and try again.'
          : undefined
      }
    />
  );
}

function GoogleLoginAlert() {
  const reason = useSearchParams().get('googleError');
  const message = reason && googleMessages.get(reason);
  return message ? <LoginAlert message={message} /> : null;
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}

export default function LoginPage() {
  const router = useRouter();
  const flow = useAuthFlow();
  const { error, pending, run } = useAuthAction();
  const noticeReason = flow?.type === 'notice' ? flow.reason : null;

  useEffect(() => {
    if (!noticeReason) return;
    toast.success(
      noticeReason === 'verified'
        ? 'Email verified. You can log in now.'
        : 'Password updated. Log in with your new password.',
      { id: noticeReason },
    );
    saveAuthFlow(null);
  }, [noticeReason]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      await authApi.login(
        String(data.get('email')).trim(),
        String(data.get('password')),
      );
      saveAuthFlow(null);
      router.replace('/chats');
    });
  }

  return (
    <AuthFrame
      title="Welcome back"
      subtitle="Log in to continue your conversations."
      hideBack
    >
      <form method="post" className="stack" onSubmit={submit} aria-busy={pending}>
        <EmailField />
        <Field
          label="Password"
          name="password"
          type="password"
          maxLength={128}
          autoComplete="current-password"
          placeholder="••••••••"
          required
        />
        <div className="forgot-link">
          <Link href="/forgot-password">Forgot password?</Link>
        </div>
        {error ? (
          <LoginAlert message={error} />
        ) : (
          !pending && (
            <Suspense fallback={null}>
              <GoogleLoginAlert />
            </Suspense>
          )
        )}
        <Button type="submit" className="primary" disabled={pending}>
          {pending ? 'Please wait…' : 'Log in'}
        </Button>
      </form>
      <div className="my-5 flex items-center gap-3 text-sm text-muted-foreground">
        <Separator className="flex-1" />
        or
        <Separator className="flex-1" />
      </div>
      <Button asChild variant="outline" className="google">
        <a href={authApi.googleUrl}>
          <GoogleIcon /> Continue with Google
        </a>
      </Button>
      <p className="auth-footer">
        New to Chatly? <Link href="/register">Create an account</Link>
      </p>
    </AuthFrame>
  );
}
