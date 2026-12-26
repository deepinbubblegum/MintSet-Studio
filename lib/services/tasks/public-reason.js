import { getProjectRoot } from '@/lib/db/base';

/** What went wrong, for everybody in the project: without the place where the server keeps its files */
export async function publicReason(error) {
  const plain = text => text.replace(/\\+/g, '/').toLowerCase();
  const message = String(error?.message ?? error);
  const hasPath = error?.path || plain(message).includes(plain(await getProjectRoot()));
  return hasPath ? 'the file is missing or cannot be used' : message;
}
