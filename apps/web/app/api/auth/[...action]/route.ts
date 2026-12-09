import type { NextRequest } from 'next/server';
import { relayAuth } from '@/app/lib/server/auth-bff';

type Context = { params: Promise<{ action: string[] }> };

async function handle(request: NextRequest, { params }: Context) {
  return relayAuth(request, (await params).action.join('/'));
}

export { handle as GET, handle as POST };
