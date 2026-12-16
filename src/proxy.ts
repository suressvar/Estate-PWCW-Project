import { getAdminUsername, readSession,SESSION_COOKIE } from '@/lib/auth';
import { withEstateStorage } from '@/lib/db-storage';
import { allowsEstatePage } from '@/lib/estate-access';
import { resolveClientIp, resolveRequestOrigin, isIpAllowed } from '@/lib/proxy-trust';
import { resolveActiveSession } from '@/lib/session-server';
import { readLimitedBody, RequestSizeError } from '@/lib/request-body';
import { NextResponse,type NextRequest } from 'next/server';

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === '/api/health' || pathname === '/health/live' || pathname === '/health/ready') return NextResponse.next();
  if (!isIpAllowed(resolveClientIp(request))) {
    return new NextResponse('Access restricted.', { status: 403 });
  }
  let originBase: string;
  try { originBase = resolveRequestOrigin(request); }
  catch { return new NextResponse('The application origin is misconfigured.', { status: 503 }); }
  const session = readSession(request.cookies.get(SESSION_COOKIE)?.value);
  if (pathname === '/api/auth/login') return NextResponse.next();
  if (!pathname.startsWith('/api/') && session) {
    const systemAdmin = !session.account && session.role === 'ADMIN' && session.username === getAdminUsername();
    const active = systemAdmin ? session : await withEstateStorage(() => resolveActiveSession(request)).catch(() => null);
    if (pathname === '/login') {
      return active ? NextResponse.redirect(new URL(active.role === 'FIELD_STAFF' ? '/daily-log' : '/', originBase)) : NextResponse.next();
    }
    if (!active) return NextResponse.redirect(new URL('/login', originBase));
    if (!allowsEstatePage(active.role, pathname)) {
      return NextResponse.redirect(new URL(active.role === 'FIELD_STAFF' ? '/daily-log' : '/', originBase));
    }
  }
  if (pathname === '/login') return NextResponse.next();
  if (!session) return pathname.startsWith('/api/')
    ? NextResponse.json({ error: 'Sign in to continue.' }, { status: 401 })
    : NextResponse.redirect(new URL('/login', originBase));
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    const origin = request.headers.get('origin');
    if ((origin && origin !== originBase) || request.headers.get('sec-fetch-site') === 'cross-site') {
      return NextResponse.json({ error: 'Cross-site changes are not allowed.' }, { status: 403 });
    }
    if (request.body && ['POST', 'PUT', 'PATCH'].includes(request.method)) {
      try {
        const isBackupUpload = pathname === '/api/settings/backup/validate' || pathname === '/api/settings/backup/restore';
        const maxBodyBytes = isBackupUpload
          ? Math.max(1024 * 1024, Number.parseInt(process.env.ESTATE_BACKUP_MAX_BYTES || '', 10) || 25 * 1024 * 1024)
          : 1024 * 1024;
        const text = await readLimitedBody(request.clone(), maxBodyBytes);
        if (text.length > 0) {
          if (!request.headers.get('content-type')?.includes('application/json')) return NextResponse.json({ error: 'Use an application/json request.' }, { status: 415 });
          const body = JSON.parse(text);
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected an object');
        }
      } catch (error) { return NextResponse.json({ error: error instanceof RequestSizeError ? 'Request is too large.' : 'A valid JSON object is required.' }, { status: error instanceof RequestSizeError ? 413 : 400 }); }
    }
  }
  const response = NextResponse.next();
  response.headers.set('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
  return response;
}
export const config = { matcher: ['/api/:path*', '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'] };
