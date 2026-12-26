import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { loginLimiter } from '@/lib/auth/rate-limit';
import { createFirstAdmin } from '@/lib/auth/setup';

function isSetupToken(value) {
  const expected = Buffer.from(process.env.SETUP_TOKEN || '');
  const given = Buffer.from(typeof value === 'string' ? value : '');
  return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
}

/** Creates the first administrator. The launcher uses it as well. */
export const POST = withAuth({ scope: 'public' }, async request => {
  const { token, username, password } = (await request.json().catch(() => null)) ?? {};
  const ip = request.headers.get('x-client-ip');
  if (!loginLimiter.attempt(username, ip)) throw new HttpError(429, 'Too many attempts, try again later');
  if (!isSetupToken(token)) throw new HttpError(403, 'Wrong setup token');
  loginLimiter.success(username, ip);

  const user = await createFirstAdmin({ username, password });
  return NextResponse.json({ username: user.username }, { status: 201 });
});
