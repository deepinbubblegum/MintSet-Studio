export const EXAM_SIZE = 50;
export const MIN_EXAM_SIZE = 10;
export const MAX_ROUNDS = 2;
/** The highest limit that a run can have */
export const MAX_CALLS = 1_000_000;

const MIN_CAUGHT = 0.8;

export const hasPassedExam = ({ planted, caught }) => caught / planted >= MIN_CAUGHT;

/** The most requests that the exam of the judges sends, unless one has to be repeated */
export const examCalls = (datasetCount, judgeCount) =>
  datasetCount < MIN_EXAM_SIZE ? 0 : Math.min(EXAM_SIZE, datasetCount) * (1 + judgeCount);

/**
 * What a run costs
 * @param {number} datasetCount
 * @param {number} judgeCount
 * @returns {{ min: number, max: number, suggested: number, lowestLimit: number }} requests to the AI; max is without
 *   repeated ones, and a limit below lowestLimit could end the run before the first verdict
 */
export function estimateCalls(datasetCount, judgeCount) {
  const exam = examCalls(datasetCount, judgeCount);
  return {
    min: datasetCount * judgeCount,
    max: datasetCount * (judgeCount + MAX_ROUNDS * (1 + judgeCount)) + exam,
    suggested: Math.min(MAX_CALLS, datasetCount * 5 + 150),
    lowestLimit: exam + 1
  };
}
