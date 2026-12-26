import { db } from '@/lib/db/index';

/** An error that withAuth turns into a JSON answer. */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message shown to the caller
   * @param {string[]} [missingIds] ids from the request that are not in the project, shown to the caller
   */
  constructor(status, message, missingIds) {
    super(message);
    this.status = status;
    this.missingIds = missingIds;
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
 * Runs work in a transaction during which nobody can remove the person from the project, for saving what a removal
 * deletes. Throws 404 when they are no member (any more); the owner is one too.
 * @param {{ projectId: string, userId: string }} person
 * @param {(tx: object) => Promise<any>} work
 */
export async function asMember({ projectId, userId }, work) {
  // Prisma ignores a condition that is undefined
  if (![projectId, userId].every(isId)) throw new HttpError(404, 'Not found');
  return db.$transaction(async tx => {
    // An update, because it makes a removal wait where reading the row would not
    const { count } = await tx.projectMembers.updateMany({ where: { projectId, userId }, data: { userId } });
    if (count === 0) throw new HttpError(404, 'Not found');
    return work(tx);
  });
}

/** The condition for the projects that a person can open, their own and those shared with them. */
export const openTo = userId => ({ OR: [{ ownerId: userId }, { ProjectMembers: { some: { userId } } }] });

/**
 * Throws 404 unless every id is a row of this project. The error names the other ids, whether they are
 * deleted or in another project, so that the screens can drop them from a selection.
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

  const missing = [];
  // SQLite limits the values in one query
  for (let i = 0; i < wanted.length; i += 500) {
    const batch = wanted.slice(i, i + 500);
    const rows = await db[model].findMany({ where: { ...where, id: { in: batch } }, select: { id: true } });
    const found = new Set(rows.map(({ id }) => id));
    missing.push(...batch.filter(id => !found.has(id)));
  }
  if (missing.length > 0) throw new HttpError(404, 'Not found', missing);
}
