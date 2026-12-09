import type { NextRequest } from 'next/server';
import { relayConversations } from '@/app/lib/server/auth-bff';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return relayConversations(request, 'detail', id);
}
