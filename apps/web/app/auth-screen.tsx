'use client';

import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent, type InputHTMLAttributes } from 'react';
import { useDemo } from './demo';

export function Field({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label className="field"><span>{label}</span><input className="field-input" {...props} /></label>;
}

function GoogleIcon() {
  return <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
    <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
    <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
    <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
    <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
  </svg>;
}

function CodeInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <div className="code">
    <input aria-label="6-digit code" inputMode="numeric" autoComplete="one-time-code" value={value}
      onChange={event => onChange(event.target.value.replace(/\D/g, '').slice(0, 6))} />
    {Array.from({ length: 6 }, (_, index) => <span key={index} aria-hidden="true" data-active={Math.min(value.length, 5) === index}>{value[index]}</span>)}
  </div>;
}

const titles = {
  login: 'Welcome back', register: 'Create account', 'forgot-password': 'Forgot password?',
  verify: 'Verify your email', 'reset-password': 'Reset password',
};

export function AuthScreen({ screen, email }: { screen: string; email: string }) {
  const router = useRouter();
  const { updateProfile } = useDemo();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [countdown, setCountdown] = useState(30);
  const login = screen === 'login';
  const register = screen === 'register';
  const forgot = screen === 'forgot-password';
  const verify = screen === 'verify';
  const reset = screen === 'reset-password';
  const hasCode = verify || reset;

  useEffect(() => {
    if (!verify || countdown === 0) return;
    const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
    return () => clearTimeout(timer);
  }, [verify, countdown]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const address = String(data.get('email') ?? email);
    setError('');
    if (reset && data.get('password') !== data.get('confirm')) {
      setError("Passwords don't match.");
      return;
    }
    if (register) {
      updateProfile({ name: String(data.get('name')).trim() || 'Demo User', email: address, verified: false });
      router.push(`/verify?${new URLSearchParams({ email: address })}`);
    } else if (forgot) {
      router.push(`/reset-password?${new URLSearchParams({ email: address })}`);
    } else if (reset) {
      router.push('/login');
    } else {
      updateProfile({ email: address, verified: true });
      router.push('/chats');
    }
  }

  const subtitle = login ? 'Log in to continue your conversations.'
    : register ? 'It only takes a minute.'
    : forgot ? "Enter your email and we'll send you a reset code."
    : verify ? <>We sent a 6-digit code to <b>{email || 'your email'}</b>.</>
    : <>Enter the code sent to <b>{email || 'your email'}</b> and a new password.</>;

  return <main className="auth">
    {login ? <div className="auth-spacer" /> : <Link href="/login" className="icon-button auth-back" aria-label="Back"><ArrowLeft size={20} /></Link>}
    <span className="brand-mark" aria-hidden="true" />
    <h1>{titles[screen as keyof typeof titles]}</h1>
    <p className="auth-subtitle">{subtitle}</p>
    <div className="auth-content">
      <form className={`stack ${verify ? 'stack-wide' : ''}`} onSubmit={submit}>
        {register && <Field label="Name" name="name" autoComplete="name" placeholder="Your name" required />}
        {!hasCode && <Field label="Email" name="email" type="email" autoComplete="email" placeholder="you@example.com" required />}
        {hasCode && <CodeInput value={code} onChange={setCode} />}
        {(login || register || reset) && <Field label={reset ? 'New password' : 'Password'} name="password" type="password" minLength={login ? undefined : 8}
          autoComplete={login ? 'current-password' : 'new-password'} placeholder={login ? '••••••••' : 'At least 8 characters'} required />}
        {reset && <Field label="Confirm password" name="confirm" type="password" autoComplete="new-password" placeholder="Repeat password" required />}
        {login && <div className="forgot-link"><Link href="/forgot-password">Forgot password?</Link></div>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className={login || verify ? undefined : 'auth-submit'}><button className="primary" disabled={hasCode && code.length !== 6}>
          {login ? 'Log in' : register ? 'Create account' : forgot ? 'Send reset code' : verify ? 'Verify' : 'Update password'}
        </button></div>
      </form>
      {hasCode && <p className="code-hint" role="status">{notice || 'Demo mode · use any 6-digit code.'}</p>}
      {verify && <p className="resend">Didn&apos;t get it? <button className="text-button" disabled={countdown > 0} onClick={() => {
        setCountdown(30);
        setNotice('Use any 6-digit code for this demo.');
      }}>{countdown > 0 ? `Resend in ${countdown}s` : 'Resend code'}</button></p>}
      {login && <>
        <div className="divider">or</div>
        <button className="google" onClick={() => {
          updateProfile({ name: 'Demo User', email: 'demo@example.com', verified: true, photo: '' });
          router.push('/chats');
        }}><GoogleIcon /> Continue with Google</button>
        <p className="auth-footer">New to Chatly? <Link href="/register">Create an account</Link></p>
      </>}
      {register && <p className="auth-footer">Already have an account? <Link href="/login">Log in</Link></p>}
    </div>
  </main>;
}
