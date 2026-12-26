import { NextResponse } from 'next/server';
import { verifyPassword } from '@/electron/modules/password.cjs';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { loginLimiter } from '@/lib/auth/rate-limit';
import { createSession, deleteExpiredSessions, sessionCookie } from '@/lib/auth/session';
import { isValidPassword, normalizeUsername } from '@/lib/auth/validation';
import { db } from '@/lib/db/index';

export const POST = withAuth({ scope: 'public' }, async request => {
  const { username, password } = (await request.json().catch(() => null)) ?? {};
  const ip = request.headers.get('x-client-ip');
  // Before any slow work, so that parallel guesses count too
  if (!loginLimiter.attempt(username, ip)) throw new HttpError(429, 'Too many attempts, try again later');

  // The same answer in every case, so it does not tell which part was wrong
  const wrong = () => new HttpError(401, 'Wrong username or password');
  if (!isValidPassword(password)) throw wrong();
  const name = normalizeUsername(username);
  const user = name && (await db.users.findUnique({ where: { username: name } }));
  if (!(await verifyPassword(password, user?.passwordHash ?? null))) throw wrong();

  const token = await db.$transaction(async tx => {
    // Checking the password took a moment, in which it may have changed or the account been closed.
    // An update, so that no such change can come between this and the new session
    const { id, passwordHash } = user;
    const { count } = await tx.users.updateMany({
      where: { id, passwordHash, disabled: false },
      data: { passwordHash }
    });
    if (count === 0) throw wrong();
    return createSession(id, tx);
  });
  loginLimiter.success(username, ip);
  await deleteExpiredSessions();
  const { id, role } = user;
  return NextResponse.json(
    { id, username: user.username, role },
    { headers: { 'set-cookie': sessionCookie(request, token) } }
  );
});
