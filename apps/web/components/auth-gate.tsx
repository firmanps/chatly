'use client';

import { Button } from '@/components/ui/button';
import { ErrorAlert } from '@/components/error-alert';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { DemoProvider } from './demo-provider';
import {
  AuthError,
  readSession,
  sessionEndedEvent,
  type AuthProfile,
} from '@/app/lib/auth-api';
import { saveAuthFlow } from '@/app/lib/auth-flow';

const AuthContext = createContext<{
  profile: AuthProfile | null;
  error: string;
  retry: () => void;
  updateProfile: (update: Pick<AuthProfile, 'id' | 'name' | 'avatar'>) => void;
} | null>(null);

export function AuthProvider({
  children,
  initialProfile,
}: {
  children: ReactNode;
  initialProfile: AuthProfile | null;
}) {
  const queryClient = useQueryClient();
  const [profile, setProfile] = useState(initialProfile);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const profileRevision = useRef(0);

  useEffect(() => {
    let active = true;
    function endSession() {
      active = false;
      queryClient.clear();
      setProfile(null);
      setError('');
      saveAuthFlow(null);
      window.location.replace('/login');
    }
    function onStorage(event: StorageEvent) {
      if (event.key === sessionEndedEvent && event.newValue) endSession();
    }
    function check() {
      if (!active) return;
      const revision = profileRevision.current;
      void readSession().then(
        (result) => {
          if (!active) return;
          if (result) {
            if (profileRevision.current === revision) setProfile(result);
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
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) check();
    }
    if (!initialProfile || attempt > 0) check();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener(sessionEndedEvent, endSession);
    window.addEventListener('storage', onStorage);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener(sessionEndedEvent, endSession);
      window.removeEventListener('storage', onStorage);
    };
  }, [attempt, initialProfile, queryClient]);

  function retry() {
    setError('');
    setAttempt((value) => value + 1);
  }

  function updateProfile(update: Pick<AuthProfile, 'id' | 'name' | 'avatar'>) {
    profileRevision.current++;
    setProfile((current) =>
      current?.id === update.id ? { ...current, ...update } : current,
    );
  }

  return (
    <AuthContext.Provider value={{ profile, error, retry, updateProfile }}>
      <DemoProvider key={profile?.id ?? 'anonymous'} account={profile}>
        {children}
      </DemoProvider>
    </AuthContext.Provider>
  );
}

export function useActiveProfile() {
  const session = useContext(AuthContext);
  if (!session?.profile)
    throw new Error('An authenticated profile is required.');
  return { profile: session.profile, updateProfile: session.updateProfile };
}

export function ProtectedPage({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  const session = useContext(AuthContext);
  if (!session) throw new Error('AuthProvider is required.');

  if (session.profile) return children;
  if (session.error)
    return (
      <main className="empty-state">
        <ErrorAlert message={session.error} />
        <Button className="primary empty-action" onClick={session.retry}>
          Try again
        </Button>
      </main>
    );
  return fallback;
}
