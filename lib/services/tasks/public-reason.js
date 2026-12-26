import { getProjectRoot } from '@/lib/db/base';

/** What went wrong, for everybody in the project: without the place where the server keeps its files */
export async function publicReason(error) {
  const plain = text => text.replace(/\\+/g, '/').toLowerCase();
  const message = String(error?.message ?? error);
  const hasPath = error?.path || plain(message).includes(plain(await getProjectRoot()));
  return hasPath ? 'the file is missing or cannot be used' : message;
}

/** The end of the note of a task, which the task list shows. A few reasons, as many rows often fail for the same one */
export const errorSummary = reasons => (reasons.size ? `, errors: ${[...reasons].slice(0, 3).join(' | ')}` : '');
