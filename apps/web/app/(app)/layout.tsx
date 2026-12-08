import type { ReactNode } from 'react';
import { AuthProvider } from '@/components/auth-gate';

export default function Layout({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}
