import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, mock, test } from 'node:test';
import { makePdf, startAi } from './e2e/harness.mjs';

// A throwaway database and folder, never the real ones in prisma/ and local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-autopilot-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.chdir(dir);
// Loading the recovery starts it, and it would take the tasks of the first tests
process.env.INITED = 'true';
process.env.INTERNAL_AUTH_SECRET = 'test';

const { DEFAULT_SETTINGS } = await import('@/constant/setting');
const { db } = await import('@/lib/db/index');
const { deleteModelConfigById } = await import('@/lib/db/model-config');
const { createSession } = await import('@/lib/auth/session');
const { updateUnchangedDataset } = await import('@/lib/db/datasets');
const { default: LLMClient } = await import('@/lib/llm/core/index');
const { getDatasetReviewPrompt } = await import('@/lib/llm/prompts/datasetReview');
const { getPlantedErrorPrompt } = await import('@/lib/llm/prompts/plantedError');
const { countLeft, spreadBlocks } = await import('@/lib/services/autopilot/from-files');
const { candidatesOf } = await import('@/lib/services/autopilot/pick-models');
const { examineJudges } = await import('@/lib/services/autopilot/exam');
const { judge, reviewDataset } = await import('@/lib/services/autopilot/review');
const { getSourceText } = await import('@/lib/services/datasets/source');
const { formatDataBatch } = await import('@/lib/util/datasetFormat');
const { callsToFinish, estimateCalls, hasPassedExam, isRouter } = await import('@/lib/util/autopilot');
const { processTask } = await import('@/lib/services/tasks/index');
const { recoverPendingTasks } = await import('@/lib/services/tasks/recovery');
const { limitCalls, runTask } = await import('@/lib/services/task-context');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms)).then(() => ({}));
const projectId = 'p';
const project = path.join(dir, 'local-db', projectId);
let ai;
/** The models by their id: writer, judge1 and judge2 */
let models;

