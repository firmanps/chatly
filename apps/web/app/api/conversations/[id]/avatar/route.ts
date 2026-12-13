import type { NextRequest } from 'next/server';
import { relayGroup } from '@/lib/server/auth-bff';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return relayGroup(request, 'avatar', (await params).id);
}
