import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { AuthScreen } from '@/app/auth-screen';
import { Chats, Profile, SearchPeople } from '@/app/chat-screens';

const authScreens = ['login', 'register', 'forgot-password', 'verify', 'reset-password'];

export function generateStaticParams() {
  return [...authScreens, 'chats', 'search', 'profile']
    .map(screen => ({ screen }));
}

type ScreenProps = {
  params: Promise<{ screen: string }>;
  searchParams: Promise<{ email?: string | string[] }>;
};

async function EmailScreen({ screen, searchParams }: Pick<ScreenProps, 'searchParams'> & { screen: string }) {
  const { email } = await searchParams;
  return <AuthScreen key={screen} screen={screen} email={typeof email === 'string' ? email : ''} />;
}

async function Screen({ params, searchParams }: ScreenProps) {
  const { screen } = await params;
  if (screen === 'chats') return <Chats />;
  if (screen === 'search') return <SearchPeople />;
  if (screen === 'profile') return <Profile />;
  if (!authScreens.includes(screen)) notFound();

  if (screen === 'verify' || screen === 'reset-password') {
    return <Suspense fallback={<AuthScreen key={screen} screen={screen} email="" />}>
      <EmailScreen screen={screen} searchParams={searchParams} />
    </Suspense>;
  }

  return <AuthScreen key={screen} screen={screen} email="" />;
}

export default function Page(props: ScreenProps) {
  return <Suspense fallback={null}><Screen {...props} /></Suspense>;
}
