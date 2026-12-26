import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { getProjectAccess } from '@/lib/auth/access';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { deleteExpiredSessions, getSessionUser } from '@/lib/auth/session';
import { hasAccounts } from '@/lib/auth/setup';

// Routes next to /api/projects/[projectId], not projects
const NOT_PROJECTS = ['migrate', 'unmigrated', 'open-directory', 'delete-directory'];

function isInternal(request) {
  const expected = Buffer.from(process.env.INTERNAL_AUTH_SECRET || '');
  const given = Buffer.from(request.headers.get('x-internal-secret') || '');
  return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
}

/** Whether a logged-in user may open a path. Reads it the way Next's router does. */
async function mayOpen(user, path) {
  let segments;
  try {
    segments = path.split('/').map(segment => decodeURIComponent(segment));
  } catch {
    return false;
  }
  // Next matches some routes on the whole decoded path, where an encoded slash would split a segment in two
  if (segments[0] !== '' || segments.some(segment => /[\\/]/.test(segment))) return false;

  if (segments[1] === 'admin') return user.role === 'admin';
  const isApi = segments[1] === 'api';
  const [area, projectId, ...rest] = segments.slice(isApi ? 2 : 1);
  if (area !== 'projects' || projectId === undefined) return true;
  if (isApi && rest.length === 0 && NOT_PROJECTS.includes(projectId)) return true;
  return (await getProjectAccess(user.id, projectId)) !== null;
}

/** For middleware, which cannot reach the database, and for the launcher. Answers with one status only. */
export const POST = withAuth({ scope: 'public' }, async request => {
  if (!isInternal(request)) throw new HttpError(404, 'Not found');
  const { path, starting } = await request.json();
  if (starting) await deleteExpiredSessions();

  const user = await getSessionUser(request);
  let status;
  if (user) status = (await mayOpen(user, path)) ? 'ok' : 'forbidden';
  else status = (await hasAccounts()) ? 'login' : 'setup';
  return NextResponse.json({ status });
});
