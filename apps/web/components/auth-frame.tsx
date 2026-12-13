import { Button } from '@/components/ui/button';
import { ScreenScroll } from '@/components/screen-scroll';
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
    <ScreenScroll className="auth">
      {hideBack ? (
        <div className="auth-spacer" />
      ) : (
        <Button asChild variant="ghost" size="icon">
          <Link
            href="/login"
            className="icon-button auth-back"
            aria-label="Back"
          >
            <ArrowLeft size={20} />
          </Link>
        </Button>
      )}
      <span className="brand-mark" aria-hidden="true" />
      <h1>{title}</h1>
      <p className="auth-subtitle">{subtitle}</p>
      <div className="auth-content">{children}</div>
    </ScreenScroll>
  );
}
