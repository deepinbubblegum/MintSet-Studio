// The work of people and of the AI has to survive an export, a rename, a save and a long AI call
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { startAi } from './e2e/harness.mjs';

// A throwaway database and folder, never the real ones in prisma/ and local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-fixes-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.chdir(dir);
process.env.INITED = 'true';
process.env.INTERNAL_AUTH_SECRET = 'the secret';

const { db } = await import('@/lib/db/index');
const { createSession } = await import('@/lib/auth/session');
const { extractJsonFromLLMOutput, safeParseJSON } = await import('@/lib/llm/common/util');
const { splitByTokens, splitProjectFile } = await import('@/lib/file/text-splitter');
const { replaceChunksOfFile } = await import('@/lib/db/chunks');
const { processTask } = await import('@/lib/services/tasks/index');

const projectId = 'p';
const project = path.join(dir, 'local-db', projectId);
let ai;

beforeEach(async () => {
  ai?.stop();
  ai = await startAi();
  await db.projects.deleteMany();
  await db.users.deleteMany();
  await db.users.create({ data: { id: 'u', username: 'user', passwordHash: 'x' } });
  await db.projects.create({ data: { id: projectId, name: 'p', description: '', ownerId: 'u' } });
  await db.modelConfig.create({
    data: {
      id: 'm',
      projectId,
      userId: 'u',
      providerId: 'openai',
      providerName: 'p',
      endpoint: ai.url,
      apiKey: 'key',
      modelId: 'mock',
      modelName: 'mock',
      type: 'text',
      temperature: 0,
      maxTokens: 77,
      topP: 0.4,
      topK: 0,
      status: 1
    }
  });
  await db.projectMembers.create({ data: { projectId, userId: 'u', defaultModelConfigId: 'm' } });
  await addChunk('c1');
  fs.rmSync(project, { recursive: true, force: true });
  for (const name of ['files', 'toc']) fs.mkdirSync(path.join(project, name), { recursive: true });
});
after(async () => {
  ai.stop();
  await db.$disconnect();
  process.chdir(os.tmpdir());
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const addChunk = (id, name = id) =>
  db.chunks.create({
    data: { id, projectId, name, fileId: 'f', fileName: 'doc.md', content: 'x'.repeat(600), summary: '', size: 600 }
  });
const addQuestion = data =>
  db.questions.create({ data: { projectId, chunkId: 'c1', question: 'q', label: 'l', ...data } });
const addDataset = data =>
  db.datasets.create({
    data: {
      projectId,
      questionId: 'q',
      question: 'q',
      answer: 'a',
      chunkName: 'c1',
      chunkContent: '',
      model: 'm',
      questionLabel: 'l',
      cot: '',
      ...data
    }
  });
const datasetRow = id => db.datasets.findUnique({ where: { id } });
const runTask = async taskType => {
  const data = { projectId, userId: 'u', taskType, status: 0, language: 'en', modelConfigId: 'm', modelInfo: '{}' };
  const { id } = await db.task.create({ data });
  await processTask(id);
  return db.task.findUnique({ where: { id } });
};

/** Calls the handler of a route below app/api/projects/[projectId] and gives its JSON */
const call = async (method, route, body, { params = {}, query = '' } = {}) => {
  const handlers = await import(`@/app/api/projects/[projectId]/${route}/route`);
  const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
  const request = new Request(`http://localhost/x${query}`, { method, headers, body: body && JSON.stringify(body) });
  const response = await handlers[method](request, { params: { projectId, ...params } });
  const json = await response.json();
  assert.equal(response.status, 200, JSON.stringify(json));
  return json;
};

test('the LLaMA Factory files hold the confirmed rows too', async () => {
  await addDataset({ question: 'confirmed', confirmed: true });
  await addDataset({ question: 'open' });
  const exported = async confirmedOnly => {
    await call('POST', 'llamaFactory/generate', { confirmedOnly });
    const rows = JSON.parse(fs.readFileSync(path.join(project, 'alpaca.json'), 'utf8'));
    return rows.map(({ instruction }) => instruction).sort();
  };
  assert.deepEqual(await exported(false), ['confirmed', 'open']);
  assert.deepEqual(await exported(true), ['confirmed']);
});

test('the export of questions has the labels and follows the filters of the page', async () => {
  await addQuestion({ id: 'q1', question: 'one', label: 'heart', answered: true });
  await addQuestion({ id: 'q2', question: 'two', label: 'lung' });
  const exported = async body => {
    const rows = await call('POST', 'questions/export', body);
    return rows.map(({ question, questionLabel, chunkName }) => `${question} ${questionLabel} ${chunkName}`).sort();
  };
  assert.deepEqual(await exported({}), ['one heart c1', 'two lung c1']);
  assert.deepEqual(await exported({ selectedIds: ['q2'] }), ['two lung c1']);
  for (const filters of [
    { searchTerm: 'hea' },
    { searchTerm: 'two', searchMatchMode: 'notMatch' },
    { status: 'answered' }
  ])
    assert.deepEqual(await exported({ filters }), ['one heart c1'], JSON.stringify(filters));
  assert.deepEqual(await exported({ filters: { status: 'all', sourceType: 'image' } }), []);
});

test('a tag renamed on the distillation page keeps its questions and datasets', async () => {
  await db.tags.create({ data: { id: 't', projectId, label: 'old' } });
  await addQuestion({ id: 'q1', label: 'old' });
  await addDataset({ id: 'd', questionLabel: 'old' });
  await call('PUT', 'distill/tags/[tagId]', { label: ' new ' }, { params: { tagId: 't' } });
  assert.equal((await db.questions.findUnique({ where: { id: 'q1' } })).label, 'new');
  assert.equal((await datasetRow('d')).questionLabel, 'new');
});

test('the distillation page has no questions of documents', async () => {
  await addQuestion({ id: 'q1' });
  const ids = async query => (await call('GET', 'questions/tree', undefined, { query })).map(({ id }) => id);
  const queries = ['?isDistill=true', '?isDistill=true&tag=l'];
  for (const query of queries) assert.deepEqual(await ids(query), [], query);
  await addChunk('d', 'Distilled Content');
  await addQuestion({ id: 'q2', chunkId: 'd' });
  for (const query of queries) assert.deepEqual(await ids(query), ['q2'], query);
});

describe('GA pairs', () => {
  const pair = (id, pairNumber, title) => ({
    id,
    genreTitle: title,
    genreDesc: '',
    audienceTitle: 'A',
    audienceDesc: '',
    isActive: true,
    pairNumber
  });
  beforeEach(() =>
    db.uploadFiles.create({
      data: { id: 'f', projectId, fileName: 'a.pdf', fileExt: '.pdf', path: 'x', size: 1, md5: 'x' }
    })
  );

  test('a saved list keeps the questions of the pairs that stay', async () => {
    for (const [index, id] of ['g1', 'g2', 'g3'].entries()) {
      await db.gaPairs.create({ data: { projectId, fileId: 'f', ...pair(id, index + 1, id) } });
      await addQuestion({ id: `q-${id}`, gaPairId: id });
    }
    // The id of a pair of another file is not taken over
    const file = { id: 'f2', projectId, fileName: 'b.md', fileExt: '.md', path: 'x', size: 1, md5: 'y' };
    await db.uploadFiles.create({ data: file });
    await db.gaPairs.create({ data: { projectId, fileId: 'f2', ...pair('other', 1, 'other') } });
    const updates = [pair('g3', 3, 'changed'), pair('other', 0, 'added'), pair('g2', 2, 'g2')];
    const { data } = await call('PUT', 'files/[fileId]/ga-pairs', { updates }, { params: { fileId: 'f' } });
    assert.deepEqual(
      data.map(({ pairNumber, genreTitle }) => [pairNumber, genreTitle]),
      [
        [1, 'changed'],
        [2, 'added'],
        [3, 'g2']
      ]
    );
    assert.equal((await db.gaPairs.findUnique({ where: { id: 'other' } })).genreTitle, 'other');
    const questions = await db.questions.findMany({ orderBy: { id: 'asc' } });
    assert.deepEqual(
      questions.map(({ gaPairId }) => gaPairId),
      [null, 'g2', 'g3']
    );
  });

  test('of many files come from the text of a PDF, not from its bytes', async () => {
    fs.writeFileSync(path.join(project, 'files/a.pdf'), '%PDF raw bytes');
    fs.writeFileSync(path.join(project, 'files/a.md'), 'the converted text');
    const part = { title: 't', description: 'd' };
    ai.reply = () => JSON.stringify([{ genre: part, audience: part }]);
    const { data } = await call('POST', 'batch-generateGA', { fileIds: ['f'] });
    assert.equal(data[0].success, true);
    const sent = JSON.stringify(ai.requests.map(({ body }) => body));
    assert.ok(sent.includes('the converted text') && !sent.includes('raw bytes'));
  });
});

test('what people change while the AI improves an answer stays', async () => {
  await addDataset({ id: 'd' });
  ai.reply = async () => {
    await db.datasets.update({ where: { id: 'd' }, data: { confirmed: true, score: 5, note: 'mine' } });
    return '{"answer":"better"}';
  };
  const body = { datasetId: 'd', advice: 'x', language: 'en', modelConfigId: 'm' };
  const { dataset } = await call('POST', 'datasets/optimize', body);
  for (const { answer, confirmed, score, note } of [dataset, await datasetRow('d')])
    assert.deepEqual([answer, confirmed, score, note], ['better', true, 5, 'mine']);
});

test('the evaluation of all datasets keeps the scores that people gave, also meanwhile', async () => {
  await addDataset({ id: 'before', question: 'before', score: 5 });
  await addDataset({ id: 'during', question: 'during' });
  await addDataset({ id: 'never', question: 'never' });
  ai.reply = async body => {
    if (JSON.stringify(body).includes('during'))
      await db.datasets.update({ where: { id: 'during' }, data: { score: 4 } });
    return '{"score":1,"evaluation":"bad"}';
  };
  assert.equal((await runTask('dataset-evaluation')).status, 1);
  const scores = await Promise.all(['before', 'during', 'never'].map(async id => (await datasetRow(id)).score));
  assert.deepEqual(scores, [5, 4, 1]);
});

test('a sentence of the AI is not taken for a list', async () => {
  const refusal = 'I am sorry, I cannot do that';
  assert.equal(extractJsonFromLLMOutput(refusal), undefined);
  assert.equal(safeParseJSON(refusal), refusal);
  for (const text of [
    '["a, b","c"]',
    'Here you are:\n["a, b","c"]\nI hope, it helps',
    '```\n["a, b","c"]\n```',
    '```json\n["a, b","c",]\n```',
    "['a, b','c'"
  ])
    assert.deepEqual(extractJsonFromLLMOutput(text), ['a, b', 'c'], text);

  ai.reply = () => refusal;
  const task = await runTask('question-generation');
  assert.equal(task.status, 2);
  assert.match(task.note, /did not answer with a list/);
  assert.equal(await db.questions.count(), 0);
});

test('test questions that all failed are reported as failed, with the reason', async () => {
  ai.reply = () => ({ status: 401, text: '{"error":{"message":"bad key"}}' });
  const task = await runTask('eval-generation');
  assert.equal(task.status, 2);
  assert.match(task.note, /failed: 1.*latest error: .+/s);
});

describe('splitting', () => {
  // The worst tokenizer: one token for each byte
  const bytes = { encode: text => [...Buffer.from(text)], decode: ids => Buffer.from(ids).toString() };

  test('by tokens never cuts a character, and loses none', () => {
    const text = 'ยาหลังอาหาร 😀 a\ufffdb '.repeat(20);
    for (const size of [10, 11, 12, 13]) {
      const parts = splitByTokens(bytes, text, size, 0);
      assert.equal(parts.join(''), text);
      assert.ok(parts.every(part => bytes.encode(part).length <= size));
      const overlapping = splitByTokens(bytes, text, size, 5);
      assert.ok(overlapping.every(part => text.includes(part)) && overlapping.length > parts.length);
    }
    assert.deepEqual(splitByTokens(bytes, '', 10, 0), []);
    assert.equal(splitByTokens(bytes, 'ab'.repeat(50), 10, 10).join(''), 'ab'.repeat(50));
  });

  test('keeps to the size: a typed \\n is a line break, and lines and spaces are the last resort', async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n');
    fs.writeFileSync(path.join(project, 'files/a.md'), lines);
    for (const config of [
      { splitType: 'text', separator: '\\n' },
      { splitType: 'recursive' },
      { splitType: 'recursive', separators: ['\\n'] }
    ]) {
      fs.writeFileSync(path.join(project, 'task-config.json'), JSON.stringify({ chunkSize: 1000, ...config }));
      const { chunks } = await splitProjectFile(projectId, { fileName: 'a.md', fileId: 'f' });
      assert.ok(chunks.length > 5 && chunks.every(({ size }) => size <= 1000), JSON.stringify(config));
    }
  });

  test('by hand leaves everything as it was when the new blocks cannot be saved', async () => {
    await addQuestion({ id: 'q1' });
    const chunk = { projectId, name: 'n', fileId: 'f', fileName: 'doc.md', content: 'new', summary: '', size: 3 };
    // The same id twice: the database refuses it, after the old blocks are deleted
    const twice = [
      { ...chunk, id: 'n' },
      { ...chunk, id: 'n' }
    ];
    await assert.rejects(replaceChunksOfFile(projectId, 'f', twice));
    assert.equal(await db.questions.count(), 1);
    assert.equal((await db.chunks.findMany())[0].id, 'c1');
    await replaceChunksOfFile(projectId, 'f', [chunk]);
    assert.deepEqual(
      (await db.chunks.findMany()).map(({ content }) => content),
      ['new']
    );
  });
});
