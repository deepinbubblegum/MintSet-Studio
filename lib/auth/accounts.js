import { db } from '@/lib/db/index';
import { hashPassword } from '@/electron/modules/password.cjs';
import { abortDirect, abortTasks, stopTasks, usesOfModel } from '@/lib/services/task-context';
import { HttpError } from './access';
import { isValidPassword, normalizeUsername } from './validation';

/** What administrators see of an account, as a Prisma "select". Never the password hash */
export const USER_FIELDS = { id: true, username: true, role: true, disabled: true, createAt: true };

const isId = value => typeof value === 'string' && value !== '';

export function assertPassword(password) {
  if (!isValidPassword(password)) throw new HttpError(400, 'The password needs 8 to 128 characters');
}

/**
 * Checks the name and the password of a new account; throws 400.
 * @returns {string} the username as it is stored
 */
export function checkNewAccount({ username, password }) {
  const name = normalizeUsername(username);
  if (!name)
    throw new HttpError(
      400,
      'The username needs 3 to 32 characters: a-z, 0-9, ".", "_" or "-", starting with a letter or number'
    );
  assertPassword(password);
  return name;
}

/**
 * @param {{ username: string, password: string, role?: 'user'|'admin' }} input
 * @returns {Promise<object>} the account with USER_FIELDS; throws 400 for refused input, 409 when the name is taken
 */
export async function createUser({ username, password, role = 'user' }) {
  const name = checkNewAccount({ username, password });
  if (!['user', 'admin'].includes(role)) throw new HttpError(400, 'The role must be "user" or "admin"');
  const passwordHash = await hashPassword(password);
  try {
    return await db.users.create({ data: { username: name, passwordHash, role }, select: USER_FIELDS });
  } catch (error) {
    if (error.code === 'P2002') throw new HttpError(409, 'This username is taken');
    throw error;
  }
}

/** Stops what a person runs in a project, and whatever uses their models there, then deletes these models */
async function clearWork(tx, person) {
  const models = await tx.modelConfig.findMany({ where: person, select: { id: true } });
  const { projectId, userId } = person;
  const OR = [{ userId }, ...models.flatMap(({ id }) => usesOfModel(id))];
  // First, because deleting a model clears the modelConfigId of its tasks
  const stopped = await stopTasks(tx, { projectId, OR });
  await tx.modelConfig.deleteMany({ where: person });
  return stopped;
}

/**
 * Shares a project with a person.
 * @returns {Promise<{ username: string }>} throws 400 when there is no open account with this name, which does not
 *   tell a closed one from none at all, and 409 when the person has access already
 */
export async function addMember(projectId, username) {
  const name = normalizeUsername(username);
  const user = name && (await db.users.findUnique({ where: { username: name } }));
  if (!user || user.disabled) throw new HttpError(400, 'There is no active account with this username');
  const person = { projectId, userId: user.id };
  try {
    const stopped = await db.$transaction(async tx => {
      await tx.projectMembers.create({ data: person });
      // A request that was on its way when the person was removed can have saved a model or a task after that
      return clearWork(tx, person);
    });
    abortTasks(stopped);
  } catch (error) {
    if (error.code === 'P2002') throw new HttpError(409, 'This person already has access');
    // The project was deleted meanwhile
    if (error.code === 'P2003') throw new HttpError(404, 'Not found');
    throw error;
  }
  return { username: name };
}

/**
 * Ends the access of a member: their work in the project stops, and their models, keys and tokens there are deleted.
 * Throws 409 for the owner and 404 for people who are no members.
 */
export async function removeMember(projectId, userId) {
  // Prisma ignores a condition that is undefined
  if (![projectId, userId].every(isId)) throw new HttpError(404, 'Not found');
  const person = { projectId, userId };
  if (await db.projects.count({ where: { id: projectId, ownerId: userId } }))
    throw new HttpError(409, 'The owner cannot leave the project');
  const stopped = await db.$transaction(async tx => {
    const { count } = await tx.projectMembers.deleteMany({ where: person });
    if (count === 0) throw new HttpError(404, 'Not a member');
    return clearWork(tx, person);
  });
  abortTasks(stopped);
  abortDirect(person);
}

/**
 * Closes an account, which ends its sessions and its work in every project, or opens it again. Its models, keys and
 * memberships stay. Throws 404 for an unknown id and 409 for the last active administrator.
 */
export async function setUserDisabled(userId, disabled) {
  if (!isId(userId)) throw new HttpError(404, 'Not found');
  if (!disabled) {
    const { count } = await db.users.updateMany({ where: { id: userId }, data: { disabled: false } });
    if (count === 0) throw new HttpError(404, 'Not found');
    return;
  }
  const stopped = await db.$transaction(async tx => {
    // Counts in the same statement, so that two administrators cannot close each other's account at once
    const count = await tx.$executeRaw`UPDATE Users SET disabled = 1 WHERE id = ${userId} AND (
      role <> 'admin' OR disabled = 1 OR (SELECT COUNT(*) FROM Users WHERE role = 'admin' AND disabled = 0) > 1)`;
    if (count === 0) {
      if (await tx.users.count({ where: { id: userId } }))
        throw new HttpError(409, 'The last active administrator cannot be disabled');
      throw new HttpError(404, 'Not found');
    }
    const ids = await stopTasks(tx, { userId });
    await tx.sessions.deleteMany({ where: { userId } });
    return ids;
  });
  abortTasks(stopped);
  abortDirect({ userId });
}
