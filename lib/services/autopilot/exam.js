import { getDatasetsById } from '@/lib/db/datasets';
import { getPlantedErrorPrompt } from '@/lib/llm/prompts/plantedError';
import { getSourceText } from '@/lib/services/datasets/source';
import { TaskStoppedError } from '@/lib/services/task-context';
import { processInParallel } from '@/lib/util/async';
import { EXAM_SIZE, MIN_EXAM_SIZE } from '@/lib/util/autopilot';
import { askForJson, judge } from './review';

/**
 * Lets the writer plant an error in some answers, and counts how many the judges notice.
 * The wrong answers are only in memory: never save one.
 * @param {object} options
 * @param {object[]} options.datasets what to choose from: id, answer, answerType and isTemplate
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
  let failed = 0;
  let lastError;
  const examine = async ({ id, isTemplate }) => {
    try {
      const dataset = await getDatasetsById(id);
      if (!dataset) return;
      const prompt = await getPlantedErrorPrompt(language, dataset, projectId);
      const { answer } = await askForJson(writer, prompt, json => typeof json?.answer === 'string');
      if (!answer.trim() || answer.trim() === dataset.answer.trim()) return;
      const source = await getSourceText(projectId, dataset);
      const { question } = dataset;
      // Without the thought: it leads to the right answer, which would tell them that this one is wrong
      const options = { dataset: { question, answer, cot: '' }, isTemplate, source, judges, language, projectId };
      const { isPassed } = await judge(options);
      planted++;
      if (!isPassed) caught++;
    } catch (error) {
      if (error instanceof TaskStoppedError) throw error;
      failed++;
      lastError = error;
    }
  };
  await processInParallel(chosen, examine, concurrency);

  // One that a content filter refuses must not stop the run of a small project
  if (planted * 2 >= MIN_EXAM_SIZE) return { planted, caught };
  if (failed * 2 > chosen.length) throw lastError;
  return { isSkipped: true };
}
