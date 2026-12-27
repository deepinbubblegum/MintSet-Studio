import { getDatasetsById } from '@/lib/db/datasets';
import { getPlantedErrorPrompt } from '@/lib/llm/prompts/plantedError';
import { getSourceText } from '@/lib/services/datasets/source';
import { TaskStoppedError } from '@/lib/services/task-context';
import { processInParallel } from '@/lib/util/async';
import { askForJson, judge } from './review';

const EXAM_SIZE = 50;
const MIN_EXAM_SIZE = 10;
const MIN_CAUGHT = 0.8;

/** The most requests that an exam sends, unless one has to be repeated */
export const examCalls = (datasetCount, judgeCount) =>
  datasetCount < MIN_EXAM_SIZE ? 0 : Math.min(EXAM_SIZE, datasetCount) * (1 + judgeCount);

export const hasPassedExam = ({ planted, caught }) => caught / planted >= MIN_CAUGHT;

/**
 * Lets the writer plant an error in some answers, and counts how many the judges notice.
 * The wrong answers are only in memory: never save one.
 * @param {object} options
 * @param {object[]} options.datasets what to choose from: id, answer and answerType
 * @param {object} options.writer model with its key
 * @param {object[]} options.judges
 * @param {string} options.language
 * @param {string} options.projectId
 * @param {number} options.concurrency
 * @returns {Promise<{ planted: number, caught: number } | { isSkipped: true }>} skipped when there are too few answers
 */
export async function examineJudges({ datasets, writer, judges, language, projectId, concurrency }) {
  // A label or JSON with an error would often be broken, which is too easy to notice
  const left = datasets.filter(({ answer, answerType }) => answer.trim() && (!answerType || answerType === 'text'));
  if (left.length < MIN_EXAM_SIZE) return { isSkipped: true };
  const chosen = Array.from(
    { length: Math.min(EXAM_SIZE, left.length) },
    () => left.splice(Math.floor(Math.random() * left.length), 1)[0]
  );

  let planted = 0;
  let caught = 0;
  let lastError;
  const examine = async ({ id }) => {
    try {
      const dataset = await getDatasetsById(id);
      if (!dataset) return;
      const prompt = await getPlantedErrorPrompt(language, dataset, projectId);
      const { answer } = await askForJson(writer, prompt, json => typeof json?.answer === 'string');
      if (!answer.trim() || answer.trim() === dataset.answer.trim()) return;
      const source = await getSourceText(projectId, dataset);
      const { question } = dataset;
      const { isPassed } = await judge({ dataset: { question, answer }, source, judges, language, projectId });
      planted++;
      if (!isPassed) caught++;
    } catch (error) {
      if (error instanceof TaskStoppedError) throw error;
      lastError = error;
    }
  };
  await processInParallel(chosen, examine, concurrency);

  if (planted >= MIN_EXAM_SIZE) return { planted, caught };
  if (lastError) throw lastError;
  return { isSkipped: true };
}
