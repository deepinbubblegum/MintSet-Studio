import { NextResponse } from 'next/server';
import { addMember, removeMember } from '@/lib/auth/accounts';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { normalizeUsername } from '@/lib/auth/validation';
import { db } from '@/lib/db/index';

/** The people that a project is shared with, without its owner */
export const GET = withAuth({ scope: 'owner' }, async (request, { projectId, user }) => {
  const members = await db.projectMembers.findMany({
    where: { projectId, userId: { not: user.id } },
    select: { user: { select: { username: true } } },
    orderBy: { user: { username: 'asc' } }
  });
  return NextResponse.json(members.map(({ user: { username } }) => ({ username })));
});

export const POST = withAuth({ scope: 'owner' }, async (request, { projectId }) => {
  const { username } = (await request.json().catch(() => null)) ?? {};
  return NextResponse.json(await addMember(projectId, username), { status: 201 });
});

/** The owner removes anybody else, a member only themselves */
export const DELETE = withAuth({ scope: 'project' }, async (request, { projectId, user, isOwner }) => {
  const { username } = (await request.json().catch(() => null)) ?? {};
  const name = normalizeUsername(username);
  // Before looking the name up, so that members cannot find out who has an account
  if (!isOwner && name !== user.username) throw new HttpError(404, 'Not found');
  const target = name && (await db.users.findUnique({ where: { username: name }, select: { id: true } }));
  if (!target) throw new HttpError(404, 'Not a member');
  await removeMember(projectId, target.id);
  return NextResponse.json({ success: true });
});
