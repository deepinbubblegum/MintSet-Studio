import { extractJsonFromLLMOutput } from '@/lib/llm/common/util';
import LLMClient from '@/lib/llm/core/index';
import { getDatasetReviewPrompt } from '@/lib/llm/prompts/datasetReview';
import { getNewAnswerPrompt } from '@/lib/llm/prompts/newAnswer';
import { getSourceText } from '@/lib/services/datasets/source';
import { MAX_ROUNDS } from '@/lib/util/autopilot';
import { hasTextArtifact, isValidJsonText } from '@/lib/util/dataset-quality';

const CRITERIA = ['questionOk', 'correct', 'supported', 'complete'];

/** What the writer is told about what the rules find. The page translates the codes */
const ADVICE = {
  empty_answer: 'The answer is empty: write one',
  text_artifact: 'The text has broken characters: restore the words that they stand for'
};

const withoutHiddenLetters = text => text.replace(/[\u200B\uFEFF]/g, '');

/**
 * Asks for JSON, and once more when it cannot be used
 * @param {object} model with its key
 * @param {string} prompt
 * @param {(json: any) => boolean} isValid
 * @returns {Promise<object>}
 */
export async function askForJson(model, prompt, isValid) {
  const client = new LLMClient(model);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const json = extractJsonFromLLMOutput(await client.getResponse(prompt));
    if (isValid(json)) return json;
  }
  throw new Error(`The answer of ${model.modelName || model.modelId} is not in the expected format`);
}

/**
 * Asks the judges one after the other, until one objects
 * @param {object} options
 * @param {{ question: string, answer: string }} options.dataset
 * @param {string} options.source '' if there is none
 * @param {object[]} options.judges models with their keys
 * @param {string} options.language
 * @param {string} options.projectId
 * @returns {Promise<{ isPassed: boolean, questionOk: boolean, reason: string }>} throws when a judge gives no verdict
 */
export async function judge({ dataset, source, judges, language, projectId }) {
  const { question, answer } = dataset;
  const prompt = await getDatasetReviewPrompt(language, { source, question, answer }, projectId);
  for (const model of judges) {
    const verdict = await askForJson(model, prompt, json => CRITERIA.every(name => typeof json?.[name] === 'boolean'));
    const failed = CRITERIA.filter(name => !verdict[name]);
    if (failed.length > 0) {
      const reason = String(verdict.reason || '').trim() || `Not OK: ${failed.join(', ')}`;
      return { isPassed: false, questionOk: verdict.questionOk, reason };
    }
  }
  return { isPassed: true, questionOk: true, reason: '' };
}

/** What the rules find for free, or '' */
function findProblem({ answer, cot }, answerType) {
  if (!answer.trim()) return 'empty_answer';
  if (hasTextArtifact(answer) || hasTextArtifact(cot)) return 'text_artifact';
  return answerType === 'custom_format' && !isValidJsonText(answer) ? 'invalid_json' : '';
}

/**
 * Judges a dataset, and lets the writer correct it until the judges agree. Saves nothing.
 * @param {object} options
 * @param {object} options.dataset the row
 * @param {object} options.writer the model that corrects, with its key
 * @param {object[]} options.judges
 * @param {string} options.language
 * @param {string} options.projectId
 * @returns {Promise<{ verdict: 'passed' | 'rejected', reason: string, rounds: number, question: string, answer: string, cot: string }>}
 *   the texts that the verdict is about. Throws when the AI gives none: that is never a rejection
 */
export async function reviewDataset({ dataset, writer, judges, language, projectId }) {
  const [question, answer, cot] = [dataset.question, dataset.answer, dataset.cot].map(withoutHiddenLetters);
  const { answerType } = dataset;
  const canFix = !answerType || answerType === 'text';
  let texts = { question, answer, cot };
  if (hasTextArtifact(question)) return { verdict: 'rejected', reason: 'text_artifact', rounds: 0, ...texts };

  const source = await getSourceText(projectId, dataset);
  for (let rounds = 0; ; rounds++) {
    const problem = findProblem(texts, answerType);
    const { isPassed, questionOk, reason } = problem
      ? { isPassed: false, questionOk: true, reason: problem }
      : await judge({ dataset: texts, source, judges, language, projectId });
    if (isPassed) return { verdict: 'passed', reason, rounds, ...texts };
    if (!questionOk || !canFix || rounds === MAX_ROUNDS) return { verdict: 'rejected', reason, rounds, ...texts };

    const advice = ADVICE[problem] || reason;
    const prompt = await getNewAnswerPrompt(language, { ...texts, advice, chunkContent: source }, projectId);
    const fixed = await askForJson(writer, prompt, json => typeof json?.answer === 'string' && json.answer.trim());
    texts = {
      question,
      answer: withoutHiddenLetters(fixed.answer),
      // A dataset without a chain of thought stays without one
      cot: cot && withoutHiddenLetters(String(fixed.cot || texts.cot))
    };
  }
}
