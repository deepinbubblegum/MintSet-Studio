import { db } from '@/lib/db/index';

/** An error that withAuth turns into a JSON answer. */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message shown to the caller
   */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const isId = value => typeof value === 'string' && value !== '';

/**
 * @param {string} userId
 * @param {string} projectId
 * @returns {Promise<'owner'|'member'|null>} null also for a disabled account
 */
export async function getProjectAccess(userId, projectId) {
  // Prisma ignores a condition that is undefined
  if (!isId(userId) || !isId(projectId)) return null;
  const [user, project] = await Promise.all([
    db.users.findUnique({ where: { id: userId }, select: { disabled: true } }),
    db.projects.findUnique({
      where: { id: projectId },
      select: { ownerId: true, ProjectMembers: { where: { userId }, select: { userId: true } } }
    })
  ]);
  if (!user || user.disabled || !project) return null;
  if (project.ownerId === userId) return 'owner';
  return project.ProjectMembers.length > 0 ? 'member' : null;
}

/**
 * Throws 404 unless every id is a row of this project.
 * @param {string} projectId
 * @param {string} model a Prisma model name, such as "chunks"
 * @param {unknown} ids one id or an array, straight from the request
 * @param {string} [userId] required for "modelConfig", whose rows belong to one person
 */
export async function assertInProject(projectId, model, ids, userId) {
  const wanted = [...new Set([ids].flat())];
  const where = { projectId };
  if (model === 'modelConfig') where.userId = userId;
  // An object in place of an id would become a Prisma filter, and undefined would mean "any"
  if (![...Object.values(where), ...wanted].every(isId)) throw new HttpError(404, 'Not found');

  // SQLite limits the values in one query
  for (let i = 0; i < wanted.length; i += 500) {
    const batch = wanted.slice(i, i + 500);
    if ((await db[model].count({ where: { ...where, id: { in: batch } } })) !== batch.length)
      throw new HttpError(404, 'Not found');
  }
}
