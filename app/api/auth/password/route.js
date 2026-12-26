import { NextResponse } from 'next/server';
import { hashPassword, verifyPassword } from '@/electron/modules/password.cjs';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { loginLimiter } from '@/lib/auth/rate-limit';
import { rotateSession } from '@/lib/auth/session';
import { isValidPassword } from '@/lib/auth/validation';
import { db } from '@/lib/db/index';

/** Changes the caller's own password and logs out their other browsers. */
export const POST = withAuth({ scope: 'user' }, async (request, { user: { id, username } }) => {
  const { currentPassword, newPassword } = (await request.json().catch(() => null)) ?? {};
  if (!isValidPassword(newPassword)) throw new HttpError(400, 'The password needs 8 to 128 characters');

  const ip = request.headers.get('x-client-ip');
  if (!loginLimiter.attempt(username, ip)) throw new HttpError(429, 'Too many attempts, try again later');
  // Not 401, which means that the session ended
  const wrong = () => new HttpError(403, 'Wrong current password');
  if (!isValidPassword(currentPassword)) throw wrong();
  const { passwordHash: oldHash } = await db.users.findUnique({ where: { id }, select: { passwordHash: true } });
  if (!(await verifyPassword(currentPassword, oldHash))) throw wrong();
  loginLimiter.success(username, ip);

  const passwordHash = await hashPassword(newPassword);
  const cookie = await db.$transaction(async tx => {
    // Only over the password that was checked: an administrator may have set another one meanwhile
    const { count } = await tx.users.updateMany({
      where: { id, passwordHash: oldHash, disabled: false },
      data: { passwordHash }
    });
    if (count === 0) throw wrong();
    return rotateSession(id, request, tx);
  });
  return NextResponse.json({ success: true }, { headers: { 'set-cookie': cookie } });
});
