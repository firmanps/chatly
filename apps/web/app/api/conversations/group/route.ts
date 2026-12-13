import type { NextRequest } from 'next/server';
import { relayGroup } from '@/lib/server/auth-bff';

export function POST(request: NextRequest) {
  return relayGroup(request, 'create');
}
