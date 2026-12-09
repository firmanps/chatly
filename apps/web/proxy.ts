import { NextResponse, type NextRequest } from 'next/server';

// Route groups do not appear in the URL. Keep this list in sync with app/(auth).
const publicPages = new Set(['/login', '/register', '/verify', '/forgot-password', '/reset-password']);

export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname.replace(/\/+$/, '') || '/';
  if (
    publicPages.has(path) ||
    request.cookies.get('accessToken')?.value ||
    request.cookies.get('chatlySession')?.value === '1'
  ) {
    return NextResponse.next();
  }
  return NextResponse.redirect(new URL('/login', request.url));
}

export const config = {
  matcher: ['/((?!api(?:/|$)|_next(?:/|$)|socket\\.io(?:/|$)|favicon\\.ico$|icon\\.svg$|robots\\.txt$|sitemap\\.xml$).*)'],
};
