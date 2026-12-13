import type { NextRequest } from 'next/server';
import { relayRead } from '@/lib/server/auth-bff';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return relayRead(request, (await params).id);
}
