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