beforeEach(async () => {
  ai?.stop();
  ai = await startAi();
  await db.projects.deleteMany();
  await db.users.deleteMany();
  await db.users.create({ data: { id: 'u', username: 'user', passwordHash: 'x' } });
  await db.projects.create({ data: { id: projectId, name: 'p', description: '', ownerId: 'u' } });
  await db.projectMembers.create({ data: { projectId, userId: 'u' } });
  models = {};
  for (const id of ['writer', 'judge1', 'judge2'])
    models[id] = await db.modelConfig.create({
      data: {
        id,
        projectId,
        userId: 'u',
        providerId: 'openai',
        providerName: 'p',
        endpoint: ai.url,
        apiKey: 'secret-key',
        modelId: id,
        modelName: id,
        type: 'text',
        temperature: 0,
        maxTokens: 77,
        topP: 0.4,
        topK: 0,
        status: 1
      }
    });
  fs.rmSync(project, { recursive: true, force: true });
  fs.mkdirSync(project, { recursive: true });
});
after(async () => {
  ai.stop();
  // The log of the AI calls is written after the answer, and would open the database again
  await new Promise(resolve => setTimeout(resolve, 200));
  await db.$disconnect();
  process.chdir(os.tmpdir());
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const addDataset = (id, data) =>
  db.datasets.create({
    data: {
      id,
      projectId,
      questionId: `question ${id}`,
      question: `question ${id}`,
      answer: `answer ${id}`,
      chunkName: 'c1',
      chunkContent: `source of ${id}`,
      model: 'm',
      questionLabel: 'l',
      cot: '',
      ...data
    }
  });
const get = id => db.datasets.findUnique({ where: { id } });
const makeTask = data =>
  db.task.create({
    data: {
      projectId,
      userId: 'u',
      taskType: 'autopilot',
      status: 0,
      language: 'en',
      modelConfigId: 'writer',
      modelInfo: '{}',
      ...data
    }
  });

/** Calls the handler of a route below app/api/projects/[projectId], and gives its JSON */
const call = async (method, route, body, { status = 200, params = {} } = {}) => {
  const [folder, query = ''] = route.split('?');
  const handlers = await import(`@/app/api/projects/[projectId]/${folder}/route`);
  const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
  const request = new Request(`http://localhost/x?${query}`, { method, headers, body: body && JSON.stringify(body) });
  const response = await handlers[method](request, { params: { projectId, ...params } });
  const json = await response.json();
  assert.equal(response.status, status, JSON.stringify(json));
  return json;
};

test('a verdict belongs to the text it was given for', async () => {
  const judged = { aiReview: 'passed', aiReviewData: '{"reason":""}' };
  await addDataset('d', judged);
  await call('PATCH', 'datasets?id=d', { confirmed: false, answer: 'answer d' });
  assert.equal((await get('d')).aiReview, 'passed');
  await call('PATCH', 'datasets?id=d', { answer: 'another answer' });
  const { aiReview, aiReviewData, answer } = await get('d');
  assert.deepEqual([aiReview, aiReviewData, answer], ['', '', 'another answer']);

  await db.datasets.update({ where: { id: 'd' }, data: judged });
  assert.ok(await updateUnchangedDataset({ id: 'd', answer: 'another answer' }, { answer: 'third' }));
  assert.equal((await get('d')).aiReview, '');
});

test('a person confirms only what was on their screen', async () => {
  await addDataset('d', { answer: 'rewritten', cot: 'new' });
  const shown = { question: 'question d', answer: 'answer d', cot: '' };
  await call('PATCH', 'datasets?id=d', { confirmed: true, shown }, { status: 409 });
  assert.equal((await get('d')).confirmed, false);
  await call('PATCH', 'datasets?id=d', { confirmed: true, shown: { ...shown, answer: { not: '' } } }, { status: 409 });
  await call('PATCH', 'datasets?id=d', { confirmed: true, shown: { ...shown, answer: 'rewritten', cot: 'new' } });
  assert.equal((await get('d')).confirmed, true);
  // A page from before the update
  await addDataset('old');
  await call('PATCH', 'datasets?id=old', { confirmed: true });
  assert.equal((await get('old')).confirmed, true);
});

test('never more requests than the limit, retries included', async () => {
  ai.reply = () => ({ status: 500, text: '{"error":{"message":"busy"}}' });
  let limit;
  let saves = 0;
  await runTask(await makeTask(), async () => {
    limit = limitCalls({ used: 0, max: 4, save: async () => saves++ });
    await Promise.allSettled([1, 2, 3, 4, 5].map(() => new LLMClient(models.writer).getResponse('x')));
  });
  assert.deepEqual([ai.requests.length, limit.used, saves, limit.isReached], [4, 4, 4, true]);
});

test('work without a limit is not counted', async () => {
  assert.equal(await runTask(await makeTask(), () => new LLMClient(models.writer).getResponse('x')), 'mock answer');
});

test('the prompts hold the texts as they are, in every language', async () => {
  const texts = { source: 'S $& {{answer}}', question: 'Q', answer: 'A', cot: 'THOUGHT' };
  for (const language of ['zh-CN', 'en', 'tr', 'th']) {
    const review = await getDatasetReviewPrompt(language, texts, projectId);
    for (const part of [
      '<source>',
      'S $& {{answer}}',
      'THOUGHT',
      'questionOk',
      'correct',
      'supported',
      'complete',
      'reason'
    ])
      assert.ok(review.includes(part), `${language}: ${part}`);
    const planted = await getPlantedErrorPrompt(language, texts, projectId);
    for (const part of ['"answer"', '"change"']) assert.ok(planted.includes(part), `${language}: ${part}`);
  }
});

const OK = '{"questionOk":true,"correct":true,"supported":true,"complete":true,"reason":""}';
const WRONG = OK.replace('"correct":true', '"correct":false').replace('""', '"the year is wrong"');
const BAD_QUESTION = OK.replace('"questionOk":true', '"questionOk":false');
const FIXED = '{"answer":"better","cot":"why"}';
/** Lets each model give these answers, one after the other */
const reply = answers => (ai.reply = ({ model }) => answers[model]?.shift() ?? `no answer left for ${model}`);
const asked = () => ai.requests.map(({ body }) => body.model);
const promptOf = request => JSON.stringify(request.body.messages);
const inTask = async fn => runTask(await makeTask(), fn);
const review = async (data, judges = [models.judge1, models.judge2]) => {
  const dataset = await addDataset('d', data);
  return inTask(() => reviewDataset({ dataset, writer: models.writer, judges, language: 'en', projectId }));
};

for (const [name, [answers, verdict, rounds, order]] of Object.entries({
  'both agree': [{ judge1: [OK], judge2: [OK] }, 'passed', 0, ['judge1', 'judge2']],
  'fixed once': [
    { judge1: [WRONG, OK], judge2: [OK], writer: [FIXED] },
    'passed',
    1,
    ['judge1', 'writer', 'judge1', 'judge2']
  ],
  'the second judge objects until the end': [
    { judge1: [OK, OK, OK], judge2: [WRONG, WRONG, WRONG], writer: [FIXED, FIXED] },
    'rejected',
    2,
    ['judge1', 'judge2', 'writer', 'judge1', 'judge2', 'writer', 'judge1', 'judge2']
  ],
  'a bad question is not fixed': [{ judge1: [BAD_QUESTION] }, 'rejected', 0, ['judge1']]
}))
  test(`one dataset: ${name}`, async () => {
    reply(answers);
    const result = await review();
    assert.deepEqual([result.verdict, result.rounds, asked()], [verdict, rounds, order]);
    if (verdict === 'passed') assert.equal(result.answer, rounds ? 'better' : 'answer d');
  });

test('the reason goes to the writer, and a thought is not made up', async () => {
  reply({ judge1: [WRONG, OK], judge2: [OK], writer: [FIXED] });
  assert.equal((await review()).cot, '');
  assert.match(promptOf(ai.requests[1]), /the year is wrong/);
  assert.match(promptOf(ai.requests[1]), /source of d/);
});

test('the judges see the thought, and the writer has to give a new one as text', async () => {
  reply({ judge1: [WRONG, OK], judge2: [OK], writer: ['{"answer":"1960"}', '{"answer":"1960","cot":"so 1960"}'] });
  const { answer, cot } = await review({ answer: '1950', cot: 'so 1950' });
  assert.deepEqual([answer, cot], ['1960', 'so 1960']);
  assert.deepEqual(asked(), ['judge1', 'writer', 'writer', 'judge1', 'judge2']);
  assert.match(promptOf(ai.requests[0]), /so 1950/);
  assert.match(promptOf(ai.requests[3]), /so 1960/);

  await db.datasets.deleteMany();
  const parts = '{"answer":"1960","cot":{"step1":"x"}}';
  reply({ judge1: [WRONG], writer: [parts, parts] });
  await assert.rejects(review({ cot: 'so 1950' }));
});

test('the writer is told to keep the language and to add nothing', async () => {
  reply({ judge1: [WRONG, OK], judge2: [OK], writer: [FIXED] });
  await review();
  assert.match(promptOf(ai.requests[1]), /keep the language/i);
  assert.match(promptOf(ai.requests[1]), /no other facts/i);
});

test('the prompt that asks for Thai is not used for a dataset without Thai', async () => {
  const written = async data => {
    reply({ judge1: [WRONG, OK], writer: [FIXED] });
    const dataset = await addDataset('d', data);
    const options = { dataset, writer: models.writer, judges: [models.judge1], language: 'th', projectId };
    await inTask(() => reviewDataset(options));
    await db.datasets.deleteMany();
    return promptOf(ai.requests.at(-2));
  };
  assert.doesNotMatch(await written({}), /เขียนผลลัพธ์เป็นภาษาไทย/);
  assert.match(await written({ question: 'ปีใด' }), /เขียนผลลัพธ์เป็นภาษาไทย/);
});

test('an answer that cannot be read is asked for once more, and never a verdict', async () => {
  const text = OK.replace('true', '"true"');
  reply({ judge1: [text, text, OK] });
  await assert.rejects(review());
  assert.deepEqual(asked(), ['judge1', 'judge1']);
});

test('an AI that fails is not a rejection', async () => {
  ai.reply = () => ({ status: 401, text: '{"error":{"message":"no credit"}}' });
  await assert.rejects(review());
});

for (const [name, answer] of Object.entries({ 'an empty answer': ' ', 'a broken letter': 'the \uFFFD year' }))
  test(`${name} goes to the writer first`, async () => {
    reply({ judge1: [OK], judge2: [OK], writer: [FIXED] });
    assert.equal((await review({ answer })).verdict, 'passed');
    assert.deepEqual(asked(), ['writer', 'judge1', 'judge2']);
  });

test('hidden letters are taken out without a writer', async () => {
  reply({ judge1: [OK], judge2: [OK] });
  const { question, answer, cot } = await review({ question: 'q\u200B', answer: '\uFEFFa', cot: 'c\u200Bc' });
  assert.deepEqual([question, answer, cot, asked().length], ['q', 'a', 'cc', 2]);
});

test('a question with broken letters is rejected for free', async () => {
  const { verdict, reason } = await review({ question: 'q\uFFFD' });
  assert.deepEqual([verdict, reason, asked()], ['rejected', 'text_artifact', []]);
});

test('a label is judged but not rewritten, and broken JSON is not even judged', async () => {
  reply({ judge1: [WRONG] });
  assert.equal((await review({ answerType: 'label' })).verdict, 'rejected');
  assert.deepEqual(asked(), ['judge1']);
  await db.datasets.deleteMany();
  const { verdict, reason } = await review({ answerType: 'custom_format', answer: '{"a":' });
  assert.deepEqual([verdict, reason, asked().length], ['rejected', 'invalid_json', 1]);
});

test('without a source the judge is told so', async () => {
  reply({ judge1: [OK] });
  const { verdict } = await review({ chunkContent: '', questionId: 'gone' }, [models.judge1]);
  assert.equal(verdict, 'passed');
  assert.match(promptOf(ai.requests[0]), /<source>\\n\\n<\/source>/);
});

test('the source is the text of the row, then that of its question, and none for a distilled one', async () => {
  const chunk = { projectId, fileId: 'f', fileName: 'f', summary: '', size: 1 };
  await db.chunks.create({ data: { ...chunk, id: 'c', name: 'c1', content: 'text of the block' } });
  await db.questions.create({ data: { id: 'q', projectId, chunkId: 'c', question: 'q', label: 'l' } });
  const row = { chunkName: 'c1', chunkContent: '', questionId: 'q' };
  assert.equal(await getSourceText(projectId, { ...row, chunkContent: 'own text' }), 'own text');
  assert.equal(await getSourceText(projectId, row), 'text of the block');
  assert.equal(await getSourceText(projectId, { ...row, chunkName: 'Distilled Content', chunkContent: 'x' }), '');
});

test('a judge that gives no reason names what is wrong', async () => {
  reply({ judge1: [OK.replace('"complete":true', '"complete":false')] });
  const dataset = await addDataset('d');
  const options = { dataset, source: 's', judges: [models.judge1], language: 'en', projectId };
  const { isPassed, reason } = await inTask(() => judge(options));
  assert.deepEqual([isPassed, reason], [false, 'Not OK: complete']);
});

const addDatasets = (count, data) => Promise.all(Array.from({ length: count }, (_, i) => addDataset(`d${i}`, data)));
const PLANTED = '{"answer":"PLANTED error","change":"x"}';
/** Judges that notice what the writer planted, and accept the rest */
const honest = ({ model, messages }) =>
  model === 'writer' ? PLANTED : JSON.stringify(messages).includes('PLANTED error') ? WRONG : OK;
const examine = datasets =>
  inTask(() =>
    examineJudges({
      datasets,
      writer: models.writer,
      judges: [models.judge1, models.judge2],
      language: 'en',
      projectId,
      concurrency: 5
    })
  );

test('the exam counts the planted errors that were caught', async () => {
  ai.reply = honest;
  assert.deepEqual(await examine(await addDatasets(12)), { planted: 12, caught: 12 });
});

test('an error that only the second judge sees is caught too', async () => {
  ai.reply = body => (body.model === 'judge1' ? OK : honest(body));
  assert.deepEqual(await examine(await addDatasets(12)), { planted: 12, caught: 12 });
});

test('judges that accept everything fail', async () => {
  ai.reply = ({ model }) => (model === 'writer' ? PLANTED : OK);
  const result = await examine(await addDatasets(12));
  assert.deepEqual([result, hasPassedExam(result)], [{ planted: 12, caught: 0 }, false]);
  assert.equal(hasPassedExam({ planted: 50, caught: 40 }), true);
  assert.equal(hasPassedExam({ planted: 50, caught: 39 }), false);
});

test('no exam with fewer than ten texts, nor when the writer changes nothing', async () => {
  const datasets = await addDatasets(12);
  const few = datasets.map((row, i) =>
    i < 9 ? row : i < 11 ? { ...row, answer: ' ' } : { ...row, answerType: 'label' }
  );
  assert.deepEqual([await examine(few), ai.requests.length], [{ isSkipped: true }, 0]);
  ai.reply = () => '{"answer":"the same","change":"nothing"}';
  await db.datasets.updateMany({ data: { answer: 'the same' } });
  assert.deepEqual(await examine(datasets), { isSkipped: true });
});

test('the exam of 60 datasets asks about 50, and nothing is stored', async () => {
  ai.reply = honest;
  const datasets = await addDatasets(60);
  const before = await db.datasets.findMany({ orderBy: { id: 'asc' } });
  assert.deepEqual(await examine(datasets), { planted: 50, caught: 50 });
  assert.ok(ai.requests.length <= 150);
  assert.deepEqual(await db.datasets.findMany({ orderBy: { id: 'asc' } }), before);
});

test('an exam in which one of ten fails still counts', async () => {
  ai.reply = body => (asksAbout('d3', body) ? { status: 400, text: '{"error":{"message":"filtered"}}' } : honest(body));
  assert.deepEqual(await examine(await addDatasets(10)), { planted: 9, caught: 9 });
});

test('an exam that the AI could not take is an error', async () => {
  ai.reply = () => ({ status: 401, text: '{"error":{"message":"no credit"}}' });
  await assert.rejects(examine(await addDatasets(12)), /no credit/);
});

const EXAMINED = { exam: { planted: 50, caught: 50 } };
const makeAutopilot = ({ detail = EXAMINED, ...note } = {}, more) =>
  makeTask({
    note: JSON.stringify({ judgeIds: ['judge1', 'judge2'], maxCalls: 1000, ...note }),
    detail: JSON.stringify(detail),
    ...more
  });
const getTask = async id => {
  const task = await db.task.findUnique({ where: { id } });
  return { ...task, detail: JSON.parse(task.detail || '{}') };
};
/** Runs the autopilot as if its judges had passed the exam, unless detail says something else */
const runAutopilot = async options => {
  const { id } = await makeAutopilot(options);
  await processTask(id);
  return getTask(id);
};
const verdicts = async () =>
  Object.fromEntries((await db.datasets.findMany({ orderBy: { id: 'asc' } })).map(row => [row.id, row.aiReview]));
const oneAtATime = () => fs.writeFileSync(path.join(project, 'task-config.json'), '{"concurrencyLimit":1}');
/** Tells what a request is about, from the names that addDataset gives */
const asksAbout = (id, { messages }) => JSON.stringify(messages).includes(`question ${id}\\n`);

test('autopilot: the verdict and the text are saved together, and the stars stay', async () => {
  const stars = { score: 4, aiEvaluation: 'nice' };
  await addDataset('good', stars);
  await addDataset('fixable', { ...stars, cot: 'old thought' });
  await addDataset('bad', stars);
  ai.reply = body => {
    if (body.model === 'writer') return FIXED;
    if (asksAbout('good', body)) return OK;
    return asksAbout('fixable', body) && JSON.stringify(body.messages).includes('better') ? OK : WRONG;
  };
  const task = await runAutopilot();
  const { passed, fixed, rejected, failed, calls } = task.detail;
  assert.deepEqual([task.status, passed, fixed, rejected, failed], [1, 2, 1, 1, 0]);
  assert.equal(calls, ai.requests.length);
  assert.deepEqual([task.completedCount, task.totalCount], [3, 3]);
  assert.match(task.note, /^Processed: 3\/3, succeeded: 3, failed: 0/);

  const data = async id => JSON.parse((await get(id)).aiReviewData);
  assert.deepEqual(await data('good'), { reason: '', rounds: 0, judges: ['judge1', 'judge2'], taskId: task.id });
  const { answer, cot } = await get('fixable');
  assert.deepEqual([answer, cot], ['better', 'why']);
  assert.deepEqual((await data('fixable')).original, { answer: 'answer fixable', cot: 'old thought' });
  assert.equal((await get('bad')).answer, 'answer bad');
  assert.equal((await data('bad')).reason, 'the year is wrong');
  assert.ok(!('original' in (await data('bad'))));
  for (const row of await db.datasets.findMany()) assert.deepEqual([row.score, row.aiEvaluation], [4, 'nice']);
});

test('autopilot: confirmed and judged datasets are not sent to the AI', async () => {
  await addDataset('confirmed', { confirmed: true });
  await addDataset('passed', { aiReview: 'passed' });
  await addDataset('rejected', { aiReview: 'rejected' });
  const { status, totalCount } = await runAutopilot();
  assert.deepEqual([status, totalCount, ai.requests.length], [1, 0, 0]);
});

test('autopilot: a person who edits or confirms meanwhile wins', async () => {
  for (const id of ['edited', 'confirmed']) await addDataset(id);
  ai.reply = () => OK;
  const release = ai.hold();
  const task = await makeAutopilot();
  const running = processTask(task.id);
  await ai.waitFor(2);
  await call('PATCH', 'datasets?id=edited', { answer: 'by a person' });
  await call('PATCH', 'datasets?id=confirmed', { confirmed: true });
  release();
  await running;
  assert.deepEqual(await verdicts(), { confirmed: '', edited: '' });
  assert.equal((await get('edited')).answer, 'by a person');
  const { status, detail } = await getTask(task.id);
  assert.deepEqual([status, detail.passed, detail.failed], [1, 0, 0]);
});

test('autopilot: what a person confirms before its turn is not paid for', async () => {
  oneAtATime();
  for (const id of ['a', 'b']) await addDataset(id);
  ai.reply = () => OK;
  const release = ai.hold();
  const task = await makeAutopilot();
  const running = processTask(task.id);
  await ai.waitFor(1);
  const [first, second] = asksAbout('a', ai.requests[0].body) ? ['a', 'b'] : ['b', 'a'];
  await db.datasets.update({ where: { id: second }, data: { confirmed: true } });
  release();
  await running;
  assert.equal(ai.requests.length, 2);
  assert.deepEqual({ ...(await verdicts()) }, { [first]: 'passed', [second]: '' });
});

test('autopilot: an AI that fails rejects nothing', async () => {
  await addDatasets(3);
  ai.reply = () => ({ status: 401, text: '{"error":{"message":"no credit"}}' });
  const { status, note, detail } = await runAutopilot();
  assert.deepEqual([status, detail.failed], [2, 3]);
  assert.match(note, /^Processing failed: .*no credit/);
  assert.deepEqual(await verdicts(), { d0: '', d1: '', d2: '' });
});

test('autopilot: one that fails among others is left for the next time', async () => {
  await addDatasets(3);
  ai.reply = body => (asksAbout('d1', body) ? 'no JSON' : OK);
  const { status, detail, note } = await runAutopilot();
  assert.deepEqual([status, detail.passed, detail.failed], [1, 2, 1]);
  assert.match(note, /failed: 1, errors: .*expected format/);
  assert.deepEqual(await verdicts(), { d0: 'passed', d1: '', d2: 'passed' });
});

test('autopilot: ten failures in a row stop the task', async () => {
  oneAtATime();
  await addDatasets(40);
  ai.reply = () => ({ status: 401, text: '{"error":{"message":"no credit"}}' });
  const { status, detail } = await runAutopilot();
  assert.deepEqual([status, detail.failed, ai.requests.length], [2, 10, 10]);
});

test('autopilot: the oldest ones that always fail do not keep the others from their turn', async () => {
  oneAtATime();
  const day = n => ({ createAt: new Date(2026, 0, n) });
  for (let i = 0; i < 30; i++) await addDataset(`${i < 10 ? 'bad' : 'good'}${i}`, day(i + 1));
  ai.reply = body => (/question bad/.test(promptOf({ body })) ? 'no JSON' : OK);
  const { status, detail } = await runAutopilot();
  assert.deepEqual([status, detail.passed, detail.failed], [1, 20, 10]);
});

test('autopilot: a template asks the same about many texts, and needs its text', async () => {
  const chunk = { projectId, fileId: 'f', fileName: 'f', summary: '', size: 1, name: 'c1', content: 'x' };
  await db.chunks.create({ data: { ...chunk, id: 'c' } });
  const question = 'What is the mood of the text?';
  for (const id of ['a', 'b', 'c']) {
    const templateId = 'template';
    await db.questions.create({ data: { id: `q${id}`, projectId, chunkId: 'c', question, label: 'l', templateId } });
    await addDataset(id, { questionId: `q${id}`, question, answer: 'positive' });
  }
  ai.reply = () => BAD_QUESTION;
  await runAutopilot();
  assert.deepEqual(await verdicts(), { a: 'passed', b: 'passed', c: 'passed' });
});

test('autopilot: extra copies take no exam', async () => {
  await addDataset('kept', { question: 'What?', answer: 'This.', aiReview: 'passed' });
  await addDatasets(12, { question: 'What?', answer: 'This.' });
  const { status, detail } = await runAutopilot({ detail: {} });
  assert.deepEqual([status, detail.rejected, ai.requests.length], [1, 12, 0]);
});

test('autopilot: judges that accept planted errors change nothing', async () => {
  await addDatasets(12);
  const before = await db.datasets.findMany({ orderBy: { id: 'asc' } });
  ai.reply = ({ model }) => (model === 'writer' ? PLANTED : OK);
  const { status, detail, note } = await runAutopilot({ detail: {} });
  assert.deepEqual([status, detail.exam], [2, { planted: 12, caught: 0 }]);
  assert.match(note, /0 of 12/);
  assert.deepEqual(await db.datasets.findMany({ orderBy: { id: 'asc' } }), before);
});

test('autopilot: good judges go on after the exam, and no planted error is stored', async () => {
  await addDatasets(12);
  ai.reply = honest;
  const { status, detail } = await runAutopilot({ detail: {} });
  assert.deepEqual([status, detail.exam, detail.passed], [1, { planted: 12, caught: 12 }, 12]);
  assert.equal(await db.datasets.count({ where: { answer: { contains: 'PLANTED' } } }), 0);
});

test('autopilot: the limit ends the task and keeps what is done', async () => {
  await addDatasets(10);
  ai.reply = () => OK;
  const { status, detail, note } = await runAutopilot({ maxCalls: 9 });
  assert.deepEqual([status, detail.stoppedBy, detail.calls, detail.failed], [1, 'limit', 9, 0]);
  assert.match(note, /limit/);
  assert.equal(ai.requests.length, 9);
  const values = Object.values(await verdicts());
  assert.equal(values.filter(value => value === 'passed').length, detail.passed);
  assert.ok(detail.passed > 0 && !values.includes('rejected'));
});

test('autopilot: a limit that is reached during the exam is not a failed exam', async () => {
  await addDatasets(12);
  ai.reply = honest;
  const { status, detail } = await runAutopilot({ detail: {}, maxCalls: 5 });
  assert.deepEqual([status, detail.stoppedBy, detail.exam, ai.requests.length], [1, 'limit', null, 5]);
  assert.ok(Object.values(await verdicts()).every(value => value === ''));
});

test('autopilot: extra copies are rejected without asking the AI', async () => {
  const same = { question: 'What?', answer: 'This.' };
  const day = n => ({ createAt: new Date(2026, 0, n) });
  await addDataset('old', { ...same, ...day(1) });
  await addDataset('confirmed', { ...same, ...day(3), confirmed: true });
  for (const n of [2, 1, 3]) await addDataset(`x${n}`, { question: 'Why?', answer: 'So.', ...day(n) });
  // What was rejected before is no reason to reject another one
  await addDataset('rejected', { question: 'Who?', answer: 'Me.', ...day(1), aiReview: 'rejected' });
  await addDataset('who', { question: 'Who?', answer: 'Me.', ...day(2) });
  ai.reply = () => OK;
  await runAutopilot();
  const expected = { confirmed: '', old: 'rejected', rejected: 'rejected', who: 'passed' };
  assert.deepEqual(await verdicts(), { ...expected, x1: 'passed', x2: 'rejected', x3: 'rejected' });
  assert.equal(ai.requests.length, 4);
  assert.equal(JSON.parse((await get('x2')).aiReviewData).reason, 'exact_duplicate');
});

test('autopilot: a restart goes on where it was', async () => {
  await addDataset('done', { aiReview: 'passed' });
  await addDataset('rejected', { aiReview: 'rejected', aiReviewData: '' });
  await addDataset('left');
  ai.reply = () => OK;
  const detail = { ...EXAMINED, calls: 5, passed: 1, rejected: 0, fixed: 0, failed: 1 };
  const task = await makeAutopilot({ detail, maxCalls: 7 }, { createAt: new Date(0) });
  delete process.env.INITED;
  await recoverPendingTasks();
  for (let i = 0; i < 100 && (await getTask(task.id)).status === 0; i++) await new Promise(r => setTimeout(r, 50));
  const after = await getTask(task.id);
  assert.deepEqual([after.status, after.completedCount, after.totalCount], [1, 2, 2]);
  assert.deepEqual([after.detail.calls, after.detail.passed, after.detail.failed], [7, 2, 0]);
  assert.equal(ai.requests.length, 2);
});

test('autopilot: rejected datasets are judged again only when asked, and once', async () => {
  const task = await makeAutopilot({ includeRejected: true });
  await addDataset('earlier', { aiReview: 'rejected', aiReviewData: '{"taskId":"another"}' });
  await addDataset('this-run', { aiReview: 'rejected', aiReviewData: JSON.stringify({ taskId: task.id }) });
  ai.reply = () => OK;
  await processTask(task.id);
  assert.deepEqual(await verdicts(), { earlier: 'passed', 'this-run': 'rejected' });
  assert.equal(ai.requests.length, 2);
});

test('autopilot: it ends when a judge is deleted', async () => {
  await addDatasets(3);
  ai.hold();
  const task = await makeAutopilot();
  const running = processTask(task.id);
  await ai.waitFor(1);
  await deleteModelConfigById('judge2');
  await running;
  assert.equal((await getTask(task.id)).status, 3);
  assert.deepEqual(await verdicts(), { d0: '', d1: '', d2: '' });
});

const FIVE = {
  plain: {},
  confirmed: { confirmed: true },
  passed: { aiReview: 'passed' },
  rejected: { aiReview: 'rejected' },
  rescued: { aiReview: 'rejected', confirmed: true }
};
const addFive = async () => {
  for (const [id, data] of Object.entries(FIVE)) await addDataset(id, { question: id, ...data });
};
const EXPORTED = {
  ready: ['confirmed', 'passed', 'rescued'],
  confirmed: ['confirmed', 'rescued'],
  unconfirmed: ['passed', 'plain'],
  all: ['confirmed', 'passed', 'plain', 'rescued']
};
/** The questions of every batch, as the page asks for them */
const exportAll = async body => {
  const questions = [];
  for (let next = {}, hasMore = true; hasMore;) {
    const {
      data,
      hasMore: more,
      after,
      offset,
      selectedIds
    } = await call('POST', 'datasets/export', { ...body, ...next });
    questions.push(...data.map(({ question }) => question));
    next = { after, offset, ...(selectedIds && { selectedIds }) };
    hasMore = more;
  }
  return questions.sort();
};
const generated = async body => {
  await call('POST', 'llamaFactory/generate', body);
  const rows = JSON.parse(fs.readFileSync(path.join(project, 'alpaca.json'), 'utf8'));
  return rows.map(({ instruction }) => instruction).sort();
};

for (const [status, expected] of Object.entries(EXPORTED))
  test(`the export of ${status} datasets is the same everywhere`, async () => {
    await addFive();
    const balance = { balanceMode: true, balanceConfig: [{ tagLabel: 'l', maxCount: 9 }] };
    assert.deepEqual(await exportAll({ status }), expected);
    assert.deepEqual(await exportAll({ status, batchSize: 1 }), expected);
    assert.deepEqual(await exportAll({ status, ...balance, batchSize: 2 }), expected);
    assert.deepEqual(await generated({ status }), expected);
    const tags = await call('GET', `datasets/export?status=${status}`);
    assert.deepEqual(tags, [{ tagLabel: 'l', datasetCount: expected.length }]);
  });

const PAIR = { aiReview: 'passed', aiReviewData: '{"original":{"answer":"old","cot":""}}' };

test('an export of pairs takes only what has an earlier answer', async () => {
  await addFive();
  await addDataset('pair1', { question: 'pair1', ...PAIR });
  await addDataset('pair2', { question: 'pair2', ...PAIR, confirmed: true });
  const pairs = body => exportAll({ onlyPairs: true, ...body });
  assert.deepEqual(await pairs({ status: 'ready', batchSize: 1 }), ['pair1', 'pair2']);
  assert.deepEqual(await pairs({ status: 'all', batchSize: 1 }), ['pair1', 'pair2']);
  assert.deepEqual(await pairs({ status: 'confirmed' }), ['pair2']);
  const { counts } = await call('GET', 'autopilot');
  assert.deepEqual([counts.fixed, counts.confirmedFixed], [2, 1]);
  const { data } = await call('POST', 'datasets/export', { status: 'all' });
  assert.ok(data.every(row => !('aiReviewData' in row)));
});

test('what the autopilot corrects becomes a pair', async () => {
  await addDataset('d', { answer: 'WRONG one' });
  await addDataset('good');
  ai.reply = ({ model, messages }) =>
    model === 'writer' ? FIXED : /WRONG one/.test(JSON.stringify(messages)) ? WRONG : OK;
  assert.equal((await runAutopilot()).detail.fixed, 1);
  const { data } = await call('POST', 'datasets/export', { status: 'ready', onlyPairs: true });
  assert.deepEqual(formatDataBatch(data, { formatType: 'dpo' }), [
    {
      prompt: [{ role: 'user', content: 'question d' }],
      chosen: [{ role: 'assistant', content: 'better' }],
      rejected: [{ role: 'assistant', content: 'WRONG one' }]
    }
  ]);
});

test('LLaMA Factory gets the pairs while there are any', async () => {
  const read = name => JSON.parse(fs.readFileSync(path.join(project, name), 'utf8'));
  const inConfig = () =>
    Object.entries(read('dataset_info.json')).filter(([, { file_name }]) => file_name === 'dpo.json');
  await addFive();
  await addDataset('pair', { question: 'q', answer: 'new', ...PAIR });
  await call('POST', 'llamaFactory/generate', { status: 'ready', systemPrompt: 's' });
  assert.deepEqual(read('dpo.json'), [{ instruction: 'q', input: '', chosen: 'new', rejected: 'old', system: 's' }]);
  const columns = { prompt: 'instruction', query: 'input', chosen: 'chosen', rejected: 'rejected', system: 'system' };
  assert.deepEqual(
    inConfig().map(([, entry]) => entry),
    [{ file_name: 'dpo.json', ranking: true, columns }]
  );
  await db.datasets.delete({ where: { id: 'pair' } });
  await call('POST', 'llamaFactory/generate', { status: 'ready' });
  assert.deepEqual([inConfig(), fs.existsSync(path.join(project, 'dpo.json'))], [[], false]);
});

test('a page from before the update still gets the confirmed ones only', async () => {
  await addFive();
  assert.deepEqual(await generated({ confirmedOnly: true }), EXPORTED.confirmed);
  assert.deepEqual(await generated({ confirmedOnly: false }), EXPORTED.all);
  const [{ datasetCount }] = await call('GET', 'datasets/export?confirmed=true');
  assert.equal(datasetCount, 2);
});

test('selected datasets are exported whatever their verdict', async () => {
  await addFive();
  assert.deepEqual(await exportAll({ status: 'ready', selectedIds: ['rejected', 'plain'] }), ['plain', 'rejected']);
});

test('without the autopilot, all means all', async () => {
  for (const id of ['a', 'b']) await addDataset(id, { question: id, confirmed: id === 'a' });
  assert.deepEqual(await exportAll({}), ['a', 'b']);
});

test('the list, its selection and its next one can be filtered by verdict', async () => {
  await addFive();
  const listed = async value => {
    const { data } = await call('GET', `datasets?aiReview=${value}`);
    const all = await call('GET', `datasets?aiReview=${value}&selectedAll=1`);
    const ids = data.map(({ id }) => id).sort();
    assert.deepEqual(all.map(({ id }) => id).sort(), ids);
    return ids;
  };
  assert.deepEqual(await listed('passed'), ['passed']);
  assert.deepEqual(await listed('rejected'), ['rejected']);
  assert.deepEqual(await listed('none'), ['plain']);
  const params = { params: { datasetId: 'rescued' } };
  const next = await call('GET', 'datasets/[datasetId]?operateType=next&aiReview=rejected', undefined, params);
  assert.equal(next.id, 'rejected');
});

const START = { writerId: 'writer', judgeIds: ['judge1', 'judge2'], maxCalls: 1000, language: 'en' };
const ended = async id => {
  for (let i = 0; i < 100 && (await getTask(id)).status === 0; i++) await new Promise(r => setTimeout(r, 50));
  return getTask(id);
};

test('the estimate of a run', () => {
  assert.deepEqual(estimateCalls(1000, 2), { min: 2000, max: 8150, suggested: 5150, lowestLimit: 151 });
  assert.deepEqual(estimateCalls(9, 1), { min: 9, max: 45, suggested: 195, lowestLimit: 1 });
  assert.equal(estimateCalls(500_000, 2).suggested, 1_000_000);
});

test('autopilot: a run tells when the writer is its only judge', async () => {
  await addDataset('d');
  ai.reply = () => OK;
  assert.equal((await runAutopilot({ judgeIds: ['writer'] })).detail.judgedByWriter, true);
  assert.equal((await runAutopilot({ judgeIds: ['writer', 'judge1'] })).detail.judgedByWriter, false);
});

test('the API starts a run, and shows it without keys', async () => {
  await addDatasets(3);
  ai.reply = () => OK;
  const started = await call('POST', 'autopilot', START, { status: 201 });
  assert.equal((await ended(started.task.id)).status, 1);
  const { task, counts } = await call('GET', 'autopilot');
  assert.deepEqual([task.id, JSON.parse(task.detail).passed], [started.task.id, 3]);
  const others = { confirmed: 0, fixed: 0, confirmedFixed: 0, rejected: 0, unreviewed: 0 };
  assert.deepEqual(counts, { ...others, passed: 3, ready: 3, total: 3 });
  const { items } = await call('GET', 'autopilot/items?view=passed');
  assert.deepEqual(items[0].judges, ['judge1', 'judge2']);
  const shown = JSON.stringify([started, task, items]);
  for (const secret of ['secret-key', ai.url, 'apiKey', 'endpoint']) assert.ok(!shown.includes(secret), secret);
});

test('the API refuses a run that cannot work', async () => {
  const { task, counts } = await call('GET', 'autopilot');
  assert.deepEqual([task, counts.total], [null, 0]);
  await call('POST', 'autopilot', START, { status: 400 }); // nothing to judge
  await addDatasets(10);
  await db.users.create({ data: { id: 'other', username: 'other', passwordHash: 'x' } });
  await db.modelConfig.create({ data: { ...models.judge1, id: 'of-other', userId: 'other' } });
  for (const wrong of [
    { writerId: undefined },
    { writerId: 'of-other' },
    { judgeIds: ['of-other'] },
    { judgeIds: [] },
    { judgeIds: 'judge1' },
    { judgeIds: ['judge1', 'judge2', 'writer'] },
    { judgeIds: [{ not: '' }] },
    { maxCalls: undefined },
    { maxCalls: 1.5 },
    { maxCalls: '1000' },
    { maxCalls: 1_000_001 },
    { maxCalls: 30 } // no more than the exam
  ])
    await call('POST', 'autopilot', { ...START, ...wrong }, { status: 400 });
  await call('POST', 'tasks', { taskType: 'autopilot', modelConfigId: 'writer' }, { status: 400 });
  assert.equal(await db.task.count(), 0);

  await makeAutopilot();
  await call('POST', 'autopilot', START, { status: 409 });
});

test('the API judges rejected datasets again when asked', async () => {
  await addDataset('d', { aiReview: 'rejected' });
  await call('POST', 'autopilot', START, { status: 400 });
  ai.reply = () => OK;
  const { task } = await call('POST', 'autopilot', { ...START, includeRejected: true }, { status: 201 });
  await ended(task.id);
  assert.deepEqual(await verdicts(), { d: 'passed' });
});

test('the API lists each kind, page by page', async () => {
  await addDatasets(21, { aiReview: 'rejected', aiReviewData: '{"reason":"no","judges":["judge1"]}' });
  await addDataset('rescued', { aiReview: 'rejected', confirmed: true });
  await addDataset('passed', { aiReview: 'passed', aiReviewData: '{"reason":"\\"original\\":"}' });
  await addDataset('fixed', { aiReview: 'passed', aiReviewData: '{"original":{"answer":"old","cot":""}}' });
  await addDataset('new');
  const list = view => call('GET', `autopilot/items?view=${view}`);
  const { total, totalPages, items } = await list('rejected');
  assert.deepEqual([total, totalPages, items.length, items[0].reason], [21, 2, 20, 'no']);
  assert.equal((await list('rejected&page=2')).items.length, 1);
  const ids = async view => (await list(view)).items.map(({ id }) => id).sort();
  assert.deepEqual(await ids('passed'), ['fixed', 'passed']);
  assert.deepEqual(await ids('fixed'), ['fixed']);
  assert.deepEqual((await list('fixed')).items[0].original, { answer: 'old', cot: '' });
  assert.deepEqual(await ids('unreviewed'), ['new']);
  await call('GET', 'autopilot/items?view=x', undefined, { status: 400 });
  const { counts } = await call('GET', 'autopilot');
  assert.deepEqual(counts, {
    confirmed: 1,
    passed: 2,
    fixed: 1,
    confirmedFixed: 0,
    rejected: 21,
    unreviewed: 1,
    ready: 3,
    total: 25
  });
});

test('the API gives the answer from before the AI back, once', async () => {
  const aiReviewData = '{"original":{"answer":"old","cot":"old thought"}}';
  await addDataset('d', { answer: 'new', cot: 'x', aiReview: 'passed', aiReviewData });
  await call('POST', 'autopilot/restore', { datasetId: 'd' });
  const { answer, cot, aiReview } = await get('d');
  assert.deepEqual([answer, cot, aiReview], ['old', 'old thought', '']);
  await call('POST', 'autopilot/restore', { datasetId: 'd' }, { status: 409 });
  await call('POST', 'autopilot/restore', {}, { status: 400 });

  await db.projects.create({ data: { id: 'p2', name: 'p2', description: '', ownerId: 'u' } });
  await addDataset('far', { projectId: 'p2', aiReview: 'passed', aiReviewData });
  await call('POST', 'autopilot/restore', { datasetId: 'far' }, { status: 404 });
  assert.equal((await get('far')).aiReview, 'passed');
});

test('the models worth trying: a mix of families first, and only those that chat', () => {
  const list = [
    'auto',
    'openrouter/auto',
    'text-embedding-3-large',
    'whisper-1',
    'gpt-5-mini',
    'google/gemini-3-pro',
    'google/gemini-3-flash',
    'gpt-5',
    'qwen3-8b',
    'qwen3-235b',
    'gpt-5'
  ].map(id => ({ id }));
  const dear = { id: 'claude-x', pricing: { completion: '0.000075' } };
  const cheap = { id: 'mistral-x', pricing: { completion: '0.000002' } };
  assert.deepEqual(candidatesOf([...list, dear, cheap, {}]), [
    'google/gemini-3-pro',
    'gpt-5',
    'qwen3-235b',
    'mistral-x',
    'google/gemini-3-flash',
    'gpt-5-mini',
    'qwen3-8b'
  ]);
  for (const modelId of ['auto', 'AUTO', 'openrouter/auto', 'auto:free']) assert.ok(isRouter({ modelId }), modelId);
  for (const modelId of ['gpt-5', 'autogen-1', 'my-auto', undefined])
    assert.ok(!isRouter({ modelId }), String(modelId));
});

const isWrongInQuiz = messages => /เล่มละ 8 บาท|Yes, cycling|30 วัน/.test(JSON.stringify(messages));
/** A server with these models behind "auto". Each is a function of the request, and the others do not answer */
const serve = async servedModels => {
  await db.modelConfig.update({ where: { id: 'writer' }, data: { modelId: 'auto', modelName: 'auto' } });
  ai.reply = body => {
    if (!body.model)
      return { status: 200, text: JSON.stringify({ data: Object.keys(servedModels).map(id => ({ id })) }) };
    return servedModels[body.model]?.(body) ?? { status: 400, text: '{"error":{"message":"no such model"}}' };
  };
};
const good = ({ messages }) => (isWrongInQuiz(messages) ? WRONG : OK);
const AUTOMATIC = { judgeIds: [], detail: {} };

test('automatic: it finds judges and a writer that are fit, without a hand', async () => {
  await addDatasets(2);
  await serve({
    auto: () => OK,
    dead: () => undefined,
    lenient: () => OK,
    strict: () => WRONG,
    first: good,
    second: good,
    third: good
  });
  const started = await call('POST', 'autopilot', { ...START, judgeIds: [], maxCalls: 1000 }, { status: 201 });
  const task = await ended(started.task.id);
  const { picked, passed, judgedByWriter, standIns } = task.detail;
  assert.equal(task.status, 1, task.note);
  assert.deepEqual([passed, judgedByWriter, standIns], [2, false, 0]);
  assert.deepEqual([...picked.judges, picked.writer].sort(), ['first', 'second', 'third']);
  const { judges } = JSON.parse((await get('d0')).aiReviewData);
  assert.deepEqual(judges, picked.judges);
  assert.ok(asked().filter(model => model === 'dead').length <= 3);
  // The key goes along to the same server only, and to nobody else
  assert.ok(ai.requests.every(({ key }) => key === 'secret-key'));
  assert.ok(!JSON.stringify(await call('GET', 'autopilot')).includes('secret-key'));
});

for (const [name, served] of Object.entries({
  'no list': { auto: good },
  'none that is fit': { auto: good, lenient: () => OK, strict: () => WRONG }
}))
  test(`automatic: with ${name}, the server goes on choosing by itself`, async () => {
    await addDataset('d');
    await serve(served);
    const { status, detail } = await runAutopilot(AUTOMATIC);
    assert.deepEqual([status, detail.passed, detail.judgedByWriter], [1, 1, true]);
    assert.deepEqual(detail.picked, { judges: [], writer: null });
    assert.deepEqual(JSON.parse((await get('d')).aiReviewData).judges, ['auto']);
  });

test('automatic: when a chosen model fails, the server chooses for it, and the verdict names who gave it', async () => {
  oneAtATime();
  await addDatasets(6);
  let isDown = false;
  const falls = body => (isDown ? undefined : good(body));
  await serve({ auto: good, falls, steady: good });
  const { id } = await makeAutopilot({
    judgeIds: [],
    detail: { picked: { judges: ['falls', 'steady'], writer: null } }
  });
  isDown = true;
  await processTask(id);
  const { status, detail } = await getTask(id);
  assert.deepEqual([status, detail.passed, detail.failed, detail.standIns], [1, 6, 0, 6]);
  assert.deepEqual(JSON.parse((await get('d5')).aiReviewData).judges, ['auto', 'steady']);
  // Not asked for ever
  assert.equal(asked().filter(model => model === 'falls').length, 3);
  // A restart, or the models that were chosen already, need no list
  assert.ok(asked().every(Boolean));
});

test('a chosen model that rested is asked again', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let isDown = true;
  await serve({ auto: good, busy: body => (isDown ? undefined : good(body)) });
  const standIn = { ...models.writer, modelId: 'auto', modelName: 'auto' };
  const busy = { ...standIn, modelId: 'busy', modelName: 'busy', standIn };
  const dataset = await addDataset('d');
  await inTask(async () => {
    const names = async () => {
      const options = { dataset, writer: busy, judges: [busy], language: 'en', projectId };
      return (await reviewDataset(options)).names[0];
    };
    // A burst of refusals, as when a provider limits the rate
    assert.deepEqual(await Promise.all([names(), names(), names()]), ['auto', 'auto', 'auto']);
    isDown = false;
    assert.equal(await names(), 'auto');
    t.mock.timers.tick(61_000);
    assert.equal(await names(), 'busy');
  });
});

test('a chosen model that never answers does not hold up the run', async () => {
  await serve({ auto: good, hangs: () => new Promise(() => {}) });
  const standIn = { ...models.writer, modelId: 'auto', modelName: 'auto' };
  const hangs = { ...standIn, modelId: 'hangs', modelName: 'hangs', standIn, timeout: 200 };
  const dataset = await addDataset('d');
  const options = { dataset, writer: hangs, judges: [hangs], language: 'en', projectId };
  const { verdict, names } = await inTask(() => Promise.race([reviewDataset(options), sleep(3000)]));
  assert.deepEqual([verdict, names], ['passed', ['auto']]);
  await ai.closed(1);
});

test('automatic: the limit also ends the choice, and nothing is judged', async () => {
  await addDataset('d');
  await serve({ first: good, second: good, third: good });
  const { status, detail } = await runAutopilot({ ...AUTOMATIC, maxCalls: 4 });
  assert.deepEqual([status, detail.stoppedBy, detail.calls, detail.picked], [1, 'limit', 4, undefined]);
  assert.deepEqual(await verdicts(), { d: '' });
});

test('automatic: it can be stopped while it chooses', async () => {
  await addDataset('d');
  await serve({ first: good, second: good, third: good });
  const { id } = await makeAutopilot(AUTOMATIC);
  const release = ai.hold();
  const running = processTask(id);
  await ai.waitFor(1);
  await call('PATCH', 'tasks/[taskId]', { status: 3 }, { params: { taskId: id } });
  release();
  await running;
  assert.equal((await getTask(id)).status, 3);
  assert.deepEqual(asked(), [undefined]);
});

test('automatic: the estimate includes the choice', () => {
  const chosen = estimateCalls(1000, 2);
  const automatic = estimateCalls(1000, 0);
  assert.deepEqual([automatic.min, automatic.max - chosen.max, automatic.lowestLimit], [2000, 30, 181]);
});

/** A text file in the project, whose blocks have these names. Each block gives two questions, "x one?" and "x two?" */
const addFile = async (id, blocks, { fileName = `${id}.md`, content } = {}) => {
  fs.mkdirSync(path.join(project, 'files'), { recursive: true });
  fs.writeFileSync(
    path.join(project, 'files', fileName),
    content ?? blocks.map(name => `BLOCK ${name}.`).join('\n---\n')
  );
  const file = { projectId, fileName, fileExt: path.extname(fileName), path: 'x', size: 1, md5: id };
  await db.uploadFiles.create({ data: { ...file, id } });
};
/** One request at a time, and blocks that end at "---" */
const configureFiles = (more = {}) => {
  const config = { splitType: 'custom', customSeparator: '---', questionGenerationLength: 4, concurrencyLimit: 1 };
  const text = JSON.stringify({ ...config, questionMaskRemovingProbability: 0, ...more });
  fs.writeFileSync(path.join(project, 'task-config.json'), text);
};
const STEPS = {
  tree: /Domain Classification Expert|Domain Tree Revision Expert/,
  questions: /Text Question Generation Expert/,
  labels: /Label Matching Expert/,
  cot: /Reverse Engineering Expert/,
  answer: /Fine-tuning Dataset Generation Expert/,
  plant: /Writer of test items/,
  queries: /Web Research Planner/,
  page: /Web Page Checker/
};
const stepOf = ({ messages }) => Object.keys(STEPS).find(name => STEPS[name].test(JSON.stringify(messages))) ?? 'judge';
const steps = () => ai.requests.map(({ body }) => stepOf(body));
const countOf = name => steps().filter(step => step === name).length;
/** An AI that does every step well. Another answer can be given for some requests */
const author =
  (special = () => undefined) =>
  body => {
    const given = special(body, stepOf(body));
    if (given !== undefined) return given;
    const text = JSON.stringify(body.messages);
    const block = text.match(/BLOCK ([\w-]+)/)?.[1];
    return {
      tree: '[{"label":"1 Topic"}]',
      questions: JSON.stringify([`${block} one?`, `${block} two?`]),
      labels: '[]',
      cot: 'a thought',
      answer: `answer from ${block}`,
      plant: PLANTED,
      queries: '{"queries":[{"text":"durian","language":"en"}]}',
      page: JSON.stringify({ relevant: !text.includes('OFF TOPIC') }),
      judge: text.includes('PLANTED error') ? WRONG : OK
    }[stepOf(body)];
  };
const forFiles = (fileIds, { detail, ...more } = {}) => ({ detail: { fileIds, ...detail }, ...more });
const questionsOf = async where =>
  (await db.questions.findMany({ where, orderBy: { question: 'asc' } })).map(({ question }) => question);

test('files: the blocks of a small part are spread over all documents', () => {
  const blocks = (fileId, count) =>
    Array.from({ length: count }, (_, i) => ({ fileId, name: `${fileId}-part-${i + 1}` }));
  const names = spreadBlocks([...blocks('long', 12), ...blocks('short', 1)]).map(({ name }) => name);
  assert.equal(new Set(names).size, 13);
  assert.deepEqual(names.slice(0, 2).sort(), ['long-part-1', 'short-part-1']);
  const parts = names.slice(0, 5).filter(name => name.startsWith('long'));
  // Both halves, also with "part-10" after "part-9"
  assert.deepEqual(parts, ['long-part-1', 'long-part-9', 'long-part-5', 'long-part-3']);
});

test('files: what is there costs its answers and its judging', () => {
  assert.equal(callsToFinish({ questions: 10, datasets: 4 }), 90);
});

test('files: one file goes from its text to judged datasets, and the rest of the project stays as it is', async () => {
  configureFiles();
  await addFile('old', ['old']);
  await db.chunks.create({
    data: {
      id: 'old-c',
      projectId,
      fileId: 'old',
      fileName: 'old.md',
      name: 'old-part-1',
      content: 'x',
      summary: '',
      size: 1
    }
  });
  const waiting = { projectId, chunkId: 'old-c', label: 'l' };
  await db.questions.create({ data: { ...waiting, id: 'waiting', question: 'a two?' } });
  await addDataset('unreviewed');
  await addFile('new', ['a', 'b']);
  ai.reply = author();
  const task = await runAutopilot(forFiles(['new']));
  assert.equal(task.status, 1, task.note);
  const { blocks, questions, answers, duplicates, passed, stoppedBy } = task.detail;
  assert.deepEqual([blocks, questions, answers], [{ done: 2, total: 2 }, 4, 4]);
  assert.deepEqual([duplicates, passed, stoppedBy], [0, 4, '']);
  assert.deepEqual(['tree', 'questions', 'answer'].map(countOf), [1, 2, 4]);
  assert.equal(task.detail.calls, ai.requests.length);
  const made = await db.datasets.findMany({ where: { id: { not: 'unreviewed' } } });
  assert.deepEqual(
    made.map(({ aiReview, cot }) => [aiReview, cot]),
    Array(4).fill(['passed', 'a thought'])
  );
  assert.equal((await get('unreviewed')).aiReview, '');
  assert.deepEqual(await questionsOf({ answered: false }), ['a two?']);
  assert.equal((await db.tags.findMany()).length, 1);
  const left = await countLeft(projectId, task.detail);
  assert.deepEqual(left, { files: 0, blocks: 0, questions: 0, datasets: 0 });
});

test('files: a run that ends anywhere goes on without doing anything twice', async () => {
  configureFiles();
  await addFile('f', ['a', 'b']);
  ai.reply = author();
  await runAutopilot(forFiles(['f']));
  const total = ai.requests.length;
  assert.equal(total, 21);
  for (let nth = 1; nth <= total; nth++) {
    await db.task.deleteMany();
    await db.datasets.deleteMany();
    await db.questions.deleteMany();
    await db.chunks.deleteMany();
    await db.tags.deleteMany();
    ai.requests.length = 0;
    const { id, note: settings } = await makeAutopilot(forFiles(['f']));
    let release;
    ai.reply = body => {
      if (ai.requests.length === nth - 1) release = ai.hold();
      return author()(body);
    };
    if (nth === 1) release = ai.hold();
    const running = processTask(id);
    await ai.waitFor(nth);
    // As after a crash: the task still counts as running, and this process knows nothing of it
    await call('PATCH', 'tasks/[taskId]', { status: 3 }, { params: { taskId: id } });
    release();
    await running;
    assert.equal((await getTask(id)).status, 3);
    ai.reply = author();
    await db.task.update({ where: { id }, data: { status: 0, note: settings } });
    await processTask(id);
    const { status, note, detail } = await getTask(id);
    assert.equal(status, 1, `${nth}: ${note}`);
    assert.equal(detail.passed, 4, `${nth}`);
    // The one that was cut off, and the one before it when both belong together
    assert.ok(ai.requests.length <= total + 2, `${nth}: ${ai.requests.length}`);
    assert.equal(await db.chunks.count(), 2);
    assert.equal(await db.datasets.count(), 4);
  }
});

test('files: an answer that was saved just before a crash is not made again', async () => {
  configureFiles();
  await addFile('f', ['a']);
  ai.reply = author();
  await runAutopilot(forFiles(['f']));
  await db.questions.updateMany({ data: { answered: false } });
  const before = countOf('answer');
  await runAutopilot(forFiles(['f']));
  assert.deepEqual([countOf('answer'), await db.datasets.count()], [before, 2]);
  assert.deepEqual(await questionsOf({ answered: false }), []);
});

test('files: a small limit finishes a part of every document, and going on ends with nothing left', async () => {
  configureFiles();
  const blocks = name => Array.from({ length: 12 }, (_, i) => `${name}${i}`);
  await addFile('f', blocks('a'));
  await addFile('g', blocks('b'));
  ai.reply = author();
  // The exam is reserved with 150
  let task = await runAutopilot(forFiles(['f', 'g'], { maxCalls: 230 }));
  assert.deepEqual([task.status, task.detail.stoppedBy], [1, 'limit'], task.note);
  assert.ok(ai.requests.length <= 230);
  assert.ok(task.detail.passed > 0);
  assert.match(task.note, /limit of 230/);
  const chunks = await db.chunks.findMany({ where: { Questions: { some: {} } } });
  assert.deepEqual([...new Set(chunks.map(({ fileId }) => fileId))].sort(), ['f', 'g']);
  // What was begun is finished
  const left = await countLeft(projectId, task.detail);
  assert.deepEqual([left.files, left.questions, left.datasets], [0, 0, 0]);
  assert.equal(left.blocks, 24 - chunks.length);

  const { fileIds, emptyBlocks } = task.detail;
  task = await runAutopilot(forFiles(fileIds, { detail: { emptyBlocks }, maxCalls: 5000 }));
  assert.equal(task.detail.stoppedBy, '');
  assert.deepEqual(await countLeft(projectId, task.detail), { files: 0, blocks: 0, questions: 0, datasets: 0 });
  assert.equal(countOf('questions'), 24);
  assert.equal(await db.datasets.count({ where: { aiReview: 'passed' } }), 48);
});

test('files: a block that costs more than the limit is still begun when nothing else waits', async () => {
  configureFiles();
  await addFile('f', ['a'], { content: `BLOCK a. ${'x'.repeat(2000)}` });
  ai.reply = author();
  const { detail } = await runAutopilot(forFiles(['f'], { maxCalls: 300 }));
  assert.deepEqual([detail.passed, detail.stoppedBy], [2, '']);
});

test('files: a question that is there already goes, and its block is not asked again', async () => {
  configureFiles();
  await addFile('old', ['old']);
  await db.chunks.create({
    data: {
      id: 'old-c',
      projectId,
      fileId: 'old',
      fileName: 'old.md',
      name: 'old-part-1',
      content: 'x',
      summary: '',
      size: 1
    }
  });
  for (const question of ['a one?', 'a two?'])
    await db.questions.create({ data: { projectId, chunkId: 'old-c', label: 'l', question, answered: true } });
  await addFile('f', ['a', 'none', 'b']);
  ai.reply = author((body, step) =>
    step === 'questions' && JSON.stringify(body).includes('BLOCK none') ? '[]' : undefined
  );
  const { detail } = await runAutopilot(forFiles(['f']));
  assert.deepEqual([detail.duplicates, detail.questions, detail.answers, detail.passed], [2, 2, 2, 2]);
  assert.equal(detail.emptyBlocks.length, 2);
  assert.equal((await countLeft(projectId, detail)).blocks, 0);
  const before = countOf('questions');
  await runAutopilot(forFiles(['f'], { detail: { emptyBlocks: detail.emptyBlocks } }));
  assert.equal(countOf('questions'), before);
});

test('files: one that cannot be read is named, and the others go on', async () => {
  configureFiles();
  await addFile('scan', [], { fileName: 'scan.pdf', content: makePdf() });
  await addFile('broken', [], { fileName: 'broken.pdf', content: 'no pdf' });
  await addFile('blank', [], { content: ' \n---\n ' });
  await addFile('f', ['a']);
  ai.reply = author();
  const { status, detail } = await runAutopilot(forFiles(['scan', 'broken', 'blank', 'f']));
  assert.deepEqual([status, detail.passed], [1, 2]);
  assert.deepEqual(detail.unreadable.map(({ name }) => name).sort(), ['blank.md', 'broken.pdf', 'scan.pdf']);
  assert.equal((await countLeft(projectId, detail)).files, 0);
  assert.equal(await db.chunks.count(), 1);

  const before = ai.requests.length;
  const failed = await runAutopilot(forFiles(['scan', 'blank']));
  assert.equal(failed.status, 2);
  assert.match(failed.note, /blank\.md, scan\.pdf/);
  assert.equal(failed.detail.unreadable.length, 2);
  assert.equal((await countLeft(projectId, failed.detail)).files, 0);
  await call('POST', 'autopilot', { ...START, continueTaskId: failed.id }, { status: 400 });
  assert.equal(ai.requests.length, before);
});

test('files: without a usable domain tree the run goes on, and tells it', async () => {
  configureFiles();
  await addFile('f', ['a']);
  ai.reply = author((body, step) => (step === 'tree' ? 'no list' : undefined));
  const { status, detail } = await runAutopilot(forFiles(['f']));
  assert.deepEqual([status, detail.passed, detail.tree], [1, 2, 'failed']);
});

test('files: a block that fails is left for the next run, and a run that makes nothing fails', async () => {
  configureFiles();
  await addFile('f', ['a', 'b']);
  const refused = { status: 400, text: '{"error":{"message":"filtered"}}' };
  ai.reply = author((body, step) =>
    step === 'questions' && JSON.stringify(body).includes('BLOCK a') ? refused : undefined
  );
  const { status, detail } = await runAutopilot(forFiles(['f']));
  assert.deepEqual([status, detail.passed, detail.notMade], [1, 2, 1]);
  assert.match(detail.makeError, /filtered/);
  assert.equal((await countLeft(projectId, detail)).blocks, 1);

  await addFile('g', ['c']);
  ai.reply = () => refused;
  const failed = await runAutopilot(forFiles(['g']));
  assert.equal(failed.status, 2);
  assert.match(failed.note, /filtered/);
});

test('files: a PDF with a text goes through with the settings of a new project', async () => {
  fs.writeFileSync(path.join(project, 'task-config.json'), JSON.stringify(DEFAULT_SETTINGS));
  await addFile('f', [], { fileName: 'f.pdf', content: makePdf(1, 'BLOCK a. The library opens at nine.') });
  ai.reply = author();
  const { status, note, detail } = await runAutopilot(forFiles(['f']));
  assert.deepEqual([status, detail.passed, detail.unreadable], [1, 2, []], note);
  assert.match((await db.chunks.findFirst()).content, /The library opens at nine/);
});

test('files: a block that somebody else asks about meanwhile is not asked again', async () => {
  configureFiles();
  await addFile('f', ['a', 'b']);
  ai.reply = author();
  const { id } = await makeAutopilot(forFiles(['f']));
  let isAdded = false;
  ai.reply = async body => {
    if (stepOf(body) === 'questions' && !isAdded) {
      isAdded = true;
      const chunk = await db.chunks.findFirst({ where: { content: { contains: 'BLOCK b' } } });
      await db.questions.create({ data: { projectId, chunkId: chunk.id, label: 'l', question: 'by a person?' } });
    }
    return author()(body);
  };
  await processTask(id);
  const { detail } = await getTask(id);
  assert.deepEqual([countOf('questions'), detail.blocks, detail.passed], [1, { done: 2, total: 2 }, 3]);
});

test('files: judges that fail the exam leave the answers for other judges', async () => {
  configureFiles();
  await addFile('f', ['a', 'b', 'c', 'd', 'e']);
  ai.reply = author((body, step) => (step === 'judge' ? OK : undefined));
  const { status, detail } = await runAutopilot(forFiles(['f'], { detail: { exam: null } }));
  assert.equal(status, 2);
  const left = await countLeft(projectId, detail);
  assert.deepEqual(left, { files: 0, blocks: 0, questions: 0, datasets: 10 });
  ai.reply = author();
  const { detail: next } = await runAutopilot(forFiles(['f'], { detail: { exam: null } }));
  assert.deepEqual([next.passed, countOf('answer')], [10, 10]);
});

test('files: other work on the questions ends first, and none begins meanwhile', async () => {
  configureFiles();
  await addFile('f', ['a']);
  const other = await makeTask({ taskType: 'answer-generation' });
  ai.reply = author();
  const { id } = await makeAutopilot(forFiles(['f']));
  const running = processTask(id);
  await sleep(300);
  assert.deepEqual([(await getTask(id)).detail.step, ai.requests.length, await db.chunks.count()], ['wait', 0, 0]);
  for (const taskType of ['question-generation', 'answer-generation'])
    await call('POST', 'tasks', { taskType, modelConfigId: 'writer', language: 'en' }, { status: 409 });
  await db.task.update({ where: { id: other.id }, data: { status: 1 } });
  await running;
  assert.equal((await getTask(id)).detail.passed, 2);
});

test('a run without files leaves other work alone', async () => {
  await makeAutopilot();
  ai.reply = author();
  const { data } = await call('POST', 'tasks', { taskType: 'question-generation', modelConfigId: 'writer' });
  await ended(data.id);
});

test('files: the API starts a run, tells what is left, and goes on with it', async () => {
  configureFiles();
  await addFile('f', ['a', 'b']);
  await addFile('scan', [], { fileName: 'scan.pdf', content: makePdf() });
  await db.projects.create({ data: { id: 'p2', name: 'p2', description: '', ownerId: 'u' } });
  await db.uploadFiles.create({
    data: { id: 'far', projectId: 'p2', fileName: 'x.md', fileExt: '.md', path: 'x', size: 1, md5: 'x' }
  });
  const files = { ...START, fileIds: ['f', 'scan'] };
  await call('POST', 'autopilot', { ...files, fileIds: ['f', 'far'] }, { status: 404 });
  await call('POST', 'autopilot', { ...files, fileIds: [] }, { status: 400 });
  await call('POST', 'autopilot', { ...files, fileIds: 'f' }, { status: 400 });
  await call('POST', 'autopilot', { ...files, maxCalls: 499 }, { status: 400 });
  assert.equal(await db.task.count(), 0);

  ai.reply = author((body, step) =>
    step === 'questions' && JSON.stringify(body).includes('BLOCK a') ? { status: 400, text: '{}' } : undefined
  );
  const { task } = await call('POST', 'autopilot', files, { status: 201 });
  await ended(task.id);
  const shown = await call('GET', 'autopilot');
  assert.deepEqual(shown.filesLeft, { files: 0, blocks: 1, questions: 0, datasets: 0 });
  // Judging other datasets in between does not take the files away
  await addDataset('other');
  ai.reply = () => OK;
  const between = await call('POST', 'autopilot', START, { status: 201 });
  await ended(between.task.id);
  const after = await call('GET', 'autopilot');
  assert.deepEqual([after.task.id, after.filesTaskId, after.filesLeft], [between.task.id, task.id, shown.filesLeft]);

  ai.reply = author();
  const next = await call('POST', 'autopilot', { ...START, continueTaskId: task.id }, { status: 201 });
  const { detail } = await ended(next.task.id);
  assert.deepEqual([detail.fileIds, detail.passed], [['f'], 2]);
  assert.deepEqual((await call('GET', 'autopilot')).filesLeft, { files: 0, blocks: 0, questions: 0, datasets: 0 });
  await call('POST', 'autopilot', { ...START, continueTaskId: next.task.id }, { status: 400 });
  await call('POST', 'autopilot', { ...START, continueTaskId: 'gone' }, { status: 404 });
});

/** The web, as { 'http://host/path': html or a function }. Names that are not in it do not exist */
let web;
let visited;
let webServer;
afterEach(() => {
  mock.restoreAll();
  for (const name of ['SEARXNG_URL', 'CRAWL4AI_URL', 'CRAWL4AI_API_TOKEN']) delete process.env[name];
  webServer?.close();
  webServer?.closeAllConnections();
  webServer = undefined;
});
const LONG = 'This sentence makes the page long enough. '.repeat(15);
const pageOf = (name, more = '') => `<title>${name}</title><main><p>BLOCK ${name}. ${more}${LONG}</p></main>`;
const wikiPage = name => ({
  title: name,
  extract: `BLOCK ${name}. ${LONG}\n\n== More ==\nText.\n\n== References ==\n`
});
/**
 * Puts a web in place of the real one, and a SearXNG that finds what it holds
 * @param {object} pages
 * @param {object} [options]
 * @param {(url: URL) => object} [options.searxng] its answer, or { status }. Without it, SearXNG is not set up
 * @param {(body: object, headers: object) => object} [options.crawl] what Crawl4AI answers, or { status }
 * @param {number} [options.busy] how often Wikipedia first asks to come back later
 * @param {object} [options.wiki] the pages of Wikipedia by their titles
 */
const openWeb = async (pages, { searxng, crawl, wiki = {}, busy = 0 } = {}) => {
  web = pages;
  visited = [];
  const wikipedia = url => {
    const { srsearch, titles } = Object.fromEntries(url.searchParams);
    if (srsearch) return { query: { search: Object.keys(wiki).map(title => ({ title })) } };
    return { query: { pages: [wiki[titles] ?? { title: titles, missing: true }] } };
  };
  webServer = http.createServer(async (req, res) => {
    const send = (status, type, body) => res.writeHead(status, { 'content-type': type }).end(body);
    if (req.url === '/md') {
      visited.push('crawl4ai');
      const answer = await crawl(JSON.parse((await req.toArray()).join('')), req.headers);
      return send(answer.status ?? 200, 'application/json', JSON.stringify(answer));
    }
    if (!req.headers['x-real-url']) {
      visited.push('searxng');
      const answer = await searxng(new URL(req.url, 'http://searxng'));
      return send(answer.status ?? 200, 'application/json', JSON.stringify(answer));
    }
    const url = new URL(req.headers['x-real-url']);
    if (url.pathname !== '/robots.txt') visited.push(url.href);
    if (url.hostname === 'en.wikipedia.org' && busy-- > 0) return res.writeHead(429, { 'retry-after': '0' }).end();
    if (url.hostname === 'en.wikipedia.org') return send(200, 'application/json', JSON.stringify(wikipedia(url)));
    const page = web[url.href];
    if (page === undefined) return send(404, 'text/html', 'no');
    if (page.to) return res.writeHead(302, { location: page.to }).end();
    send(
      200,
      url.pathname === '/robots.txt' ? 'text/plain' : 'text/html',
      typeof page === 'function' ? await page() : page
    );
  });
  await new Promise(resolve => webServer.listen(0, '127.0.0.1', resolve));
  const { port } = webServer.address();
  const { request } = http;
  const toServer = (url, options) =>
    request({
      hostname: '127.0.0.1',
      port,
      path: '/',
      agent: false,
      signal: options.signal,
      headers: { ...options.headers, 'x-real-url': url.href }
    });
  // What the AI and SearXNG are asked goes through fetch, which this does not touch
  mock.method(http, 'request', toServer);
  mock.method(https, 'request', toServer);
  delete process.env.SEARXNG_URL;
  if (searxng) process.env.SEARXNG_URL = `http://127.0.0.1:${port}/`;
  if (crawl)
    Object.assign(process.env, { CRAWL4AI_URL: `http://127.0.0.1:${port}`, CRAWL4AI_API_TOKEN: 'crawl-secret' });
  configureFiles();
};
const finds =
  (...urls) =>
  () => ({ results: urls.map(url => ({ url, title: url })) });
const forTopic = (more = {}) => ({
  maxCalls: 5000,
  detail: { fileIds: [], web: { topic: 'growing durian', maxPages: 2, sites: [], ...more } }
});
const filesOf = async () => {
  const rows = await db.uploadFiles.findMany({ orderBy: { fileName: 'asc' } });
  return rows.map(({ fileName, sourceUrl }) => [fileName, sourceUrl]);
};

test('web: a topic becomes documents with their addresses, and judged datasets', async () => {
  const pages = { 'http://a.com/x': pageOf('a'), 'https://b.com/': pageOf('b'), 'http://c.com/': pageOf('c') };
  let asked;
  const searxng = url => {
    asked = Object.fromEntries(url.searchParams);
    return finds('http://a.com/x#part', 'http://a.com/x?utm_source=s', 'https://b.com', 'http://c.com/')();
  };
  await openWeb(pages, { searxng });
  ai.reply = author();
  const { status, note, detail } = await runAutopilot(forTopic());
  assert.equal(status, 1, note);
  assert.deepEqual([asked.q, asked.format, asked.language], ['durian', 'json', 'en']);
  assert.deepEqual(await filesOf(), [
    ['a.md', 'http://a.com/x'],
    ['b.md', 'https://b.com/']
  ]);
  // No more than was asked for
  assert.ok(!visited.includes('http://c.com/'));
  assert.deepEqual([detail.passed, detail.web.source, detail.web.isDone], [4, 'searxng', true]);
  assert.equal(detail.calls, ai.requests.length);
  assert.match(fs.readFileSync(path.join(project, 'files', 'a.md'), 'utf8'), /^# a\n\nBLOCK a\./);
  assert.ok(!(await db.datasets.findMany()).some(({ chunkContent }) => chunkContent.includes('http')));
});

test('web: pages that are no use are skipped and counted', async () => {
  const pages = {
    'http://off.com/': pageOf('off', 'OFF TOPIC '),
    'http://short.com/': '<p>short</p>',
    'http://no.com/robots.txt': 'User-agent: *\nDisallow: /',
    'http://no.com/x': pageOf('no'),
    'http://a.com/': pageOf('a'),
    'http://moved.com/': { to: 'http://a.com/' },
    'http://copy.com/': pageOf('a')
  };
  const searxng = finds(
    ...['http://off.com/', 'http://short.com/', 'http://gone.com/', 'http://no.com/x', 'http://a.com/'],
    ...['http://moved.com/', 'http://copy.com/', 'http://10.0.0.1:8080/admin', 'javascript:alert(1)']
  );
  await openWeb(pages, { searxng });
  ai.reply = author();
  const { status, detail } = await runAutopilot(forTopic({ maxPages: 5 }));
  assert.equal(status, 1);
  const { offTopic, unreadable, failed } = detail.web;
  // Gone, too short, not for programs, and one in the own network
  assert.deepEqual([offTopic, unreadable, failed], [1, 4, 0]);
  assert.deepEqual(await filesOf(), [['a.md', 'http://a.com/']]);
  assert.ok(!visited.includes('http://no.com/x'));
  assert.equal(countOf('page'), 2);
});

test('web: Wikipedia helps when SearXNG does not', async () => {
  const wiki = { Durian: wikiPage('Durian') };
  for (const [name, searxng, expected] of [
    ['not set up', undefined, ''],
    ['without JSON', () => ({ status: 403 }), /json/i],
    ['blocked', () => ({ results: [], unresponsive_engines: [['google', 'Suspended: CAPTCHA']] }), /google/],
    ['nothing found', () => ({ results: [] }), ''],
    ['nothing usable', finds('http://gone.com/'), '']
  ]) {
    for (const table of ['datasets', 'questions', 'chunks', 'uploadFiles']) await db[table].deleteMany();
    await openWeb({}, { searxng, wiki });
    ai.reply = author();
    const { status, note, detail } = await runAutopilot(forTopic());
    assert.equal(status, 1, `${name}: ${note}`);
    assert.equal(detail.web.source, 'wikipedia', name);
    if (expected) assert.match(detail.web.searchError, expected, name);
    else assert.equal(detail.web.searchError, '', name);
    assert.deepEqual(await filesOf(), [['Durian.md', 'https://en.wikipedia.org/wiki/Durian']]);
    mock.restoreAll();
    webServer.close();
  }
  const text = fs.readFileSync(path.join(project, 'files', 'Durian.md'), 'utf8');
  assert.match(text, /\n## More\nText\.$/);
});

test('web: only the chosen sites, and no Wikipedia when it is not one of them', async () => {
  let asked;
  const searxng = url => {
    asked = url.searchParams.get('q');
    return finds('http://a.com/', 'http://www.doa.go.th/')();
  };
  await openWeb({ 'http://a.com/': pageOf('a'), 'http://www.doa.go.th/': pageOf('doa') }, { searxng });
  ai.reply = author();
  await runAutopilot(forTopic({ sites: ['go.th', 'ac.th'] }));
  assert.equal(asked, 'durian (site:go.th OR site:ac.th)');
  assert.deepEqual(await filesOf(), [['doa.md', 'http://www.doa.go.th/']]);

  const failed = await runAutopilot(forTopic({ sites: ['other.org'] }));
  assert.equal(failed.status, 2);
  assert.match(failed.note, /No new page/);
  assert.ok(!visited.some(url => url.includes('wikipedia')));
});

test('web: the same topic again finds other pages, also with the same title', async () => {
  const pages = { 'http://a.com/': pageOf('a'), 'http://b.com/': pageOf('a', 'Another text. ') };
  await openWeb(pages, { searxng: finds('http://a.com/', 'http://b.com/') });
  ai.reply = author();
  await runAutopilot(forTopic({ maxPages: 1 }));
  await runAutopilot(forTopic({ maxPages: 1 }));
  assert.deepEqual(await filesOf(), [
    ['a (2).md', 'http://b.com/'],
    ['a.md', 'http://a.com/']
  ]);
  const { status, note } = await runAutopilot(forTopic({ maxPages: 1 }));
  assert.equal(status, 2);
  assert.match(note, /No new page/);
});

test('web: any title gives a file name that every system accepts', async () => {
  const title = 'ทุเรียน/หมอนทอง: "ดี?" '.repeat(20);
  await openWeb(
    { 'http://a.com/': pageOf('x').replace('<title>x', `<title>${title}`) },
    { searxng: finds('http://a.com/') }
  );
  ai.reply = author();
  assert.equal((await runAutopilot(forTopic())).status, 1);
  const [[name]] = await filesOf();
  assert.ok(Buffer.byteLength(name) < 240 && !/[\\/:*?"<>|]/.test(name), name);
  assert.ok(fs.existsSync(path.join(project, 'files', name)));
});

test('web: a run that ends anywhere goes on without doing anything twice', async () => {
  const pages = {
    'http://off.com/': pageOf('off', 'OFF TOPIC '),
    'http://a.com/': pageOf('a'),
    'http://b.com/': pageOf('b')
  };
  await openWeb(pages, { searxng: finds(...Object.keys(pages)) });
  const reset = async () => {
    for (const table of ['task', 'datasets', 'questions', 'chunks', 'tags', 'uploadFiles'])
      await db[table].deleteMany();
    ai.requests.length = 0;
    visited.length = 0;
  };
  for (let nth = 1; nth <= 5; nth++) {
    await reset();
    const { id, note: settings } = await makeAutopilot(forTopic());
    let release;
    ai.reply = body => {
      if (ai.requests.length === nth - 1) release = ai.hold();
      return author()(body);
    };
    if (nth === 1) release = ai.hold();
    const running = processTask(id);
    await ai.waitFor(nth);
    await call('PATCH', 'tasks/[taskId]', { status: 3 }, { params: { taskId: id } });
    release();
    await running;
    ai.reply = author();
    await db.task.update({ where: { id }, data: { status: 0, note: settings } });
    await processTask(id);
    const { status, note, detail } = await getTask(id);
    assert.equal(status, 1, `${nth}: ${note}`);
    assert.deepEqual([detail.passed, detail.web.offTopic, detail.web.unreadable], [4, 1, 0], `${nth}`);
    assert.equal((await filesOf()).length, 2);
    assert.ok(countOf('queries') + countOf('page') <= 5, `${nth}`);
  }
});

test('web: a stop during a page ends the run, and does not count the page', async () => {
  let id;
  const slow = async () => {
    await call('PATCH', 'tasks/[taskId]', { status: 3 }, { params: { taskId: id } });
    await sleep(100);
    return pageOf('a');
  };
  await openWeb({ 'http://a.com/': slow }, { searxng: finds('http://a.com/') });
  ai.reply = author();
  ({ id } = await makeAutopilot(forTopic()));
  await processTask(id);
  const { status, detail } = await getTask(id);
  assert.deepEqual([status, detail.web.unreadable, detail.web.next], [3, 0, 0]);
});

test('web: an AI that does not answer ends the run, and one bad answer does not', async () => {
  const urls = Array.from({ length: 12 }, (_, i) => `http://p${i}.com/`);
  const pages = Object.fromEntries(urls.map((url, i) => [url, pageOf(`p${i}`)]));
  await openWeb(pages, { searxng: finds(...urls) });
  const refused = { status: 400, text: '{"error":{"message":"filtered"}}' };
  ai.reply = author((body, step) => (step === 'page' ? refused : undefined));
  const failed = await runAutopilot(forTopic({ maxPages: 10 }));
  assert.equal(failed.status, 2);
  assert.match(failed.note, /filtered/);
  assert.equal(countOf('page'), 10);

  ai.reply = author((body, step) =>
    step === 'page' && JSON.stringify(body).includes('BLOCK p0.') ? refused : undefined
  );
  const { status, detail } = await runAutopilot(forTopic());
  assert.deepEqual([status, detail.web.failed, (await filesOf()).length], [1, 1, 2]);
});

test('web: the API starts a search, and refuses one that cannot work', async () => {
  await openWeb({ 'http://a.com/': pageOf('a') }, { searxng: finds('http://a.com/') });
  ai.reply = author();
  assert.equal((await call('GET', 'autopilot')).hasSearxng, true);
  const search = { ...START, maxCalls: 1000, topic: ' durian ', maxPages: 1, sites: 'a.com, *.go.th' };
  for (const wrong of [
    { topic: ' ' },
    { topic: 5 },
    { topic: 'x'.repeat(301) },
    { maxPages: 0 },
    { maxPages: 51 },
    { maxPages: '5' },
    { sites: 'not a site' },
    { sites: 5 },
    { maxCalls: 400 }
  ])
    await call('POST', 'autopilot', { ...search, ...wrong }, { status: 400 });
  const { task } = await call('POST', 'autopilot', search, { status: 201 });
  const { status, note, detail } = await ended(task.id);
  assert.equal(status, 1, note);
  const { topic, maxPages, sites } = JSON.parse(typeof detail === 'string' ? detail : JSON.stringify(detail)).web;
  assert.deepEqual([topic, maxPages, sites], ['durian', 1, ['a.com', 'go.th']]);

  // Without SearXNG the sites have nothing to work on
  delete process.env.SEARXNG_URL;
  assert.equal((await call('GET', 'autopilot')).hasSearxng, false);
  await call('POST', 'autopilot', { ...search, sites: 'go.th' }, { status: 400 });
});

test('web: a search without a result does not hide the files of an earlier run', async () => {
  await openWeb({});
  await addFile('f', ['a']);
  const earlier = await makeAutopilot(forFiles(['f']), { status: 3 });
  ai.reply = author();
  assert.equal((await runAutopilot(forTopic())).status, 2);
  const { filesTaskId, filesLeft } = await call('GET', 'autopilot');
  assert.deepEqual([filesTaskId, filesLeft.files], [earlier.id, 1]);
});

test('web: the rules of a robots.txt', async () => {
  const { mayRead } = await import('@/lib/services/autopilot/web-search');
  const rules = `# comment
User-agent: SomeBot
Disallow: /

User-agent: *
User-agent: Other
Disallow: /private
Allow: /private/open
Disallow: /*.php$
Disallow:
`;
  for (const [address, expected] of Object.entries({
    '/': true,
    '/private': false,
    '/private/x': false,
    '/private/open/x': true,
    '/a/b.php': false,
    '/a/b.php?x=1': true
  }))
    assert.equal(mayRead(rules, address), expected, address);
  assert.equal(mayRead('User-agent: DatasetAutopilot\nDisallow: /\nUser-agent: *\nAllow: /', '/x'), false);
  assert.equal(mayRead('<html>not found</html>', '/x'), true);
  // Takes no time, whatever it says
  assert.equal(mayRead(`User-agent: *\nDisallow: ${'*a'.repeat(5000)}b`, `/${'a'.repeat(5000)}`), true);
});

test('web: the prompts hold the texts as they are, in every language', async () => {
  const { getSearchQueriesPrompt } = await import('@/lib/llm/prompts/searchQueries');
  const { getPageCheckPrompt } = await import('@/lib/llm/prompts/pageCheck');
  for (const language of ['zh-CN', 'en', 'tr', 'th']) {
    const queries = await getSearchQueriesPrompt(language, { topic: 'T $& {{x}}' }, projectId);
    for (const part of ['T $& {{x}}', '"queries"', '"language"']) assert.ok(queries.includes(part), language);
    const check = await getPageCheckPrompt(language, { topic: 'T', title: 'TITLE', text: 'S $&' }, projectId);
    for (const part of ['TITLE', 'S $&', '"relevant"']) assert.ok(check.includes(part), language);
  }
});

test('web: Crawl4AI reads the pages that show nothing without a browser, and no others', async () => {
  const pages = {
    'http://script.com/': '<title>Shell</title><div id="app"></div>',
    'http://a.com/': pageOf('a'),
    'http://no.com/robots.txt': 'User-agent: *\nDisallow: /',
    'http://no.com/': '<p>short</p>'
  };
  const asked = [];
  const crawl = ({ url }, { authorization }) => {
    asked.push([url, authorization]);
    return { markdown: `BLOCK script. A [link](http://x.com/y) ![pic](http://x.com/z.png)${LONG}` };
  };
  const searxng = finds(...['http://script.com/', 'http://a.com/', 'http://no.com/', 'http://gone.com/']);
  await openWeb(pages, { searxng, crawl });
  ai.reply = author();
  const { status, detail } = await runAutopilot(forTopic({ maxPages: 4 }));
  assert.deepEqual([status, detail.web.unreadable, detail.web.crawlError], [1, 2, '']);
  assert.deepEqual(asked, [['http://script.com/', 'Bearer crawl-secret']]);
  assert.deepEqual(await filesOf(), [
    ['Shell.md', 'http://script.com/'],
    ['a.md', 'http://a.com/']
  ]);
  assert.match(fs.readFileSync(path.join(project, 'files', 'Shell.md'), 'utf8'), /BLOCK script\. A link This/);
});

test('web: of an endless page that Crawl4AI reads only the start is kept', async () => {
  const pages = { 'http://script.com/': '<title>Shell</title><div></div>' };
  const picture = `![x](data:image/png;base64,${'A'.repeat(600000)})`;
  const crawl = () => ({ markdown: `${picture}BLOCK ${'word '.repeat(200000)}` });
  await openWeb(pages, { searxng: finds(...Object.keys(pages)), crawl });
  ai.reply = author();
  await runAutopilot(forTopic({ maxPages: 1 }));
  const text = fs.readFileSync(path.join(project, 'files', 'Shell.md'), 'utf8');
  assert.ok(text.startsWith('# Shell\n\nBLOCK word'), text.slice(0, 100));
  assert.ok(text.length > 400000 && text.length <= 500100, `${text.length} letters`);
});

test('web: a Crawl4AI that fails is told, and the other pages are read', async () => {
  const pages = { 'http://script.com/': '<div></div>', 'http://a.com/': pageOf('a') };
  await openWeb(pages, { searxng: finds(...Object.keys(pages)), crawl: () => ({ status: 401 }) });
  ai.reply = author();
  const { status, detail } = await runAutopilot(forTopic());
  assert.deepEqual([status, detail.web.unreadable, detail.web.crawlError], [1, 1, 'Crawl4AI answered 401']);
  assert.ok(!JSON.stringify(detail).includes('crawl-secret'));
});

test('web: Wikipedia is asked again when it is busy, but not forever', async () => {
  const wiki = { Durian: wikiPage('Durian') };
  await openWeb({}, { wiki, busy: 3 });
  ai.reply = author();
  const { status, note } = await runAutopilot(forTopic());
  assert.equal(status, 1, note);
  mock.restoreAll();
  webServer.close();
  await openWeb({}, { wiki, busy: 1000 });
  const failed = await runAutopilot(forTopic());
  assert.equal(failed.status, 2);
  assert.match(failed.note, /429/);
});

test('web: Wikipedia still gets its turn after many pages that do not fit', async () => {
  const urls = Array.from({ length: 6 }, (_, i) => `http://off${i}.com/`);
  const pages = Object.fromEntries(urls.map((url, i) => [url, pageOf(`off${i}`, 'OFF TOPIC ')]));
  await openWeb(pages, { searxng: finds(...urls), wiki: { Durian: wikiPage('Durian') } });
  ai.reply = author();
  const { status, note, detail } = await runAutopilot(forTopic());
  assert.equal(status, 1, note);
  assert.deepEqual([detail.web.source, detail.web.offTopic], ['wikipedia', 4]);
});

test('web: servers that do not run are told, without their addresses', async () => {
  const pages = { 'http://script.com/': '<div></div>' };
  const closed = http.createServer();
  await new Promise(resolve => closed.listen(0, resolve));
  const { port } = closed.address();
  await new Promise(resolve => closed.close(resolve));
  for (const host of ['localhost', '127.0.0.1']) {
    const options = { searxng: finds(...Object.keys(pages)), wiki: { Durian: wikiPage('Durian') } };
    await openWeb(pages, options);
    ai.reply = author();
    process.env.CRAWL4AI_URL = `http://${host}:${port}`;
    const { web: crawled } = (await runAutopilot(forTopic())).detail;
    assert.match(crawled.crawlError, /^Crawl4AI could not be reached \(ECONNREFUSED\)$/, host);
    for (const table of ['datasets', 'questions', 'chunks', 'uploadFiles']) await db[table].deleteMany();
    process.env.SEARXNG_URL = `http://${host}:${port}`;
    const { status, detail } = await runAutopilot(forTopic());
    assert.deepEqual([status, detail.web.source], [1, 'wikipedia']);
    assert.match(detail.web.searchError, /^SearXNG could not be reached \(ECONNREFUSED\)$/, host);
    for (const table of ['datasets', 'questions', 'chunks', 'uploadFiles']) await db[table].deleteMany();
    mock.restoreAll();
    webServer.close();
  }
});

test('web: a language is understood with its country, and nothing else gets into an address', async () => {
  const hosts = [];
  await openWeb({}, { searxng: url => (hosts.push(url.searchParams.get('language')), { results: [] }) });
  const answer = languages => JSON.stringify({ queries: languages.map(language => ({ text: 'x', language })) });
  ai.reply = author((body, step) => (step === 'queries' ? answer(['pt-BR', 'zh_CN', 'TH']) : undefined));
  await runAutopilot(forTopic());
  assert.deepEqual(hosts, ['pt', 'zh', 'th']);
  ai.reply = author((body, step) => (step === 'queries' ? answer(['evil.com/']) : undefined));
  const { status, note } = await runAutopilot(forTopic());
  assert.equal(status, 2);
  assert.match(note, /expected format/);
});
