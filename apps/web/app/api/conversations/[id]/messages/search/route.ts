import type { NextRequest } from 'next/server';
import { relayMessages } from '@/lib/server/auth-bff';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return relayMessages(request, (await params).id, true);
}
