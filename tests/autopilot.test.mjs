import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { startAi } from './e2e/harness.mjs';

// A throwaway database and folder, never the real ones in prisma/ and local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-autopilot-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.chdir(dir);
// Loading the recovery starts it, and it would take the tasks of the first tests
process.env.INITED = 'true';
process.env.INTERNAL_AUTH_SECRET = 'test';

const { db } = await import('@/lib/db/index');
const { createSession } = await import('@/lib/auth/session');
const { updateUnchangedDataset } = await import('@/lib/db/datasets');
const { default: LLMClient } = await import('@/lib/llm/core/index');
const { getDatasetReviewPrompt } = await import('@/lib/llm/prompts/datasetReview');
const { getPlantedErrorPrompt } = await import('@/lib/llm/prompts/plantedError');
const { judge, reviewDataset } = await import('@/lib/services/autopilot/review');
const { getSourceText } = await import('@/lib/services/datasets/source');
const { limitCalls, runTask } = await import('@/lib/services/task-context');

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
  const texts = { source: 'S $& {{answer}}', question: 'Q', answer: 'A' };
  for (const language of ['zh-CN', 'en', 'tr', 'th']) {
    const review = await getDatasetReviewPrompt(language, texts, projectId);
    for (const part of ['<source>', 'S $& {{answer}}', 'questionOk', 'correct', 'supported', 'complete', 'reason'])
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
