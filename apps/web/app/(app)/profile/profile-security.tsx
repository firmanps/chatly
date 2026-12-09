'use client';

import { Alert } from '@/components/ui/alert';
import { ErrorAlert } from '@/components/error-alert';
import { Card } from '@/components/ui/card';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Button } from '@/components/ui/button';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Link2, Lock } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { authApi, type AuthProfile } from '@/app/lib/auth-api';
import { saveAuthFlow } from '@/app/lib/auth-flow';
import { profileApi } from '@/app/lib/profile-api';
import { useAuthAction } from '@/app/lib/use-auth-action';
import { CodeInput, Field } from '@/components/form-fields';

type Panel = 'reset' | 'link';

const linkingErrors = new Map([
  ['cancelled', 'Google linking was cancelled. You can try again here.'],
  ['expired', 'This Google linking request expired. Start again from your profile.'],
  ['email-unverified', 'Use a verified Google account with the same email address as your Chatly account.'],
  ['account-exists', 'This Google account is already linked to another account.'],
  ['rate-limited', 'You’ve tried to link Google too many times. Wait a moment and try again.'],
  ['unavailable', 'Google linking is temporarily unavailable. Please try again.'],
]);

function GoogleLinkError() {
  const reason = useSearchParams().get('googleLinkError');
  const message = reason && linkingErrors.get(reason);
  return message ? <ErrorAlert message={message} /> : null;
}

export function ProfileSecurity({
  profile,
  disabled,
}: {
  profile: AuthProfile;
  disabled: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  const action = useAuthAction();
  const busy = disabled || action.pending;
  const errorAlert = action.error && <ErrorAlert message={action.error} />;
  const google = useQuery({
    queryKey: ['account', profile.id, 'google-status'],
    queryFn: ({ signal }) => profileApi.googleStatus(signal),
  });

  function open(next: Panel) {
    setPanel(panel === next ? null : next);
    setCodeSent(false);
    setCode('');
    setNotice('');
    action.setError('');
  }

  function requestCode() {
    setNotice('');
    void action.run(async () => {
      await authApi.forgot(profile.email);
      setCode('');
      setCodeSent(true);
      setNotice(
        'If your account is eligible, a reset code will arrive by email.',
      );
    });
  }

  function resetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get('password'));
    if (password !== data.get('confirm')) {
      action.setError('Passwords do not match.');
      return;
    }
    setNotice('');
    void action.run(async () => {
      await authApi.reset(profile.email, code, password);
      queryClient.clear();
      try {
        await authApi.login(profile.email, password);
      } catch {
        saveAuthFlow({ type: 'notice', reason: 'reset' });
        router.replace('/login');
        return;
      }
      setPanel(null);
      setCode('');
      setCodeSent(false);
      toast.success('Password updated.');
    });
  }

  function linkGoogle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void action.run(async () => {
      const { authorizationUrl } = await authApi.linkGoogle(
        String(data.get('password')),
      );
      window.location.assign(authorizationUrl);
    });
  }

  return (
    <>
      <Collapsible
        open={panel === 'reset'}
        onOpenChange={() => open('reset')}
        className="grid gap-3"
      >
        <CollapsibleTrigger asChild>
          <Button
            variant="outline"
            size={null}
            type="button"
            className="account-card account-row account-action justify-start whitespace-normal"
            disabled={busy || google.data?.hasPassword === false}
          >
            <span className="account-icon">
              <Lock size={16} aria-hidden="true" />
            </span>
            <div>
              <strong>Reset password</strong>
              <small>
                {google.data?.hasPassword === false
                  ? 'This account has no local password'
                  : 'Request a code by email'}
              </small>
            </div>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Card className="account-card account-form gap-0 shadow-none">
            {!codeSent ? (
              <div className="stack">
                <Button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={requestCode}
                >
                  Send reset code
                </Button>
                {errorAlert}
              </div>
            ) : (
              <form method="post"
                className="stack"
                onSubmit={resetPassword}
                aria-busy={action.pending}
              >
                <CodeInput value={code} onChange={setCode} />
                <Field
                  label="New password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  required
                />
                <Field
                  label="Confirm password"
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  required
                />
                <Button
                  type="submit"
                  className="primary"
                  disabled={busy || code.length !== 6}
                >
                  Update password
                </Button>
                {errorAlert}
                <Button
                  variant="ghost"
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={requestCode}
                >
                  Request a new code
                </Button>
              </form>
            )}
          </Card>
        </CollapsibleContent>
      </Collapsible>
      <Collapsible
        open={panel === 'link'}
        onOpenChange={() => open('link')}
        className="grid gap-3"
      >
        <Suspense fallback={null}>
          <GoogleLinkError />
        </Suspense>
        <CollapsibleTrigger asChild>
          <Button
            variant="outline"
            size={null}
            type="button"
            className="account-card account-row account-action justify-start whitespace-normal"
            disabled={busy || !google.data?.hasPassword || google.data.linked}
          >
            <span className="account-icon" data-verified={google.data?.linked}>
              <Link2 size={16} aria-hidden="true" />
            </span>
            <div>
              <strong>
                {google.data?.linked ? 'Google linked' : 'Link Google account'}
              </strong>
              <small>
                {google.isPending
                  ? 'Checking connection…'
                  : google.isError
                    ? 'Could not check connection'
                    : google.data?.linked
                      ? 'Google sign-in is available'
                      : google.data?.hasPassword
                        ? 'Confirm your password to link the same email'
                        : 'A local password is required'}
              </small>
            </div>
          </Button>
        </CollapsibleTrigger>
        {google.isError && (
          <Button
            variant="ghost"
            type="button"
            className="text-button"
            onClick={() => void google.refetch()}
          >
            Check Google connection again
          </Button>
        )}
        <CollapsibleContent>
          <form method="post"
            className="account-card account-form stack"
            onSubmit={linkGoogle}
            aria-busy={action.pending}
          >
            <Field
              label="Current password"
              name="password"
              type="password"
              autoComplete="current-password"
              maxLength={128}
              required
            />
            <Button type="submit" className="primary" disabled={busy}>
              <KeyRound size={16} aria-hidden="true" /> Continue with Google
            </Button>
            {errorAlert}
          </form>
        </CollapsibleContent>
      </Collapsible>
      {notice && (
        <Alert className="profile-status" role="status">
          {notice}
        </Alert>
      )}
    </>
  );
}
