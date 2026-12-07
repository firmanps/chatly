import { notFound } from 'next/navigation';
import { AuthScreen } from '../auth-screen';
import { Chats, Profile, SearchPeople } from '../chat-screens';

const authScreens = ['login', 'register', 'forgot-password', 'verify', 'reset-password'];

export function generateStaticParams() {
  return [...authScreens, 'chats', 'search', 'profile']
    .map(screen => ({ screen }));
}

export default async function Page({ params, searchParams }: {
  params: Promise<{ screen: string }>;
  searchParams: Promise<{ email?: string | string[] }>;
}) {
  const { screen } = await params;
  if (screen === 'chats') return <Chats />;
  if (screen === 'search') return <SearchPeople />;
  if (screen === 'profile') return <Profile />;
  if (!authScreens.includes(screen)) notFound();

  const { email } = screen === 'verify' || screen === 'reset-password' ? await searchParams : {};
  return <AuthScreen key={screen} screen={screen} email={typeof email === 'string' ? email : ''} />;
}
