import { NextResponse } from 'next/server';
import { getProjectAccess } from '@/lib/auth/access';
import { getTaskUser, HttpError, isInternalSecret, withAuth } from '@/lib/auth/guard';
import { deleteExpiredSessions, getSessionUser } from '@/lib/auth/session';
import { hasAccounts } from '@/lib/auth/setup';

// Routes next to /api/projects/[projectId], not projects
const NOT_PROJECTS = ['migrate', 'unmigrated', 'open-directory', 'delete-directory'];

/** The parts of a path, read the way Next's router does, or null when it cannot be read safely */
function splitPath(path) {
  let segments;
  try {
    segments = path.split('/').map(segment => decodeURIComponent(segment));
  } catch {
    return null;
  }
  // Next matches some routes on the whole decoded path, where an encoded slash would split a segment in two
  return segments[0] !== '' || segments.some(segment => /[\\/]/.test(segment)) ? null : segments;
}

/** Whether a running task may ask the app for a path: only for the API of its own project */
async function taskStatus(taskId, path) {
  const [, api, area, projectId] = splitPath(path) ?? [];
  if (api !== 'api' || area !== 'projects') return 'forbidden';
  try {
    await getTaskUser(taskId, projectId);
    return 'ok';
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return error.status === 409 ? 'stopped' : 'forbidden';
  }
}

/** Whether a logged-in user may open a path */
async function mayOpen(user, path) {
  const segments = splitPath(path);
  if (!segments) return false;

  if (segments[1] === 'admin') return user.role === 'admin';
  const isApi = segments[1] === 'api';
  const [area, projectId, ...rest] = segments.slice(isApi ? 2 : 1);
  if (area !== 'projects' || projectId === undefined) return true;
  if (isApi && rest.length === 0 && NOT_PROJECTS.includes(projectId)) return true;
  return (await getProjectAccess(user.id, projectId)) !== null;
}

/** For middleware, which cannot reach the database, and for the launcher. Answers with one status only. */
export const POST = withAuth({ scope: 'public' }, async request => {
  if (!isInternalSecret(request.headers.get('x-internal-secret'))) throw new HttpError(404, 'Not found');
  const { path, starting, task } = await request.json();
  if (starting) await deleteExpiredSessions();

  // What the caller of middleware claims to be. The secret in the header above is middleware's own
  if (task && isInternalSecret(task.secret)) return NextResponse.json({ status: await taskStatus(task.id, path) });

  const user = await getSessionUser(request);
  let status;
  if (user) status = !task && (await mayOpen(user, path)) ? 'ok' : 'forbidden';
  else status = (await hasAccounts()) ? 'login' : 'setup';
  return NextResponse.json({ status });
});
