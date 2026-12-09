'use client';

import { ErrorAlert } from '@/components/error-alert';
import { Button } from '@/components/ui/button';
import { useRouter } from 'next/navigation';
import type { FormEvent } from 'react';
import { authApi } from '@/app/lib/auth-api';
import { saveAuthFlow } from '@/app/lib/auth-flow';
import { useAuthAction } from '@/app/lib/use-auth-action';
import { AuthFrame } from '@/components/auth-frame';
import { EmailField } from '@/components/form-fields';

export default function ForgotPasswordPage() {
  const router = useRouter();
  const { error, pending, run } = useAuthAction();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email')).trim();
    void run(async () => {
      await authApi.forgot(email);
      saveAuthFlow({ type: 'reset', email });
      router.push('/reset-password');
    });
  }

  return (
    <AuthFrame
      title="Forgot password?"
      subtitle="Enter your email and we'll send you a reset code."
    >
      <form method="post" className="stack" onSubmit={submit} aria-busy={pending}>
        <EmailField />
        <div className="auth-submit">
          <Button type="submit" className="primary" disabled={pending}>
            {pending ? 'Please wait…' : 'Send reset code'}
          </Button>
        </div>
      </form>
      {error && <ErrorAlert message={error} />}
    </AuthFrame>
  );
}
