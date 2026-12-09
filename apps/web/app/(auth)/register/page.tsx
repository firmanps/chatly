'use client';

import { ErrorAlert } from '@/components/error-alert';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { FormEvent } from 'react';
import { authApi } from '@/app/lib/auth-api';
import { otpResendDelay, saveAuthFlow } from '@/app/lib/auth-flow';
import { useAuthAction } from '@/app/lib/use-auth-action';
import { AuthFrame } from '@/components/auth-frame';
import { EmailField, Field } from '@/components/form-fields';

export default function RegisterPage() {
  const router = useRouter();
  const { error, pending, run } = useAuthAction();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      const result = await authApi.register(
        String(data.get('name')).trim(),
        String(data.get('email')).trim(),
        String(data.get('password')),
      );
      saveAuthFlow({
        ...result,
        type: 'verify',
        resendAt: Date.now() + otpResendDelay,
      });
      router.push('/verify');
    });
  }

  return (
    <AuthFrame title="Create account" subtitle="It only takes a minute.">
      <form method="post" className="stack" onSubmit={submit} aria-busy={pending}>
        <Field
          label="Name"
          name="name"
          maxLength={50}
          autoComplete="name"
          placeholder="Your name"
          required
        />
        <EmailField />
        <Field
          label="Password"
          name="password"
          type="password"
          minLength={8}
          maxLength={128}
          autoComplete="new-password"
          placeholder="At least 8 characters"
          required
        />
        <div className="auth-submit">
          <Button type="submit" className="primary" disabled={pending}>
            {pending ? 'Please wait…' : 'Create account'}
          </Button>
        </div>
      </form>
      {error && <ErrorAlert message={error} />}
      <p className="auth-footer">
        Already have an account? <Link href="/login">Log in</Link>
      </p>
    </AuthFrame>
  );
}
