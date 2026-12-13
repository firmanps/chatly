'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  readSession,
  sessionEndedEvent,
  type AuthProfile,
} from '@/lib/auth-api';
import { saveAuthFlow } from '@/lib/auth-flow';
import { ChatSocketProvider } from './chat-socket';

const AuthContext = createContext<{
  profile: AuthProfile | null;
  updateProfile: (update: Pick<AuthProfile, 'id' | 'name' | 'username' | 'avatar'>) => void;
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
  const accountId = useRef(initialProfile?.id);
  const profileRevision = useRef(0);

  useEffect(() => {
    let active = true;
    function endSession() {
      active = false;
      queryClient.clear();
      setProfile(null);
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
            if (profileRevision.current === revision) {
              if (accountId.current && accountId.current !== result.id) queryClient.clear();
              accountId.current = result.id;
              setProfile(result);
            }
          } else {
            endSession();
          }
        },
        () => {
          if (active) endSession();
        },
      );
    }
    function onVisibilityChange() {
      if (document.visibilityState === 'visible') check();
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) check();
    }
    if (!initialProfile) check();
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
  }, [initialProfile, queryClient]);

  function updateProfile(update: Pick<AuthProfile, 'id' | 'name' | 'username' | 'avatar'>) {
    profileRevision.current++;
    setProfile((current) =>
      current?.id === update.id ? { ...current, ...update } : current,
    );
  }

  return (
    <AuthContext.Provider value={{ profile, updateProfile }}>
      {profile ? (
        <ChatSocketProvider key={profile.id} accountId={profile.id}>{children}</ChatSocketProvider>
      ) : children}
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
  return fallback;
}
