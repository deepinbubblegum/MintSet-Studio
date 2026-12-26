import path from 'path';
import { HttpError } from '@/lib/auth/access';
import { getProjectPath } from '@/lib/db/base';

/**
 * The path of a file in a project's folder. Every file name that came from outside goes through here,
 * also when it was read back from the database.
 * @param {string} projectId
 * @param {string} folder below the project's folder, never from a request
 * @param {string} name a plain file name on every system; anything else throws 400
 * @returns {Promise<string>}
 */
export async function projectFile(projectId, folder, name) {
  const isPlain =
    typeof name === 'string' &&
    !['', '.', '..'].includes(name) &&
    !name.includes('\0') &&
    [path.posix, path.win32].every(({ basename }) => basename(name) === name);
  if (!isPlain) throw new HttpError(400, 'Invalid file name');
  return path.join(await getProjectPath(projectId), folder, name);
}
