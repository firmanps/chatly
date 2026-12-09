'use client';

import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { DemoProvider } from './demo-provider';
import { AuthError, readSession, sessionEndedEvent, type AuthProfile } from '@/app/lib/auth-api';
import { saveAuthFlow } from '@/app/lib/auth-flow';

const AuthContext = createContext<{
  profile: AuthProfile | null;
  error: string;
  retry: () => void;
} | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [profile, setProfile] = useState<AuthProfile | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    function endSession() {
      active = false;
      queryClient.clear();
      setProfile(null);
      setError('');
      saveAuthFlow(null);
      router.replace('/login');
    }
    function onStorage(event: StorageEvent) {
      if (event.key === sessionEndedEvent && event.newValue) endSession();
    }
    function check() {
      if (!active) return;
      void readSession().then(
        (result) => {
          if (!active) return;
          if (result) {
            setProfile(result);
            setError('');
          } else {
            endSession();
          }
        },
        (failure) => {
          if (active)
            setError(
              failure instanceof AuthError
                ? failure.message
                : 'Could not check your session.',
            );
        },
      );
    }
    function onVisibilityChange() {
      if (document.visibilityState === 'visible') check();
    }
    check();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener(sessionEndedEvent, endSession);
    window.addEventListener('storage', onStorage);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener(sessionEndedEvent, endSession);
      window.removeEventListener('storage', onStorage);
    };
  }, [attempt, queryClient, router]);

  function retry() {
    setError('');
    setAttempt((value) => value + 1);
  }

  return (
    <AuthContext.Provider value={{ profile, error, retry }}>
      <DemoProvider key={profile?.id ?? 'anonymous'} account={profile}>
        {children}
      </DemoProvider>
    </AuthContext.Provider>
  );
}

export function ProtectedPage({ children }: { children: ReactNode }) {
  const session = useContext(AuthContext);
  if (!session) throw new Error('AuthProvider is required.');

  if (session.error)
    return (
      <main className="empty-state">
        <p className="error" role="alert">
          {session.error}
        </p>
        <button className="primary empty-action" onClick={session.retry}>
          Try again
        </button>
      </main>
    );
  if (!session.profile)
    return (
      <main className="empty-state" role="status">
        Checking your session…
      </main>
    );
  return children;
}
