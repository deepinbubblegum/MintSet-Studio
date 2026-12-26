import { db } from '@/lib/db/index';

/**
 * The question that a blind test is at. Questions that were deleted meanwhile are skipped.
 * @param {{ projectId: string, detail: string }} task
 * @param {number} [from] the index to look from, instead of where the test is
 * @returns {Promise<{ index: number, total: number, question: object|null }>} no question when none is left
 */
export async function findBlindTestQuestion({ projectId, detail }, from) {
  const { evalDatasetIds = [], currentIndex = 0 } = JSON.parse(detail || '{}');
  const total = evalDatasetIds.length;
  for (let index = from ?? currentIndex; index < total; index++) {
    const question = await db.evalDatasets.findUnique({ where: { id: evalDatasetIds[index], projectId } });
    if (question) return { index, total, question };
  }
  return { index: total, total, question: null };
}
