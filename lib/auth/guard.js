import { NextResponse } from 'next/server';
import { assertInProject, getProjectAccess, HttpError } from './access';
import { getSessionUser } from './session';

export { HttpError };

const SCOPES = ['public', 'user', 'project', 'owner', 'admin'];

/** Every value at a path such as "id" or "updates[].id"; an array counts as its items at each step. */
function valuesAt(body, path) {
  return path.split('.').reduce((values, step) => {
    const key = step.replace('[]', '');
    return (key ? values.map(value => value?.[key]) : values).flat();
  }, [body].flat());
}

async function readJson(request) {
  // A clone, so that the handler can still read the body
  const text = await request.clone().text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

async function assertIds({ params: inParams = {}, query = {}, body = {} }, request, params, projectId, userId) {
  const check = async (fields, read) => {
    for (const [field, model] of Object.entries(fields)) {
      const ids = read(field).filter(id => id !== undefined && id !== null && id !== '');
      await assertInProject(projectId, model, ids, userId);
    }
  };
  await check(inParams, field => [params[field]].flat());
  const { searchParams } = new URL(request.url);
  await check(query, field => searchParams.getAll(field));
  if (Object.keys(body).length > 0) {
    const json = await readJson(request);
    await check(body, field => valuesAt(json, field));
  }
}

/**
 * Wraps a route handler with its own access check, whatever middleware decided before it.
 * @param {object} options
 * @param {'public'|'user'|'project'|'owner'|'admin'} options.scope all but "public" need a session;
 *   "project" and "owner" read the project from params.projectId
 * @param {{ params?: object, query?: object, body?: object }} [options.ids] fields that hold ids of rows in
 *   the project, as { field: Prisma model }. A field in the body can be nested: "updates[].id"
 * @param {(request: Request, context: { params: object, user?: object, projectId?: string, isOwner?: boolean })
 *   => Promise<Response>} handler
 */
export function withAuth({ scope, ids }, handler) {
  const hasProject = scope === 'project' || scope === 'owner';
  // A typing mistake must not leave a route open
  if (!SCOPES.includes(scope)) throw new Error(`Unknown scope: ${scope}`);
  if (ids && !hasProject) throw new Error(`Scope "${scope}" has no project to check ids against`);

  return async (request, { params = {} } = {}) => {
    try {
      if (scope === 'public') return await handler(request, { params });

      const user = await getSessionUser(request);
      if (!user) throw new HttpError(401, 'Not logged in');
      if (scope === 'admin' && user.role !== 'admin') throw new HttpError(404, 'Not found');
      if (!hasProject) return await handler(request, { params, user });

      const { projectId } = params;
      const access = await getProjectAccess(user.id, projectId);
      const isOwner = access === 'owner';
      if (!access || (scope === 'owner' && !isOwner)) throw new HttpError(404, 'Not found');
      if (ids) await assertIds(ids, request, params, projectId, user.id);
      return await handler(request, { params, user, projectId, isOwner });
    } catch (error) {
      if (error instanceof HttpError) return NextResponse.json({ error: error.message }, { status: error.status });
      throw error;
    }
  };
}
