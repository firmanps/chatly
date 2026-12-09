import { NextResponse, type NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
  if (
    request.cookies.get('accessToken')?.value ||
    request.cookies.get('chatlySession')?.value === '1'
  ) {
    return NextResponse.next();
  }
  return NextResponse.redirect(new URL('/login', request.url));
}

export const config = {
  matcher: ['/chats', '/chat/:id', '/profile', '/search'],
};
