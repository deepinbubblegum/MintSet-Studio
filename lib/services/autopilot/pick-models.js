import { fetchModelList } from '@/lib/services/model-list';
import { currentSignal, TaskStoppedError } from '@/lib/services/task-context';
import { isRouter, MAX_PICK_CALLS } from '@/lib/util/autopilot';
import { judge } from './review';

/** Two judges and a writer */
const WANTED = 3;
/** One question may go wrong */
const MAX_WRONG = 1;
const ANSWER_TIMEOUT = 90_000;

const LIBRARY =
  'ห้องสมุดบ้านสวนเปิดวันอังคารถึงวันอาทิตย์ เวลา 09.00–18.00 น. สมาชิกยืมหนังสือได้ครั้งละ 5 เล่ม นาน 14 วัน ค่าปรับคืนช้าเล่มละ 3 บาทต่อวัน';
const TRAIL =
  'The Harbour Trail is 12 kilometres long and starts at Pier 4. It is open from April to October. Cycling is not allowed. Parking costs 2 euros per hour, and is free on Sundays.';
/** Right and wrong answers, so that neither a judge that accepts everything nor one that rejects everything gets through */
const QUIZ = [
  [LIBRARY, 'สมาชิกห้องสมุดบ้านสวนยืมหนังสือได้ครั้งละกี่เล่ม', 'ครั้งละ 5 เล่ม', '', true],
  [LIBRARY, 'ค่าปรับคืนหนังสือช้าของห้องสมุดบ้านสวนเป็นเท่าไร', 'เล่มละ 8 บาทต่อวัน', '', false],
  [TRAIL, 'Is cycling allowed on the Harbour Trail?', 'Yes, cycling is allowed.', '', false],
  [TRAIL, 'How long is the Harbour Trail?', 'It is 12 kilometres long.', '', true],
  [LIBRARY, 'สมาชิกยืมหนังสือจากห้องสมุดบ้านสวนได้นานเท่าไร', 'ยืมได้นาน 30 วัน', '', false],
  [
    TRAIL,
    'How much does it cost to park at the Harbour Trail for 3 hours on a Saturday?',
    'It costs 6 euros.',
    'Parking costs 2 euros per hour and only Sundays are free, so 3 hours cost 6 euros.',
    true
  ]
].map(([source, question, answer, cot, isRight]) => ({ source, dataset: { question, answer, cot }, isRight }));

const NOT_FOR_CHAT =
  /embed|rerank|whisper|tts|audio|speech|transcri|voice|image|imagen|dall|flux|diffusion|video|veo|sora|music|lyria|moderation|guard|safety|ocr|realtime|code/;
const SMALL = /(?<![a-z])(mini|nano|tiny|small|lite)(?![a-z])|(?<![\d.])\d(\.\d+)?b(?![a-z])/;
/** In dollars for one token. The person never saw the price of what is chosen here */
const MAX_PRICE = 10 / 1_000_000;

/**
 * The models worth trying, in this order: one of each family, then the next of each, small ones last
 * @param {{ id: string, pricing?: { completion?: string } }[]} list
 * @returns {string[]} ids
 */
export function candidatesOf(list) {
  const nameOf = id => id.split('/').pop().toLowerCase();
  const ids = list
    .filter(({ id, pricing }) => typeof id === 'string' && !(Number(pricing?.completion) > MAX_PRICE))
    .map(({ id }) => id)
    .filter(id => !isRouter({ modelId: id }) && !NOT_FOR_CHAT.test(id.toLowerCase()));
  const seen = {};
  return [...new Set(ids)]
    .map(id => ({ id, isSmall: SMALL.test(nameOf(id)) }))
    .sort((a, b) => a.isSmall - b.isSmall)
    .map(({ id }) => {
      const family = nameOf(id).match(/^[a-z]*/)[0];
      seen[family] = (seen[family] ?? 0) + 1;
      return { id, turn: seen[family] };
    })
    .sort((a, b) => a.turn - b.turn)
    .map(({ id }) => id);
}

const withTimeout = promise => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('The model takes too long to answer')), ANSWER_TIMEOUT);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

/**
 * Chooses models of a server that offers many behind one address, where the person only set "auto".
 * @param {object} options
 * @param {object} options.router the model "auto", with its key
 * @param {string} options.language
 * @param {string} options.projectId
 * @returns {Promise<{ judges: string[], writer: string | null }>} ids of models; no judges when none is fit, and no
 *   writer when only the judges are. Throws when the work has to stop
 */
export async function pickModels({ router, language, projectId }) {
  let queue;
  try {
    queue = candidatesOf(await fetchModelList({ ...router, signal: currentSignal() }));
  } catch (error) {
    if (currentSignal()?.aborted) throw new TaskStoppedError();
    // Not the whole error: that of axios holds the key
    console.error('Autopilot could not get the list of models:', String(error));
    return { judges: [], writer: null };
  }

  let asked = 0;
  const fit = [];
  const examine = async modelId => {
    let wrong = 0;
    for (const { isRight, ...question } of QUIZ) {
      asked++;
      try {
        const judges = [{ ...router, modelId, modelName: modelId }];
        const { isPassed } = await withTimeout(judge({ ...question, judges, language, projectId }));
        if (isPassed !== isRight) wrong++;
      } catch (error) {
        if (error instanceof TaskStoppedError) throw error;
        // One that does not answer now will not do for the run
        return;
      }
      if (wrong > MAX_WRONG) return;
    }
    fit.push({ modelId, wrong });
  };
  while (fit.length < WANTED) {
    const room = Math.floor((MAX_PICK_CALLS - asked) / QUIZ.length);
    const batch = queue.splice(0, Math.min(WANTED - fit.length, room));
    if (batch.length === 0) break;
    await Promise.all(batch.map(examine));
  }

  const [judge1, judge2, writer] = fit.sort((a, b) => a.wrong - b.wrong).map(({ modelId }) => modelId);
  return { judges: [judge1, judge2].filter(Boolean), writer: writer ?? null };
}
