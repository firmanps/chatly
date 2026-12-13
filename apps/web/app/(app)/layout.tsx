import { cookies } from 'next/headers';
import { connection } from 'next/server';
import { Suspense, type ReactNode } from 'react';
import { readServerProfile } from '@/lib/server/auth-bff';
import { AuthProvider } from '@/components/auth-gate';
import { ChatLayout } from '@/components/conversation-shell';
import { AppPageSkeleton } from '@/components/page-skeleton';
import { ProtectedRouteSkeleton } from '@/components/protected-route-skeleton';

async function SessionLayout({ children }: { children: ReactNode }) {
  // Resolve private session data only for an incoming request.
  await connection();
  const accessToken = (await cookies()).get('accessToken')?.value;
  const initialProfile = accessToken ? await readServerProfile(accessToken) : null;
  return <AuthProvider initialProfile={initialProfile}><ChatLayout>{children}</ChatLayout></AuthProvider>;
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="screen workspace-screen">
    <Suspense
      fallback={
        <Suspense fallback={<AppPageSkeleton screen="chats" />}>
          <ProtectedRouteSkeleton />
        </Suspense>
      }
    >
      <SessionLayout>{children}</SessionLayout>
    </Suspense>
    </div>
  );
}
