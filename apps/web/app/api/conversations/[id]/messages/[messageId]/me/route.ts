import type { NextRequest } from 'next/server';
import { relayMessageMutation } from '@/lib/server/auth-bff';

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string; messageId: string }> }) {
  const { id, messageId } = await params;
  return relayMessageMutation(request, id, messageId, 'me');
}
