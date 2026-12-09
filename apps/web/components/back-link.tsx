import { Button } from '@/components/ui/button';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';

export function BackLink() {
  return (
    <Button asChild variant="ghost" size="icon">
      <Link className="icon-button" href="/chats" aria-label="Back">
        <ArrowLeft size={20} />
      </Link>
    </Button>
  );
}
