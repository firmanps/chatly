import type { NextRequest } from 'next/server';
import { relayConversations } from '@/app/lib/server/auth-bff';

export function GET(request: NextRequest) {
  return relayConversations(request, 'search');
}
