'use client';

import { ErrorAlert } from '@/components/error-alert';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { authApi } from '@/app/lib/auth-api';
import { saveAuthFlow, useAuthFlow } from '@/app/lib/auth-flow';
import { useAuthAction } from '@/app/lib/use-auth-action';
import { AuthFrame } from '@/components/auth-frame';
import { CodeInput, Field } from '@/components/form-fields';

export default function ResetPasswordPage() {
  const router = useRouter();
  const flow = useAuthFlow();
  const recovery = flow?.type === 'reset' ? flow : null;
  const [code, setCode] = useState('');
  const { error, pending, run, setError } = useAuthAction();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!recovery || pending || code.length !== 6) return;
    const data = new FormData(event.currentTarget);
    const password = String(data.get('password'));
    if (password !== data.get('confirm')) {
      setError("Passwords don't match.");
      return;
    }
    void run(async () => {
      await authApi.reset(recovery.email, code, password);
      saveAuthFlow({ type: 'notice', reason: 'reset' });
      router.replace('/login');
    });
  }

  return (
    <AuthFrame
      title="Reset password"
      subtitle={
        <>
          If <b>{recovery?.email || 'your email'}</b> is eligible, it will
          receive a reset code.
        </>
      }
    >
      {recovery ? (
        <form method="post" className="stack" onSubmit={submit} aria-busy={pending}>
          <CodeInput value={code} onChange={setCode} />
          <Field
            label="New password"
            name="password"
            type="password"
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            placeholder="At least 8 characters"
            required
          />
          <Field
            label="Confirm password"
            name="confirm"
            type="password"
            maxLength={128}
            autoComplete="new-password"
            placeholder="Repeat password"
            required
          />
          <div className="auth-submit">
            <Button
              type="submit"
              className="primary"
              disabled={pending || code.length !== 6}
            >
              {pending ? 'Please wait…' : 'Update password'}
            </Button>
          </div>
        </form>
      ) : (
        <div className="stack">
          <p className="code-hint">
            Start a new password reset request in this tab to get a code.
          </p>
          <Button asChild className="primary">
            <Link href="/forgot-password">Start again</Link>
          </Button>
        </div>
      )}
      {error && <ErrorAlert message={error} />}
    </AuthFrame>
  );
}
