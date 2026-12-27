import { extractJsonFromLLMOutput } from '@/lib/llm/common/util';
import LLMClient from '@/lib/llm/core/index';
import { getDatasetReviewPrompt } from '@/lib/llm/prompts/datasetReview';
import { getNewAnswerPrompt } from '@/lib/llm/prompts/newAnswer';
import { getSourceText } from '@/lib/services/datasets/source';
import { TaskStoppedError } from '@/lib/services/task-context';
import { MAX_ROUNDS } from '@/lib/util/autopilot';
import { hasTextArtifact, isValidJsonText } from '@/lib/util/dataset-quality';

const CRITERIA = ['questionOk', 'correct', 'supported', 'complete'];

/** What the writer is told about what the rules find. The page translates the codes */
const ADVICE = {
  empty_answer: 'The answer is empty: write one',
  text_artifact: 'The text has broken characters: restore the words that they stand for'
};

/** The prompt of the writer asks for its own language and for more details, which nobody looks at here */
const KEEP =
  'Change only what this needs: keep the language of the answer (that of the question if there is none), and add no other facts.';

const withoutHiddenLetters = text => text.replace(/[\u200B\uFEFF]/g, '');

/** After so many failures in a row, a model with a standIn rests: a server often refuses only for a moment */
const MAX_MODEL_FAILURES = 3;
const REST_MS = 60_000;

/**
 * Asks for JSON, and once more when it cannot be used
 * @param {object} model with its key, and maybe a timeout in ms. When it fails, its standIn is asked, if it has one
 * @param {string} prompt
 * @param {(json: any) => boolean} isValid
 * @returns {Promise<object>} the JSON, with the name of the model that gave it as answeredBy
 */
export async function askForJson(model, prompt, isValid) {
  const { standIn } = model;
  if (!standIn) return askModel(model, prompt, isValid);
  if (!(model.restsUntil > Date.now())) {
    try {
      const json = await askModel(model, prompt, isValid);
      model.failures = 0;
      return json;
    } catch (error) {
      if (error instanceof TaskStoppedError) throw error;
      model.failures = (model.failures ?? 0) + 1;
      if (model.failures >= MAX_MODEL_FAILURES) Object.assign(model, { failures: 0, restsUntil: Date.now() + REST_MS });
    }
  }
  const json = await askModel(standIn, prompt, isValid);
  standIn.answers = (standIn.answers ?? 0) + 1;
  return json;
}

async function askModel(model, prompt, isValid) {
  const client = new LLMClient(model);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const options = model.timeout ? { abortSignal: AbortSignal.timeout(model.timeout) } : {};
    const json = extractJsonFromLLMOutput(await client.getResponse(prompt, options));
    if (isValid(json)) return { ...json, answeredBy: model.modelName || model.modelId };
  }
  throw new Error(`The answer of ${model.modelName || model.modelId} is not in the expected format`);
}

/**
 * Asks the judges one after the other, until one objects
 * @param {object} options
 * @param {{ question: string, answer: string, cot: string }} options.dataset
 * @param {boolean} [options.isTemplate] the question is asked about many texts, so it may need its text to be clear
 * @param {string} options.source '' if there is none
 * @param {object[]} options.judges models with their keys
 * @param {string} options.language
 * @param {string} options.projectId
 * @returns {Promise<{ isPassed: boolean, questionOk: boolean, reason: string, names: string[] }>} names are those of
 *   the judges that were asked. Throws when a judge gives no verdict
 */
export async function judge({ dataset, isTemplate, source, judges, language, projectId }) {
  const { question, answer, cot } = dataset;
  const prompt = await getDatasetReviewPrompt(language, { source, question, answer, cot }, projectId);
  const names = [];
  for (const model of judges) {
    const verdict = await askForJson(model, prompt, json => CRITERIA.every(name => typeof json?.[name] === 'boolean'));
    names.push(verdict.answeredBy);
    if (isTemplate) verdict.questionOk = true;
    const failed = CRITERIA.filter(name => !verdict[name]);
    if (failed.length > 0) {
      const reason = String(verdict.reason || '').trim() || `Not OK: ${failed.join(', ')}`;
      return { isPassed: false, questionOk: verdict.questionOk, reason, names };
    }
  }
  return { isPassed: true, questionOk: true, reason: '', names };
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
 * @param {boolean} [options.isTemplate] see judge
 * @param {object} options.writer the model that corrects, with its key
 * @param {object[]} options.judges
 * @param {string} options.language
 * @param {string} options.projectId
 * @returns {Promise<{ verdict: 'passed' | 'rejected', reason: string, rounds: number, question: string, answer: string, cot: string, names: string[] }>}
 *   the texts that the verdict is about, and who gave it. Throws when the AI gives none: that is never a rejection
 */
export async function reviewDataset({ dataset, isTemplate, writer, judges, language, projectId }) {
  const [question, answer, cot] = [dataset.question, dataset.answer, dataset.cot].map(withoutHiddenLetters);
  const { answerType } = dataset;
  const canFix = !answerType || answerType === 'text';
  let texts = { question, answer, cot };
  if (hasTextArtifact(question))
    return { verdict: 'rejected', reason: 'text_artifact', rounds: 0, names: [], ...texts };

  const source = await getSourceText(projectId, dataset);
  for (let rounds = 0; ; rounds++) {
    const problem = findProblem(texts, answerType);
    const { isPassed, questionOk, reason, names } = problem
      ? { isPassed: false, questionOk: true, reason: problem, names: [] }
      : await judge({ dataset: texts, isTemplate, source, judges, language, projectId });
    if (isPassed) return { verdict: 'passed', reason, rounds, names, ...texts };
    if (!questionOk || !canFix || rounds === MAX_ROUNDS)
      return { verdict: 'rejected', reason, rounds, names, ...texts };

    const advice = `${ADVICE[problem] || reason}\n${KEEP}`;
    // The Thai prompt asks for Thai, whatever the advice says about the language
    const isThai = /[\u0E01-\u0E4E]/.test(texts.question + texts.answer);
    const promptLanguage = language === 'th' && !isThai ? 'en' : language;
    const prompt = await getNewAnswerPrompt(promptLanguage, { ...texts, advice, chunkContent: source }, projectId);
    const isText = value => typeof value === 'string' && value.trim() !== '';
    const fixed = await askForJson(writer, prompt, json => isText(json?.answer) && (!cot || isText(json.cot)));
    texts = {
      question,
      answer: withoutHiddenLetters(fixed.answer),
      // A dataset without a chain of thought stays without one
      cot: cot && withoutHiddenLetters(fixed.cot)
    };
  }
}
