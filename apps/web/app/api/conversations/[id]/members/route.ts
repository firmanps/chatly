import type { NextRequest } from 'next/server';
import { relayGroup } from '@/lib/server/auth-bff';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return relayGroup(request, 'members', (await params).id);
}
