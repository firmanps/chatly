import type { NextRequest } from 'next/server';
import { relayGroup } from '@/lib/server/auth-bff';

async function mutate(request: NextRequest, { params }: { params: Promise<{ id: string; userId: string }> }) {
  const { id, userId } = await params;
  return relayGroup(request, 'member', id, userId);
}

export const PATCH = mutate;
export const DELETE = mutate;
