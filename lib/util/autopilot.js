export const EXAM_SIZE = 50;
export const MIN_EXAM_SIZE = 10;
export const MAX_ROUNDS = 2;
/** The highest limit that a run can have */
export const MAX_CALLS = 1_000_000;

/** The most requests that choosing models sends, unless one has to be repeated */
export const MAX_PICK_CALLS = 30;

/** The limit of a run with files, unless a person sets another one, and the lowest that gets anything done */
export const FILE_CALLS = 5000;
export const MIN_FILE_CALLS = 500;

/** What a person can ask to be found on the web */
export const MAX_TOPIC = 300;
export const MAX_PAGES = 50;
export const DEFAULT_PAGES = 20;
/** The queries, and a look at the pages of both sources, of which up to half do not fit */
export const lowestSearchLimit = maxPages => MIN_FILE_CALLS + 2 + 4 * maxPages;

const ANSWER_CALLS = 2;
/** A guess: two judges, and one dataset in two is corrected and judged again */
const REVIEW_CALLS = 5;

const MIN_CAUGHT = 0.8;

/** Whether this is no model but lets the server choose one for each request, as "auto" or "openrouter/auto" */
export const isRouter = model => /(^|\/)auto(:|$)/i.test(model?.modelId ?? '');

export const hasPassedExam = ({ planted, caught }) => caught / planted >= MIN_CAUGHT;

/** The most requests that the exam of the judges sends, unless one has to be repeated */
export const examCalls = (datasetCount, judgeCount) =>
  datasetCount < MIN_EXAM_SIZE ? 0 : Math.min(EXAM_SIZE, datasetCount) * (1 + judgeCount);

/** About how many requests it takes to answer questions and judge the answers, and to judge datasets */
export const callsToFinish = ({ questions, datasets }) =>
  questions * (ANSWER_CALLS + REVIEW_CALLS) + datasets * REVIEW_CALLS;

/**
 * What a run costs
 * @param {number} datasetCount
 * @param {number} judgeCount 0 when the autopilot chooses the models
 * @returns {{ min: number, max: number, suggested: number, lowestLimit: number }} requests to the AI; max is without
 *   repeated ones, and a limit below lowestLimit could end the run before the first verdict
 */
export function estimateCalls(datasetCount, judgeCount) {
  const pick = judgeCount === 0 ? MAX_PICK_CALLS : 0;
  judgeCount ||= 2;
  const exam = examCalls(datasetCount, judgeCount) + pick;
  return {
    min: datasetCount * judgeCount,
    max: datasetCount * (judgeCount + MAX_ROUNDS * (1 + judgeCount)) + exam,
    suggested: Math.min(MAX_CALLS, datasetCount * REVIEW_CALLS + 150 + pick),
    lowestLimit: exam + 1
  };
}
