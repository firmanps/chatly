'use client';

import { Alert } from '@/components/ui/alert';
import { ErrorAlert } from '@/components/error-alert';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthError, authApi } from '@/lib/auth-api';
import { otpResendDelay, saveAuthFlow, useAuthFlow } from '@/lib/auth-flow';
import { useAuthAction } from '@/lib/use-auth-action';
import { AuthFrame } from '@/components/auth-frame';
import { CodeInput } from '@/components/form-fields';

function discardExpiredFlow(error: unknown) {
  if (error instanceof AuthError && [409, 410].includes(error.status)) saveAuthFlow(null);
}

export default function VerifyPage() {
  const router = useRouter();
  const flow = useAuthFlow();
  const verification = flow?.type === 'verify' ? flow : null;
  const resendAt = verification?.resendAt;
  const [now, setNow] = useState(0);
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  const { error, pending, run } = useAuthAction();
  const countdown =
    resendAt === undefined
      ? 0
      : now === 0
        ? otpResendDelay / 1000
        : Math.max(0, Math.ceil((resendAt - now) / 1000));

  useEffect(() => {
    if (countdown === 0) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      now === 0 ? 0 : 1000,
    );
    return () => window.clearTimeout(timer);
  }, [countdown, now]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verification || code.length !== 6) return;
    void run(async () => {
      await authApi.verify(verification.registrationId, code);
      saveAuthFlow({ type: 'notice', reason: 'verified' });
      router.replace('/login');
    }, discardExpiredFlow);
  }

  function resend() {
    if (!verification || pending || countdown > 0) return;
    setNotice('');
    void run(async () => {
      await authApi.resend(verification.registrationId);
      const time = Date.now();
      saveAuthFlow({ ...verification, resendAt: time + otpResendDelay });
      setNow(time);
      setNotice('A new verification code was requested. Check your inbox.');
    }, discardExpiredFlow);
  }

  return (
    <AuthFrame
      title="Verify your email"
      subtitle={
        <>
          We sent a 6-digit code to <b>{verification?.email || 'your email'}</b>
          .
        </>
      }
    >
      {verification ? (
        <form method="post"
          className="stack stack-wide"
          onSubmit={submit}
          aria-busy={pending}
        >
          <CodeInput value={code} onChange={setCode} />
          <Button
            type="submit"
            className="primary"
            disabled={pending || code.length !== 6}
          >
            {pending ? 'Please wait…' : 'Verify'}
          </Button>
        </form>
      ) : (
        <div className="stack">
          <p className="code-hint">
            Start a new registration in this tab to get a code.
          </p>
          <Button asChild className="primary">
            <Link href="/register">Start again</Link>
          </Button>
        </div>
      )}
      {error && <ErrorAlert message={error} />}
      {notice && (
        <Alert className="code-hint" role="status">
          {notice}
        </Alert>
      )}
      {verification && (
        <p className="resend">
          Didn&apos;t get it?{' '}
          <Button
            variant="ghost"
            className="text-button"
            disabled={pending || countdown > 0}
            onClick={resend}
          >
            {countdown > 0 ? `Resend in ${countdown}s` : 'Resend code'}
          </Button>
        </p>
      )}
    </AuthFrame>
  );
}
