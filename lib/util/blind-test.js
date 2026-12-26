/**
 * @param {number} status of the test; only 1 means that every question got a vote
 * @returns {'A'|'B'|null} null for a tie, and for a test that has not run to its end
 */
export function winnerOf(status, modelAScore, modelBScore) {
  if (status !== 1 || modelAScore === modelBScore) return null;
  return modelAScore > modelBScore ? 'A' : 'B';
}

/** Whether a finished answer can be voted on. One that broke off keeps its first part, but has failed. */
export const hasAnswer = answer => Boolean(answer && !answer.failed && answer.fullContent.trim());
