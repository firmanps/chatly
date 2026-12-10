import type { NextRequest } from 'next/server';
import { relayConversations, relayGroup } from '@/lib/server/auth-bff';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return relayConversations(request, 'detail', id);
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return relayGroup(request, 'rename', (await params).id);
}
