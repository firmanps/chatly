import type { NextRequest } from 'next/server';
import { relayAttachmentUpload } from '@/lib/server/auth-bff';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return relayAttachmentUpload(request, id);
}
