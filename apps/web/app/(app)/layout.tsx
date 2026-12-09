import { cookies } from 'next/headers';
import { Suspense, type ReactNode } from 'react';
import { readServerProfile } from '@/app/lib/server/auth-bff';
import { AuthProvider } from '@/components/auth-gate';
import { AppPageSkeleton } from '@/components/page-skeleton';
import { ProtectedRouteSkeleton } from '@/components/protected-route-skeleton';

async function SessionLayout({ children }: { children: ReactNode }) {
  const accessToken = (await cookies()).get('accessToken')?.value;
  const initialProfile = accessToken ? await readServerProfile(accessToken) : null;
  return <AuthProvider initialProfile={initialProfile}>{children}</AuthProvider>;
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <Suspense fallback={<AppPageSkeleton screen="chats" />}>
          <ProtectedRouteSkeleton />
        </Suspense>
      }
    >
      <SessionLayout>{children}</SessionLayout>
    </Suspense>
  );
}
