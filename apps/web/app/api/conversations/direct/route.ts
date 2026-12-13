import type { NextRequest } from 'next/server';
import { relayConversations } from '@/lib/server/auth-bff';

export function POST(request: NextRequest) {
  return relayConversations(request, 'direct');
}
