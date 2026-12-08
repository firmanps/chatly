import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';

export function BackLink() {
  return (
    <Link className="icon-button" href="/chats" aria-label="Back">
      <ArrowLeft size={20} />
    </Link>
  );
}
