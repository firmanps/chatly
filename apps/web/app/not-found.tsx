import { ArrowLeft, MessageCircleOff } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <main lang="id" className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="empty-icon" aria-hidden="true">
        <MessageCircleOff className="size-9" />
      </div>
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">404 · Halaman tidak ditemukan</h1>
        <p className="text-sm text-muted-foreground">
          Halaman ini mungkin sudah dipindahkan atau alamatnya salah.
        </p>
      </div>
      <Button asChild size="lg" className="min-h-11">
        <Link href="/chats" prefetch={false}>
          <ArrowLeft aria-hidden="true" data-icon="inline-start" />
          Kembali ke Chats
        </Link>
      </Button>
    </main>
  );
}
