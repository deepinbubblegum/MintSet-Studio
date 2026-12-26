import { NextResponse } from 'next/server';
import { createUser, USER_FIELDS } from '@/lib/auth/accounts';
import { withAuth } from '@/lib/auth/guard';
import { db } from '@/lib/db/index';

export const GET = withAuth({ scope: 'admin' }, async () =>
  NextResponse.json(await db.users.findMany({ select: USER_FIELDS, orderBy: { username: 'asc' } }))
);

export const POST = withAuth({ scope: 'admin' }, async request => {
  const { username, password, role } = (await request.json().catch(() => null)) ?? {};
  return NextResponse.json(await createUser({ username, password, role }), { status: 201 });
});
