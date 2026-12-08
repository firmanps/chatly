import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import './globals.css';
import { DemoProvider } from './demo';

export const metadata: Metadata = {
  title: 'Chatly — Simple, fast messaging',
  description: 'Chat one-to-one with the people who matter on Chatly.',
};

export const viewport: Viewport = { themeColor: '#25D366', viewportFit: 'cover' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body><DemoProvider><div className="screen relative flex w-full flex-col overflow-hidden">{children}</div></DemoProvider></body>
    </html>
  );
}
