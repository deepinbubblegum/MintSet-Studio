import { getChunkOfQuestion } from '@/lib/db/questions';

const DISTILLED = 'Distilled Content';

/**
 * The text that a dataset was made from
 * @param {string} projectId
 * @param {{ chunkName: string, chunkContent: string, questionId: string }} dataset
 * @returns {Promise<string>} '' for a distilled or imported one, and when its block is gone
 */
export async function getSourceText(projectId, { chunkName, chunkContent, questionId }) {
  if (chunkName === DISTILLED) return '';
  if (chunkContent) return chunkContent;
  const chunk = questionId && (await getChunkOfQuestion(projectId, questionId));
  return chunk && chunk.name !== DISTILLED ? chunk.content : '';
}
