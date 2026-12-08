import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

export function AuthFrame({
  title,
  subtitle,
  children,
  hideBack = false,
}: {
  title: string;
  subtitle: ReactNode;
  children: ReactNode;
  hideBack?: boolean;
}) {
  return (
    <main className="auth">
      {hideBack ? (
        <div className="auth-spacer" />
      ) : (
        <Link href="/login" className="icon-button auth-back" aria-label="Back">
          <ArrowLeft size={20} />
        </Link>
      )}
      <span className="brand-mark" aria-hidden="true" />
      <h1>{title}</h1>
      <p className="auth-subtitle">{subtitle}</p>
      <div className="auth-content">{children}</div>
    </main>
  );
}
