import path from 'path';
import { getProjectRoot, readJsonFile, writeJsonFile } from '@/lib/db/base';
import { db } from '@/lib/db/index';
import { hashPassword } from '@/electron/modules/password.cjs';
import { HttpError } from './access';
import { isValidPassword, normalizeUsername } from './validation';

/** @returns {Promise<boolean>} throws when the database cannot be read, which must never look like a first start */
export async function hasAccounts() {
  return (await db.users.findFirst({ select: { id: true } })) !== null;
}

const text = value => (typeof value === 'string' ? value : '');

/** Takes the tokens out of a project's settings file; from now on they live in the member's row. */
async function removeTokens(file) {
  const config = await readJsonFile(file);
  if (!config || !('huggingfaceToken' in config || 'minerUToken' in config)) return;
  const { huggingfaceToken, minerUToken, ...rest } = config;
  await writeJsonFile(file, rest);
}

/**
 * Creates the first administrator, who becomes the owner of everything that is already there.
 * @param {{ username: string, password: string }} input
 * @returns {Promise<object>} the new user; throws 400 for a refused name or password, 409 when an account exists
 */
export async function createFirstAdmin(input) {
  const username = normalizeUsername(input.username);
  if (!username)
    throw new HttpError(
      400,
      'The username needs 3 to 32 characters: a-z, 0-9, ".", "_" or "-", starting with a letter or number'
    );
  if (!isValidPassword(input.password)) throw new HttpError(400, 'The password needs 8 to 128 characters');

  if (await hasAccounts()) throw new HttpError(409, 'An account already exists');

  // Everything slow happens before the transaction, which blocks all other writes
  const passwordHash = await hashPassword(input.password);
  const root = await getProjectRoot();
  const projects = await db.projects.findMany({ select: { id: true, defaultModelConfigId: true } });
  const configFile = projectId => path.join(root, projectId, 'task-config.json');
  const members = await Promise.all(
    projects.map(async ({ id, defaultModelConfigId }) => {
      const config = await readJsonFile(configFile(id));
      return {
        projectId: id,
        defaultModelConfigId,
        huggingfaceToken: text(config?.huggingfaceToken),
        minerUToken: text(config?.minerUToken)
      };
    })
  );

  let user;
  try {
    user = await db.$transaction(
      async tx => {
        // The fixed id lets the primary key pick one winner. It only serves this moment: never check for it elsewhere
        const created = await tx.users.create({
          data: { id: 'first-admin', username, passwordHash, role: 'admin' }
        });
        if ((await tx.users.count()) > 1) throw new HttpError(409, 'An account already exists');
        const userId = created.id;
        await tx.projects.updateMany({ where: { ownerId: null }, data: { ownerId: userId } });
        await tx.projectMembers.createMany({ data: members.map(member => ({ ...member, userId })) });
        await tx.modelConfig.updateMany({ where: { userId: null }, data: { userId } });
        await tx.task.updateMany({ where: { userId: null }, data: { userId } });
        // Unfinished tasks took their key from modelInfo, which is cleared below
        await tx.task.updateMany({ where: { status: 0 }, data: { status: 3, endTime: new Date() } });
        await tx.$executeRaw`UPDATE Task SET modelInfo = json_remove(modelInfo, '$.apiKey', '$.endpoint')
          WHERE json_valid(modelInfo)`;
        await tx.$executeRaw`UPDATE Task SET note = json_remove(note, '$.vsionModel.apiKey', '$.vsionModel.endpoint')
          WHERE json_valid(note)`;
        return created;
      },
      { maxWait: 60000, timeout: 60000 }
    );
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // The loser of a race sees a duplicate id, or a lock that took too long
    if (await hasAccounts()) throw new HttpError(409, 'An account already exists');
    throw error;
  }

  for (const { id } of projects) {
    try {
      await removeTokens(configFile(id));
    } catch (error) {
      console.error(`Could not remove the tokens from the settings of project ${id}:`, String(error));
    }
  }
  return user;
}
