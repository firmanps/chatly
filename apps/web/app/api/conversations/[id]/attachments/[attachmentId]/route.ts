import type { NextRequest } from 'next/server';
import { relayAttachment } from '@/lib/server/auth-bff';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string; attachmentId: string }> }) {
  const { id, attachmentId } = await params;
  return relayAttachment(request, id, attachmentId);
}
