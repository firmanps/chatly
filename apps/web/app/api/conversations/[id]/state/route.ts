import type { NextRequest } from 'next/server';
import { relayConversations } from '@/lib/server/auth-bff';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return relayConversations(request, 'state', (await params).id);
}
