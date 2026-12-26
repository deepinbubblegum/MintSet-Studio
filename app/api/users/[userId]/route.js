import { NextResponse } from 'next/server';
import { resetPassword } from '@/electron/modules/password.cjs';
import { assertPassword, setUserDisabled, USER_FIELDS } from '@/lib/auth/accounts';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { db } from '@/lib/db/index';

/** Closes or opens an account, or sets a new password for someone else, which logs them out everywhere */
export const PATCH = withAuth({ scope: 'admin' }, async (request, { params: { userId }, user }) => {
  const { disabled, password } = (await request.json().catch(() => null)) ?? {};
  // One at a time, so that a refused change never leaves the other one behind
  if ((disabled === undefined) === (password === undefined))
    throw new HttpError(400, 'Send either "disabled" or "password"');

  if (password === undefined) {
    if (typeof disabled !== 'boolean') throw new HttpError(400, '"disabled" must be true or false');
    await setUserDisabled(userId, disabled);
  } else {
    // That needs the current password, which a stolen session does not have
    if (userId === user.id) throw new HttpError(400, 'Change your own password in the account menu');
    assertPassword(password);
    if (!(await db.users.count({ where: { id: userId } }))) throw new HttpError(404, 'Not found');
    await resetPassword(db, userId, password);
  }
  return NextResponse.json(await db.users.findUnique({ where: { id: userId }, select: USER_FIELDS }));
});
