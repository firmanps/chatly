import type { NextRequest } from 'next/server';
import { relayMessages } from '@/lib/server/auth-bff';

async function handle(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return relayMessages(request, (await params).id);
}

export { handle as GET, handle as POST };
