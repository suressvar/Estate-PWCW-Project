import { estateRoute } from "@/lib/estate-route";
import { authenticateCredentials, createSession, SESSION_COOKIE, SESSION_SECONDS } from '@/lib/auth';
import { readLimitedBody, RequestSizeError } from '@/lib/request-body';
import { findActiveUserAccount } from '@/lib/users-data';
import { resolveClientIp, resolveRequestOrigin } from '@/lib/proxy-trust';
import { getEstatePool } from '@/lib/storage/pool';
import { NextRequest, NextResponse } from 'next/server';

const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const attempts = new Map<string, { count: number; until: number }>();

async function isRateLimited(key: string, now: number): Promise<boolean> {
  if (process.env.DATABASE_URL) {
    try {
      const sql = getEstatePool();
      await sql`DELETE FROM public.estate_login_attempts WHERE locked_until <= ${now}`;
      const rows = await sql<{ attempt_count: number; locked_until: string }[]>`
        SELECT attempt_count, locked_until::text
        FROM public.estate_login_attempts
        WHERE username_key = ${key}
      `;
      const row = rows[0];
      if (row && Number(row.locked_until) > now && row.attempt_count >= MAX_ATTEMPTS) {
        return true;
      }
      return false;
    } catch {
      // Fall back to in-memory tracking if the throttle table is unavailable.
    }
  }
  for (const [entryKey, value] of attempts) {
    if (value.until <= now) attempts.delete(entryKey);
  }
  const previous = attempts.get(key);
  return Boolean(previous && previous.count >= MAX_ATTEMPTS);
}

async function recordFailedAttempt(key: string, now: number): Promise<void> {
  if (process.env.DATABASE_URL) {
    try {
      const sql = getEstatePool();
      const nextUntil = now + LOCKOUT_WINDOW_MS;
      await sql`
        INSERT INTO public.estate_login_attempts (username_key, attempt_count, locked_until)
        VALUES (${key}, 1, ${nextUntil})
        ON CONFLICT (username_key) DO UPDATE
        SET attempt_count = CASE
              WHEN public.estate_login_attempts.locked_until <= ${now} THEN 1
              ELSE public.estate_login_attempts.attempt_count + 1
            END,
            locked_until = CASE
              WHEN public.estate_login_attempts.locked_until <= ${now} THEN ${nextUntil}
              ELSE public.estate_login_attempts.locked_until
            END
      `;
      return;
    } catch {
      // Fall back to in-memory tracking if the throttle table is unavailable.
    }
  }
  const previous = attempts.get(key);
  if (attempts.size > 500 && !previous) attempts.clear();
  attempts.set(key, { count: (previous?.count || 0) + 1, until: previous?.until || now + LOCKOUT_WINDOW_MS });
}

async function clearAttempts(key: string): Promise<void> {
  if (process.env.DATABASE_URL) {
    try {
      const sql = getEstatePool();
      await sql`DELETE FROM public.estate_login_attempts WHERE username_key = ${key}`;
    } catch {
      // Ignore if throttle table is unavailable.
    }
  }
  attempts.delete(key);
}

export const POST = estateRoute(async function POST(request: NextRequest) {
  const origin = request.headers.get('origin');
  const originBase = resolveRequestOrigin(request);
  if ((origin && origin !== originBase) || request.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.json({ error: 'Cross-site sign-in is not allowed.' }, { status: 403 });
  }

  const now = Date.now();
  const clientIp = resolveClientIp(request);

  try {
    const raw = await readLimitedBody(request, 8192);
    const body = JSON.parse(raw);
    if (
      !body ||
      typeof body !== 'object' ||
      typeof body.username !== 'string' ||
      body.username.length > 128 ||
      typeof body.password !== 'string' ||
      !body.username.trim() ||
      !body.password
    ) {
      return NextResponse.json({ error: 'Please enter both username and password.' }, { status: 400 });
    }

    // Always throttle by username; also throttle by trusted client IP when proxy hops > 0.
    const key = body.username.trim().toLowerCase();
    const ipKey = clientIp ? `ip:${clientIp}` : null;
    if ((await isRateLimited(key, now)) || (ipKey && (await isRateLimited(ipKey, now)))) {
      return NextResponse.json({ error: 'Too many sign-in attempts. Try again in 15 minutes.' }, { status: 429 });
    }

    const authenticated = authenticateCredentials(body.username, body.password, (username) => {
      try {
        return findActiveUserAccount(username);
      } catch {
        return undefined;
      }
    });

    if (!authenticated) {
      await recordFailedAttempt(key, now);
      if (ipKey) await recordFailedAttempt(ipKey, now);
      return NextResponse.json({ error: 'Invalid username or password.' }, { status: 401 });
    }

    await clearAttempts(key);
    if (ipKey) await clearAttempts(ipKey);
    const response = NextResponse.json({
      success: true,
      username: authenticated.username,
      role: authenticated.role,
    });
    response.cookies.set(
      SESSION_COOKIE,
      createSession(authenticated.username, Date.now(), authenticated.role, authenticated.account),
      {
        httpOnly: true,
        secure: originBase.startsWith('https://'),
        sameSite: 'strict',
        path: '/',
        maxAge: SESSION_SECONDS,
      }
    );
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    if (error instanceof RequestSizeError) {
      return NextResponse.json({ error: 'Sign-in request is too large.' }, { status: 413 });
    }
    return NextResponse.json(
      {
        error:
          error instanceof SyntaxError
            ? 'Invalid JSON request.'
            : 'Sign-in is unavailable. Check the server authentication configuration.',
      },
      { status: error instanceof SyntaxError ? 400 : 503 }
    );
  }
}, true);
