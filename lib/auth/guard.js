import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { assertInProject, getProjectAccess, HttpError } from './access';
import { getSessionUser } from './session';
import { db } from '@/lib/db/index';
import { loadModel } from '@/lib/services/model-access';
import { assertActive, runForUser, runInTask, TaskStoppedError } from '@/lib/services/task-context';

export { HttpError };

const SCOPES = ['public', 'user', 'project', 'owner', 'admin'];

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The ids at a path such as "id" or "updates[].id". Absent, null and empty values give none.
 * Throws 400 when the body has another shape than declared, which could carry ids past the check.
 */
function idsAt(value, steps) {
  if (value === undefined || value === null || value === '') return [];
  const refuse = () => {
    throw new HttpError(400, 'Invalid request body');
  };
  const [step, ...rest] = steps;
  if (step === undefined) {
    const ids = [value].flat();
    return ids.every(id => typeof id === 'string') ? ids : refuse();
  }
  if (step === '[]') {
    if (!Array.isArray(value) || value.some(item => item === null || item === '')) refuse();
    return value.flatMap(item => idsAt(item, rest));
  }
  return isObject(value) ? idsAt(value[step], rest) : refuse();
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
    await check(body, field => idsAt(json, field.match(/\[\]|[^.[\]]+/g)));
  }
}

/** Whether this is the secret that only the app itself knows, compared in constant time */
export function isInternalSecret(secret) {
  const expected = Buffer.from(process.env.INTERNAL_AUTH_SECRET || '');
  const given = Buffer.from(secret || '');
  return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
}

/** Throws 409 once the task may not go on, and stops it then */
async function assertTaskActive() {
  try {
    await assertActive();
  } catch (error) {
    throw error instanceof TaskStoppedError ? new HttpError(409, error.message) : error;
  }
}

/**
 * The person that a request of a running task to the app itself is made for. Only after isInternalSecret.
 * Throws 404 when the task is of another project, and 409 when it has ended or may not go on.
 * @param {string} taskId
 * @param {string} [projectId] the project in the address
 * @returns {Promise<{ id: string, username: string, role: string }>}
 */
export async function getTaskUser(taskId, projectId) {
  const task = await db.task.findUnique({ where: { id: taskId } });
  if (task && task.projectId !== projectId) throw new HttpError(404, 'Not found');
  await runInTask(taskId, assertTaskActive);
  return db.users.findUniqueOrThrow({ where: { id: task.userId }, select: { id: true, username: true, role: true } });
}

/**
 * Wraps a route handler with its own access check, whatever middleware decided before it.
 * @param {object} options
 * @param {'public'|'user'|'project'|'owner'|'admin'} options.scope all but "public" need a session;
 *   "project" and "owner" read the project from params.projectId.
 *   Only "project" also takes a request that a running task sends through internalApi
 * @param {{ params?: object, query?: object, body?: object }} [options.ids] fields that hold ids of rows in
 *   the project, as { field: Prisma model }. A field in the body can be nested: "updates[].id".
 *   Absent, null and empty ids are skipped, so the handler must itself require every id it uses
 * @param {true} [options.model] for handlers that always ask the AI: loads the caller's own model that
 *   modelConfigId in the body names, key included, or answers 400. Nothing else in the body describes a model
 * @param {(request: Request, context: { params: object, user?: object, projectId?: string, isOwner?: boolean,
 *   model?: object }) => Promise<Response>} handler
 */
export function withAuth({ scope, ids, model: needsModel }, handler) {
  const hasProject = scope === 'project' || scope === 'owner';
  // A typing mistake must not leave a route open
  if (!SCOPES.includes(scope)) throw new Error(`Unknown scope: ${scope}`);
  if ((ids || needsModel) && !hasProject) throw new Error(`Scope "${scope}" has no project to check ids against`);

  return async (request, { params: pendingParams } = {}) => {
    try {
      const params = (await pendingParams) ?? {};
      // Also here, because Next can skip middleware. Reading the headers tells `next build`, which
      // runs GET handlers without a secret, not to store this answer
      if (!process.env.INTERNAL_AUTH_SECRET && request.headers)
        throw new HttpError(503, 'The app was not started correctly');
      const taskId = request.headers?.get('x-internal-task') ?? null;
      const isTask = taskId !== null && isInternalSecret(request.headers.get('x-internal-secret'));
      if (isTask && scope !== 'project') throw new HttpError(404, 'Not found');
      if (scope === 'public') return await handler(request, { params });

      const user = isTask ? await getTaskUser(taskId, params.projectId) : await getSessionUser(request);
      if (!user) throw new HttpError(401, 'Not logged in');
      // Nobody but the app sends this header, so someone is trying it out
      if (taskId !== null && !isTask) throw new HttpError(404, 'Not found');
      if (scope === 'admin' && user.role !== 'admin') throw new HttpError(404, 'Not found');
      if (!hasProject) return await handler(request, { params, user });

      const { projectId } = params;
      const access = await getProjectAccess(user.id, projectId);
      const isOwner = access === 'owner';
      if (!access || (scope === 'owner' && !isOwner)) throw new HttpError(404, 'Not found');
      if (ids) await assertIds(ids, request, params, projectId, user.id);
      // Every request to the AI is checked for this person, unless it belongs to a task
      const run = context => {
        const handle = () => handler(request, { params, user, projectId, isOwner, ...context });
        if (!isTask) return runForUser({ userId: user.id, projectId }, handle);
        return runInTask(taskId, async () => {
          const response = await handle();
          // Many handlers turn every error into a 500, also the one of a stop
          await assertTaskActive();
          return response;
        });
      };
      if (!needsModel) return await run();
      const modelConfigId = (await readJson(request))?.modelConfigId;
      const model = await loadModel({ projectId, userId: user.id, modelConfigId });
      return await run({ model });
    } catch (error) {
      if (error instanceof HttpError) {
        const { message, status, missingIds } = error;
        return NextResponse.json({ error: message, missingIds }, { status });
      }
      throw error;
    }
  };
}
