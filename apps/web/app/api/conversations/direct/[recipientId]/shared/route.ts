import type { NextRequest } from 'next/server';
import { relaySharedContent } from '@/lib/server/auth-bff';

export async function GET(request: NextRequest, { params }: { params: Promise<{ recipientId: string }> }) {
  return relaySharedContent(request, (await params).recipientId);
}
