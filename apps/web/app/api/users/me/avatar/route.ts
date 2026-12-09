import type { NextRequest } from 'next/server';
import { relayProfile } from '@/app/lib/server/auth-bff';

export function PATCH(request: NextRequest) {
  return relayProfile(request, true);
}
