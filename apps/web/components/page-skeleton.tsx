import type { ReactNode } from 'react';
import { Skeleton } from '@/components/ui/skeleton';

export type AppScreen = 'chats' | 'search' | 'conversation' | 'profile';
export type AuthScreen = 'login' | 'register' | 'verify' | 'reset-password' | 'forgot-password';

function LoadingPage({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <span className="sr-only">Loading page</span>
      <div aria-hidden="true" className="flex min-h-0 flex-1 flex-col">
        {children}
      </div>
    </div>
  );
}

function NavigationSkeleton() {
  return (
    <div className="mt-auto flex shrink-0 justify-around border-t px-3 pt-2 pb-3">
      {[0, 1, 2].map((tab) => (
        <div className="flex flex-col items-center gap-1" key={tab}>
          <Skeleton className="h-7 w-14 rounded-full" />
          <Skeleton className="h-2.5 w-9" />
        </div>
      ))}
    </div>
  );
}

function ProfileSkeleton({ showHeader }: { showHeader: boolean }) {
  return (
    <>
      {showHeader && <Skeleton className="mt-5 mb-4 ml-4 h-7 w-24" />}
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-hidden px-6 pt-4">
        <Skeleton className="mb-3 size-30 shrink-0 self-center rounded-full" />
        {[0, 1].map((field) => (
          <div key={field} className="grid gap-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-10 w-full rounded-xl" />
          </div>
        ))}
        <Skeleton className="h-12 shrink-0 rounded-full" />
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-16 shrink-0 rounded-xl" />
        <Skeleton className="h-16 shrink-0 rounded-xl" />
      </div>
      <NavigationSkeleton />
    </>
  );
}

function ConversationSkeleton() {
  return (
    <>
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <Skeleton className="size-8 rounded-full" />
        <Skeleton className="size-10 rounded-full" />
        <div className="grid gap-2">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-3 w-12" />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden bg-[var(--wallpaper)] p-4">
        <Skeleton className="h-6 w-14 shrink-0 self-center rounded-lg" />
        <Skeleton className="h-11 w-2/3 shrink-0 rounded-2xl" />
        <Skeleton className="h-11 w-1/2 shrink-0 self-end rounded-2xl" />
        <Skeleton className="h-11 w-1/2 shrink-0 rounded-2xl" />
      </div>
      <div className="flex gap-2 p-2">
        <Skeleton className="h-12 flex-1 rounded-full" />
        <Skeleton className="size-12 rounded-full" />
      </div>
    </>
  );
}

function ListSkeleton({ search }: { search: boolean }) {
  return (
    <>
      <div className="flex shrink-0 items-center gap-3 px-4 py-3">
        {search ? (
          <>
            <Skeleton className="size-9 rounded-full" />
            <Skeleton className="h-11 flex-1 rounded-full" />
          </>
        ) : (
          <>
            <Skeleton className="h-8 w-28" />
            <Skeleton className="ml-auto size-8 rounded-full" />
            <Skeleton className="size-8 rounded-full" />
          </>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden px-4">
        {[0, 1, 2, 3, 4].map((row) => (
          <div className="flex items-center gap-3 py-3" key={row}>
            <Skeleton className="size-12 shrink-0 rounded-full" />
            <div className="grid min-w-0 flex-1 gap-2">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          </div>
        ))}
      </div>
      <NavigationSkeleton />
    </>
  );
}

export function AppPageSkeleton({
  screen,
  showHeader = true,
}: {
  screen: AppScreen;
  showHeader?: boolean;
}) {
  return (
    <LoadingPage>
      {screen === 'profile' ? (
        <ProfileSkeleton showHeader={showHeader} />
      ) : screen === 'conversation' ? (
        <ConversationSkeleton />
      ) : (
        <ListSkeleton search={screen === 'search'} />
      )}
    </LoadingPage>
  );
}

const fieldCounts: Record<AuthScreen, number> = {
  login: 2,
  register: 3,
  verify: 0,
  'reset-password': 2,
  'forgot-password': 1,
};

export function AuthPageSkeleton({ screen }: { screen: AuthScreen }) {
  const hasCode = screen === 'verify' || screen === 'reset-password';
  return (
    <LoadingPage>
      <div className="auth">
        {screen === 'login' ? (
          <div className="auth-spacer" />
        ) : (
          <Skeleton className="mb-4 size-9 rounded-full" />
        )}
        <Skeleton className="size-12 rounded-xl" />
        <Skeleton className="mt-6 h-8 w-44" />
        <Skeleton className="mt-2 h-4 w-2/3" />
        <div className="auth-content grid gap-4">
          {hasCode && (
            <div className="flex justify-center gap-2">
              {[0, 1, 2, 3, 4, 5].map((slot) => (
                <Skeleton className="size-9 rounded-lg sm:size-11" key={slot} />
              ))}
            </div>
          )}
          {Array.from({ length: fieldCounts[screen] }, (_, field) => (
            <div className="grid gap-2" key={field}>
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-10 w-full rounded-lg" />
            </div>
          ))}
          <Skeleton className="h-12 rounded-full" />
          {screen === 'login' && <Skeleton className="h-12 rounded-full" />}
        </div>
      </div>
    </LoadingPage>
  );
}
