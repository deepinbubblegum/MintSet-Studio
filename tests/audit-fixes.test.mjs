// The work of people and of the AI has to survive an export, a rename, a save and a long AI call
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import * as XLSX from 'xlsx';
import { makePdf, startAi } from './e2e/harness.mjs';

// A throwaway database and folder, never the real ones in prisma/ and local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-fixes-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.chdir(dir);
process.env.INITED = 'true';
process.env.INTERNAL_AUTH_SECRET = 'the secret';

const { db } = await import('@/lib/db/index');
const { createSession } = await import('@/lib/auth/session');
const { extractJsonFromLLMOutput, safeParseJSON, splitReasoning } = await import('@/lib/llm/common/util');
const { default: OpenAIClient } = await import('@/lib/llm/core/providers/openai');
const { default: OllamaClient } = await import('@/lib/llm/core/providers/ollama');
const { splitByTokens, splitProjectFile } = await import('@/lib/file/text-splitter');
const { replaceChunksOfFile } = await import('@/lib/db/chunks');
const { processTask } = await import('@/lib/services/tasks/index');
const { main: migrate } = await import('@/lib/db/fileToDb');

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
  // The log of the AI calls is written after the answer, and would open the database again
  await new Promise(resolve => setTimeout(resolve, 200));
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
const runTask = async (taskType, more) => {
  const task = { projectId, userId: 'u', taskType, status: 0, language: 'en', modelConfigId: 'm', modelInfo: '{}' };
  const data = { ...task, ...more };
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
  await exported(false);
  const thinking = JSON.parse(fs.readFileSync(path.join(project, 'multilingual-thinking.json'), 'utf8'));
  assert.deepEqual(thinking.map(({ user }) => user).sort(), ['confirmed', 'open']);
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

  test('of one long file come from its start', async () => {
    fs.writeFileSync(path.join(project, 'files/a.md'), `${'x'.repeat(50000)}the end`);
    const part = { title: 't', description: 'd' };
    ai.reply = () => JSON.stringify([{ genre: part, audience: part }]);
    await call('POST', 'files/[fileId]/ga-pairs', {}, { params: { fileId: 'f' } });
    const sent = JSON.stringify(ai.requests[0].body);
    assert.ok(sent.includes('x'.repeat(50000)) && !sent.includes('the end'));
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

test('a dataset that the AI gave 0 is not evaluated and paid for again', async () => {
  await addDataset({ question: 'bad' });
  ai.reply = () => '{"score":0,"evaluation":"bad"}';
  await runTask('dataset-evaluation');
  await runTask('dataset-evaluation');
  assert.equal(ai.requests.length, 1);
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
  assert.match(task.note, /failed: 1.*errors: .+/s);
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

test('a project of an older version that could not be migrated is tried again', async () => {
  const old = path.join(dir, 'local-db', 'old');
  const write = (name, data) => fs.writeFileSync(path.join(old, name), JSON.stringify(data));
  for (const name of ['files', 'chunks']) fs.mkdirSync(path.join(old, name), { recursive: true });
  fs.writeFileSync(path.join(old, 'files/a.md'), 'text');
  fs.writeFileSync(path.join(old, 'chunks/a-part-1.txt'), 'text');
  write('config.json', { name: 'old', description: '', uploadedFiles: ['a.md'] });
  write('questions.json', [{ chunkId: 'a-part-1', questions: [{ question: 'Q', label: 'l' }] }]);
  write('datasets.json', []);
  write('tags.json', [{ name: 'without a label' }]);
  const task = {};
  assert.equal(await migrate(task, 'u'), 0);
  assert.equal(task.errors.length, 1);
  assert.equal(await db.projects.count({ where: { id: 'old' } }), 0);

  write('tags.json', [{ label: 'l' }]);
  assert.equal(await migrate({}, 'u'), 1);
  const { UploadFiles, Questions, ProjectMembers } = await db.projects.findUnique({
    where: { id: 'old' },
    include: { UploadFiles: true, Questions: true, ProjectMembers: true }
  });
  assert.deepEqual([UploadFiles[0].fileName, UploadFiles[0].size], ['a.md', 4]);
  assert.deepEqual([Questions.length, ProjectMembers.length], [1, 1]);
  fs.rmSync(old, { recursive: true, force: true });
});

test('the reasoning of a dataset can be emptied', async () => {
  await addDataset({ id: 'd', cot: 'thinking' });
  await call('PATCH', 'datasets', { confirmed: true }, { query: '?id=d' });
  assert.equal((await datasetRow('d')).cot, 'thinking');
  await call('PATCH', 'datasets', { cot: '' }, { query: '?id=d' });
  assert.deepEqual([(await datasetRow('d')).cot, (await datasetRow('d')).answer], ['', 'a']);
});

test('a question about an image is open again when its last answer is deleted', async () => {
  await db.images.create({ data: { id: 'i', projectId, imageName: 'a.png', path: 'x', size: 1 } });
  await addQuestion({ id: 'q1', imageId: 'i', imageName: 'a.png', answered: true });
  const image = { projectId, imageId: 'i', imageName: 'a.png', question: 'q', answer: 'a', model: 'm' };
  for (const id of ['one', 'two']) await db.imageDatasets.create({ data: { ...image, id, questionId: 'q1' } });
  for (const [datasetId, answered] of Object.entries({ one: true, two: false })) {
    await call('DELETE', 'image-datasets/[datasetId]', undefined, { params: { datasetId } });
    assert.equal((await db.questions.findUnique({ where: { id: 'q1' } })).answered, answered, datasetId);
  }
});

test('a template makes no question for the blocks without a text', async () => {
  await addChunk('i', 'Image Chunk');
  await addChunk('d', 'Distilled Content');
  const template = { question: 'Sum it up', sourceType: 'text', answerType: 'text', autoGenerate: true };
  await call('POST', 'questions/templates', template);
  const questions = await db.questions.findMany();
  assert.deepEqual(
    questions.map(({ chunkId }) => chunkId),
    ['c1']
  );
});

const addTests = (count, createAt) =>
  db.evalDatasets.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      id: `e${i}`,
      projectId,
      question: 'q',
      questionType: 'true_false',
      options: '',
      correctAnswer: 'a',
      tags: '',
      note: '',
      createAt: createAt(i)
    }))
  });

test('a sample of many test questions is a random one', async () => {
  await addTests(6000, i => new Date(1e12 + i));
  const { data } = await call('POST', 'eval-datasets/sample', { limit: 100 });
  assert.deepEqual([data.total, data.selectedCount, new Set(data.ids).size], [6000, 100, 100]);
  // By chance: once in 2 to the power of 100
  assert.ok(data.ids.some(id => Number(id.slice(1)) < 3000));
  assert.equal((await call('POST', 'eval-datasets/sample', {})).data.selectedCount, 6000);
});

test('next and previous go through a list in which rows have the same time', async () => {
  const createAt = new Date();
  await addTests(4, () => createAt);
  for (const id of ['a', 'b', 'c']) {
    await addDataset({ id, createAt, cot: id === 'b' ? '' : 'x' });
    await db.datasetConversations.create({
      data: {
        id,
        projectId,
        questionId: 'q',
        question: 'q',
        questionLabel: 'l',
        chunkId: 'c1',
        model: 'm',
        scenario: '',
        roleA: '',
        roleB: '',
        rawMessages: '[]',
        turnCount: 1,
        maxTurns: 1,
        createAt
      }
    });
  }
  const walk = async (route, name, id, direction, filter = '') => {
    const seen = [];
    for (let row = { id }; row && seen.length < 9;) {
      seen.push(row.id);
      const at = { params: { [name]: row.id }, query: `?operateType=${direction}${filter}` };
      row = await call('GET', route, undefined, at);
    }
    return seen;
  };
  for (const [route, name, listRoute, first] of [
    ['datasets/[datasetId]', 'datasetId', 'datasets', 'c'],
    ['eval-datasets/[evalId]', 'evalId', 'eval-datasets', 'e3'],
    ['dataset-conversations/[conversationId]', 'conversationId', 'dataset-conversations', 'c']
  ]) {
    const answer = await call('GET', listRoute, undefined, { query: '?page=1&size=10&pageSize=10' });
    const rows = answer.items ?? answer.data?.items ?? answer.data?.data ?? answer.data;
    const list = rows.map(({ id }) => id);
    assert.deepEqual(await walk(route, name, first, 'next'), list, route);
    assert.deepEqual(await walk(route, name, list.at(-1), 'prev'), list.toReversed(), route);
  }
  assert.deepEqual(await walk('datasets/[datasetId]', 'datasetId', 'c', 'next', '&hasCot=yes'), ['c', 'a']);
});

test('the list of datasets, "select all" and the neighbours have the same filters', async () => {
  const early = new Date(0);
  await addDataset({ id: 'last', createAt: early, score: 5, tags: '["t"]', note: 'n', cot: 'deep', confirmed: true });
  await addDataset({ id: 'other', createAt: new Date(1), chunkName: 'Distilled Content', question: 'z', answer: 'z' });
  await addDataset({ id: 'first', createAt: new Date(2), question: 'z', answer: 'z' });
  for (const filter of [
    'status=confirmed',
    'input=q',
    'input=a&field=answer',
    'input=eep&field=cot',
    'input=eep&field=cot&hasCot=yes',
    'hasCot=yes',
    'scoreRange=4-5',
    'customTag=t',
    'noteKeyword=n',
    'chunkName=c1&input=q&isDistill=no'
  ]) {
    const { data, total } = await call('GET', 'datasets', undefined, { query: `?page=1&size=10&${filter}` });
    const all = await call('GET', 'datasets', undefined, { query: `?selectedAll=1&${filter}` });
    const at = { params: { datasetId: 'first' }, query: `?operateType=next&${filter}` };
    const next = await call('GET', 'datasets/[datasetId]', undefined, at);
    assert.deepEqual([total, data[0]?.id, all.map(({ id }) => id), next?.id], [1, 'last', ['last'], 'last'], filter);
  }
  const everything = await call('GET', 'datasets', undefined, {
    query: '?hasCot=all&isDistill=all&scoreRange=0-5&input='
  });
  assert.equal(everything.total, 3);
});

const session = async () => ({ cookie: `easy_dataset_session=${await createSession('u')}` });

test('the reasoning of the AI does not get into an answer, whichever tags it sends', async () => {
  for (const [text, answer, cot] of [
    ['<think>hm</think>4', '4', 'hm'],
    ['\n<thinking>hm</thinking>\n\n4', '4', 'hm'],
    ['hm [1]\n</think>\n\n4', '4', 'hm [1]'],
    ['Write <think>x</think> first', 'Write <think>x</think> first', ''],
    ['<think>no end', '<think>no end', ''],
    ['4', '4', '']
  ])
    assert.deepEqual(splitReasoning(text), { answer, cot }, text);
  assert.deepEqual(extractJsonFromLLMOutput('I see [1] first</think>["a"]'), ['a']);

  await addQuestion({ id: 'q1' });
  ai.reply = () => 'I see [1] first\n</think>\n\nThe answer';
  assert.equal((await runTask('answer-generation')).status, 1);
  assert.equal((await db.datasets.findFirst()).answer, 'The answer');
  assert.equal((await runTask('data-cleaning')).status, 1);
  assert.equal((await db.chunks.findUnique({ where: { id: 'c1' } })).content, 'The answer');
});

describe('an Excel file with test questions', () => {
  const importRows = async (rows, questionType) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 's');
    const body = new FormData();
    body.set('file', new File([XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })], 'a.xlsx'));
    body.set('questionType', questionType);
    const { POST } = await import('@/app/api/projects/[projectId]/eval-datasets/import/route');
    const request = new Request('http://localhost/x', { method: 'POST', headers: await session(), body });
    const { status } = await POST(request, { params: { projectId } });
    const saved = await db.evalDatasets.findMany();
    await db.evalDatasets.deleteMany();
    return [status, ...saved.map(({ options, correctAnswer }) => [options && JSON.parse(options), correctAnswer])];
  };

  test('keeps the options as they are written', async () => {
    for (const [options, expected] of [
      [`["It's red, always","It's blue"]`, ["It's red, always", "It's blue"]],
      ["['red','blue']", ['red', 'blue']],
      [`["It's red",'blue']`, ["It's red", 'blue']],
      ['red; blue', ['red', 'blue']]
    ])
      assert.deepEqual(await importRows([{ question: 'q', options, correctAnswer: 'B' }], 'single_choice'), [
        200,
        [expected, 'B']
      ]);
    for (const correctAnswer of ['A,C', 'ac', '["A","C"]', "['A','C']"])
      assert.deepEqual(await importRows([{ question: 'q', options: 'x,y,z', correctAnswer }], 'multiple_choice'), [
        200,
        [['x', 'y', 'z'], '["A","C"]']
      ]);
  });

  test('may have numbers in its cells', async () => {
    const rows = [1998, 0].map(correctAnswer => ({ question: 7, correctAnswer }));
    assert.deepEqual(await importRows(rows, 'short_answer'), [200, ['', '1998'], ['', '0']]);
    assert.deepEqual(await importRows([{ question: 'q', options: 5, correctAnswer: 'A' }], 'single_choice'), [400]);
  });
});

test('an image reaches the AI also when the answer is streamed', async () => {
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } };
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'what is it' }, image] }];
  const { POST } = await import('@/app/api/projects/[projectId]/playground/chat/stream/route');
  const body = JSON.stringify({ modelConfigId: 'm', messages });
  const request = new Request('http://localhost/x', { method: 'POST', headers: await session(), body });
  assert.equal(await (await POST(request, { params: { projectId } })).text(), 'mock answer');
  assert.deepEqual(ai.requests.at(-1).body.messages, messages);

  const ollama = new OllamaClient({ endpoint: 'http://ollama/api', model: 'mock' });
  let sent;
  ollama.fetch = async (url, init) => {
    sent = JSON.parse(init.body).messages;
    return new Response('{"message":{"content":"a"}}');
  };
  await ollama.chatStreamAPI([{ role: 'system', content: 's' }, ...messages], {});
  assert.deepEqual(sent, [
    { role: 'system', content: 's' },
    { role: 'user', content: 'what is it', images: ['QUJD'] }
  ]);
});

test('one unusable test question of the AI does not cost the others', async () => {
  // Otherwise the type is chosen at random
  fs.writeFileSync(path.join(project, 'task-config.json'), '{"evalQuestionTypeRatios":{"single_choice":1}}');
  // Enough for one question, and so for one request
  await db.chunks.update({ where: { id: 'c1' }, data: { content: 'x'.repeat(300) } });
  const item = { question: 'one', correctAnswer: 'A', options: ['x', 'y'] };
  ai.reply = () => JSON.stringify([item, { correctAnswer: 'A' }, { ...item, question: 'two', tags: ['t', 'u'] }]);
  assert.equal((await runTask('eval-generation')).status, 1);
  const saved = await db.evalDatasets.findMany({ orderBy: { question: 'asc' } });
  assert.deepEqual(
    saved.map(({ question, tags }) => [question, tags]),
    [
      ['one', ''],
      ['two', 't,u']
    ]
  );
});

test('test questions that are not a list are reported as that', async () => {
  ai.reply = () => 'I am sorry, I cannot do that';
  const { status, note } = await runTask('eval-generation');
  assert.equal(status, 2);
  assert.match(note, /did not answer with a list/);
});

test('a block that is shorter than the length for one question gets one', async () => {
  await db.chunks.update({ where: { id: 'c1' }, data: { content: 'Short but useful.' } });
  const config = { questionGenerationLength: 240, evalQuestionTypeRatios: { open_ended: 1 } };
  fs.writeFileSync(path.join(project, 'task-config.json'), JSON.stringify(config));
  ai.reply = () => '[{"question":"q","correctAnswer":"a"}]';
  assert.equal((await runTask('eval-generation')).status, 1);
  assert.equal(await db.evalDatasets.count(), 1);
  ai.reply = () => '["q"]';
  await runTask('question-generation');
  assert.match(JSON.stringify(ai.requests[1].body), /at least 1 /);
});

test('a blind test goes on when questions of it are deleted', async () => {
  const add = id => {
    const data = { id, projectId, question: id, questionType: 'open_ended', options: '', correctAnswer: 'a', tags: '' };
    return db.evalDatasets.create({ data: { ...data, note: '' } });
  };
  for (const id of ['b1', 'b2', 'b3', 'b4']) await add(id);
  const detail = JSON.stringify({ evalDatasetIds: ['b1', 'b2', 'b3', 'b4'], currentIndex: 0 });
  const data = { projectId, userId: 'u', taskType: 'blind-test', status: 0, language: 'en', modelInfo: '{}', detail };
  const start = async () => ({ params: { taskId: (await db.task.create({ data })).id } });
  const question = at => call('GET', 'blind-test-tasks/[taskId]/question', undefined, at);
  const rowOf = at => db.task.findUnique({ where: { id: at.params.taskId } });
  const vote = (at, questionId) =>
    call('POST', 'blind-test-tasks/[taskId]/vote', { vote: 'left', questionId, isSwapped: false }, at);

  const [voted, abandoned] = [await start(), await start()];
  await db.evalDatasets.deleteMany({ where: { id: { in: ['b1', 'b3'] } } });
  assert.equal((await question(voted)).questionId, 'b2');
  assert.equal((await vote(voted, 'b2')).data.isCompleted, false);
  const { questionId, questionIndex } = await question(voted);
  assert.deepEqual([questionId, questionIndex], ['b4', 4]);
  assert.equal((await vote(voted, 'b4')).data.isCompleted, true);
  assert.equal((await rowOf(voted)).status, 1);

  await db.evalDatasets.deleteMany();
  assert.equal((await question(abandoned)).completed, true);
  assert.equal((await rowOf(abandoned)).status, 1);
});

test('the evaluation of a model asks as many questions at once as the settings allow', async () => {
  await addTests(6, i => new Date(i));
  fs.writeFileSync(path.join(project, 'task-config.json'), JSON.stringify({ concurrencyLimit: 3 }));
  const release = ai.hold();
  const detail = JSON.stringify({ evalDatasetIds: Array.from({ length: 6 }, (_, i) => `e${i}`) });
  const running = runTask('model-evaluation', { detail });
  await ai.waitFor(3);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(ai.requests.length, 3);
  release();
  const { status, completedCount } = await running;
  assert.deepEqual([status, completedCount, await db.evalResults.count()], [1, 6, 6]);
});

test('the evaluation of datasets only failed when every one did', async () => {
  for (const question of ['one', 'two']) await addDataset({ question });
  const refusal = { status: 400, text: '{"error":{"message":"no"}}' };
  ai.reply = () => (ai.requests.length > 1 ? refusal : '{"score":4,"evaluation":"ok"}');
  fs.writeFileSync(path.join(project, 'task-config.json'), '{"concurrencyLimit":1}');
  const some = await runTask('dataset-evaluation');
  assert.deepEqual([some.status, some.note], [1, 'Processed: 2/2, succeeded: 1, failed: 1, errors: no']);
  assert.equal((await runTask('dataset-evaluation')).status, 2);
});

test('a finished file task is at 100%', async () => {
  fs.writeFileSync(path.join(project, 'files/a.md'), '# A\n\ntext');
  await db.uploadFiles.create({
    data: { id: 'f', projectId, fileName: 'a.md', fileExt: '.md', path: 'x', size: 1, md5: 'x' }
  });
  const note = JSON.stringify({ domainTreeAction: 'keep', fileList: [{ fileId: 'f' }] });
  const { status, completedCount, totalCount } = await runTask('file-processing', { note });
  assert.deepEqual([status, completedCount, totalCount], [1, 2, 2]);
});

test('the chart of use is in the order of time, over New Year and over midnight', async () => {
  const { GET } = await import('@/app/api/monitoring/summary/route');
  const names = async timeRange => {
    const request = new Request(`http://localhost/x?provider=p&timeRange=${timeRange}`, { headers: await session() });
    return (await (await GET(request, { params: {} })).json()).trend.map(({ name }) => name);
  };
  const add = (dateString, createAt) => {
    const use = { inputTokens: 1, outputTokens: 1, totalTokens: 2, latency: 1, status: 'SUCCESS' };
    return db.llmUsageLogs.create({ data: { projectId, provider: 'p', model: 'm', ...use, dateString, createAt } });
  };
  for (const day of ['2027-01-01', '2026-12-30', '2026-12-31']) await add(day, new Date());
  assert.deepEqual(await names('30d'), ['12-30', '12-31', '01-01']);

  await db.llmUsageLogs.deleteMany();
  const hours = Array.from({ length: 23 }, (_, i) => new Date(Date.now() - (22 - i) * 3600000));
  for (const hour of hours) await add('2026-12-30', hour);
  assert.deepEqual(
    await names('24h'),
    hours.map(hour => `${String(hour.getHours()).padStart(2, '0')}:00`)
  );
});

test('distillation saves each text once, and says when the AI did not send a list of texts', async () => {
  await db.tags.create({ data: { id: 'old', projectId, label: 'known' } });
  const ask = async (route, body) => {
    const { POST } = await import(`@/app/api/projects/[projectId]/distill/${route}/route`);
    const json = JSON.stringify({ modelConfigId: 'm', language: 'en', tagPath: 't', ...body });
    const request = new Request('http://localhost/x', { method: 'POST', headers: await session(), body: json });
    const answer = await POST(request, { params: { projectId } });
    return [answer.status, await answer.json()];
  };
  for (const [route, body, field] of [
    ['tags', { parentTag: 't' }, 'label'],
    ['questions', { currentTag: 't' }, 'question']
  ]) {
    ai.reply = () => 'Here:\n```json\n["a"," a ","known","",{"label":"x"},"b"]\n```';
    const [status, saved] = await ask(route, body);
    const texts = saved.map(row => row[field]);
    // The question "known" does not exist yet
    assert.deepEqual([status, texts], [200, route === 'tags' ? ['a', 'b'] : ['a', 'known', 'b']]);
    assert.deepEqual(await ask(route, body), [200, []]);
    for (const reply of ['{"tags":["c"]}', '[{"question":"c"}]', 'I cannot do "that"']) {
      ai.reply = () => reply;
      const [code, { error }] = await ask(route, body);
      assert.deepEqual([code, error], [500, 'The AI did not answer with a list of texts'], reply);
    }
  }
  assert.deepEqual([await db.tags.count(), await db.questions.count()], [3, 3]);
});

test('"select all" of questions has no limit, and all of them can be deleted', async () => {
  const count = 12000;
  await db.questions.createMany({
    data: Array.from({ length: count }, (_, i) => ({ projectId, chunkId: 'c1', question: `q${i}`, label: 'l' }))
  });
  const ids = (await call('GET', 'questions', undefined, { query: '?selectedAll=1' })).map(({ id }) => id);
  assert.equal(new Set(ids).size, count);
  await call('DELETE', 'questions/batch-delete', { questionIds: ids });
  assert.equal(await db.questions.count(), 0);
});

test('an SVG image is shown as one', async () => {
  fs.mkdirSync(path.join(project, 'images'), { recursive: true });
  fs.writeFileSync(path.join(project, 'images/a.svg'), '<svg/>');
  await db.images.create({ data: { id: 'i', projectId, imageName: 'a.svg', path: 'x', size: 1 } });
  const row = { id: 'd', projectId, imageId: 'i', imageName: 'a.svg', question: 'q', answer: 'a', model: 'm' };
  await db.imageDatasets.create({ data: row });
  const at = { params: { datasetId: 'd' } };
  for (const { base64 } of [
    (await call('GET', 'image-datasets')).data[0],
    await call('GET', 'image-datasets/[datasetId]', undefined, at),
    await call('PUT', 'image-datasets/[datasetId]', { note: 'n' }, at)
  ])
    assert.match(base64, /^data:image\/svg\+xml;/);
});

test('a streamed answer is whole, with its reasoning in tags, however the lines arrive', async () => {
  const openai = (field, text) => `data: ${JSON.stringify({ choices: [{ delta: { [field]: text } }] })}`;
  const ollama = (field, text) => JSON.stringify({ message: { [field]: text } });
  const config = { endpoint: 'http://ai/v1', model: 'mock' };
  for (const [client, lines] of [
    [
      new OpenAIClient(config),
      [
        ': alive',
        openai('reasoning_content', 'hm'),
        openai('reasoning_content', 'ม'),
        openai('content', 'ดี'),
        'data: [DONE]'
      ]
    ],
    // The last line has no line break after it
    [new OllamaClient(config), [ollama('thinking', 'hm'), ollama('thinking', 'ม'), ollama('content', 'ดี')]]
  ]) {
    const bytes = Buffer.from(lines.join('\n'));
    client.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            // 7 bytes at a time, also in the middle of a character
            for (let i = 0; i < bytes.length; i += 7) controller.enqueue(new Uint8Array(bytes.subarray(i, i + 7)));
            controller.close();
          }
        })
      );
    const answer = await client.chatStreamAPI([{ role: 'user', content: 'q' }], {});
    assert.equal(await answer.text(), '<think>hmม</think>ดี');
  }
});

test('an edited template makes only the questions that are missing', async () => {
  const template = { question: 'Sum it up', sourceType: 'text', answerType: 'text', autoGenerate: true };
  const { template: saved } = await call('POST', 'questions/templates', template);
  await addChunk('c2', 'n2');
  const { generation } = await call('PUT', 'questions/templates/[templateId]', template, {
    params: { templateId: saved.id }
  });
  assert.equal(generation.successCount, 1);
  assert.equal(await db.questions.count(), 2);
});

describe('an empty answer of the AI', () => {
  test('is a failure, and the question stays open', async () => {
    for (const answer of ['', ' \n', '<think>only thinking</think>']) {
      const { id } = await addQuestion({});
      ai.reply = () => answer;
      const { status, note } = await runTask('answer-generation');
      assert.equal(status, 2);
      assert.match(note, /empty answer/);
      assert.equal((await db.questions.findUnique({ where: { id } })).answered, false);
    }
    assert.equal(await db.datasets.count(), 0);
  });

  test('makes no conversation', async () => {
    fs.writeFileSync(
      path.join(project, 'task-config.json'),
      '{"multiTurnScenario":"s","multiTurnRoleA":"A","multiTurnRoleB":"B","multiTurnRounds":2}'
    );
    await addQuestion({});
    ai.reply = () => '';
    assert.equal((await runTask('multi-turn-generation')).status, 2);
    assert.equal(await db.datasetConversations.count(), 0);
  });

  test('does not replace the reasoning that is there', async () => {
    await addQuestion({});
    let calls = 0;
    ai.reply = () => (calls++ === 0 ? '<think>good reasoning</think>The answer' : '');
    await runTask('answer-generation');
    const { answer, cot } = await db.datasets.findFirst();
    assert.deepEqual([answer, cot, calls], ['The answer', 'good reasoning', 2]);
  });
});

describe('two tasks for the same work', () => {
  const start = async (route, body) => {
    const { POST } = await import(`@/app/api/projects/[projectId]/${route}/route`);
    const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
    const request = new Request('http://localhost/x', { method: 'POST', headers, body: JSON.stringify(body) });
    return (await POST(request, { params: { projectId } })).status;
  };
  const finished = async () => {
    while (await db.task.count({ where: { status: 0 } })) await new Promise(resolve => setTimeout(resolve, 20));
  };

  for (const [route, taskType] of [
    ['tasks', 'answer-generation'],
    ['datasets/batch-evaluate', 'dataset-evaluation']
  ])
    test(`${taskType}: only one of them starts, and the next one after it ended`, async () => {
      await addQuestion({});
      await addDataset({});
      let answer;
      const waiting = new Promise(resolve => (answer = resolve));
      ai.reply = async () => {
        await waiting;
        return '{"score":1,"evaluation":"ok"}';
      };
      const body = { taskType, modelConfigId: 'm' };
      const statuses = await Promise.all([start(route, body), start(route, body)]);
      assert.deepEqual(statuses.sort(), [200, 409]);
      answer();
      await finished();
      assert.equal(await start(route, body), 200);
      await finished();
    });

  test('data-distillation: does not start while one runs', async () => {
    const taskType = 'data-distillation';
    await db.task.create({ data: { projectId, userId: 'u', taskType, status: 0, modelInfo: '{}' } });
    assert.equal(await start('tasks', { taskType, modelConfigId: 'm', note: { topic: 't' } }), 409);
  });

  test('may run when each is for selected blocks', async () => {
    ai.reply = () => '["q?"]';
    const body = { taskType: 'question-generation', modelConfigId: 'm', note: { chunkIds: ['c1'] } };
    assert.deepEqual(await Promise.all([start('tasks', body), start('tasks', body)]), [200, 200]);
    await finished();
  });
});

test('a task for images says why it failed', async () => {
  await db.modelConfig.update({ where: { id: 'm' }, data: { type: 'vision' } });
  fs.mkdirSync(path.join(project, 'images'), { recursive: true });
  fs.writeFileSync(path.join(project, 'images/a.png'), 'x');
  await db.images.create({ data: { id: 'i', projectId, imageName: 'a.png', path: 'x', size: 1 } });
  ai.reply = () => ({ status: 401, text: '{"error":{"message":"no credit left"}}' });
  for (const taskType of ['image-question-generation', 'image-dataset-generation']) {
    if (taskType === 'image-dataset-generation') await addQuestion({ imageId: 'i', imageName: 'a.png' });
    const { status, note } = await runTask(taskType);
    assert.equal(status, 2);
    assert.match(note, /failed: 1, .*errors: .*no credit left/, taskType);
  }
});

test('the models of OpenAI get the settings that they accept', async t => {
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    bodies.push(JSON.parse(body));
    return new Response('{"error":{"message":"stop here"}}', { status: 400 });
  });
  const { runForUser } = await import('@/lib/services/task-context');
  const { default: LLMClient } = await import('@/lib/llm/core/index');
  const row = await db.modelConfig.findUnique({ where: { id: 'm' } });
  const send = async modelId => {
    bodies.length = 0;
    const client = new LLMClient({ ...row, modelId, endpoint: 'https://api.openai.com/v1/' });
    await runForUser({ userId: 'u', projectId }, async () => {
      await client.chat('x').catch(() => {});
      await client.chatStreamAPI('x').catch(() => {});
    });
    return bodies.map(({ messages, model, stream, ...settings }) => settings);
  };
  const chosen = { max_tokens: 77, temperature: 0, top_p: 0.4 };
  // Only a stream has to ask for the number of tokens
  const stream_options = { include_usage: true };
  assert.deepEqual(await send('gpt-4o'), [chosen, { ...chosen, stream_options }]);
  assert.deepEqual(await send('gpt-4.1-mini'), [chosen, { ...chosen, stream_options }]);
  const fixed = { max_completion_tokens: 77 };
  // The SDK leaves out the temperature, which is 1 then
  assert.deepEqual(await send('gpt-5'), [fixed, { ...fixed, temperature: 1, stream_options }]);
});

const refuse = () => ({ status: 401, text: '{"error":{"message":"no credit"}}' });
const setTasks = config => fs.writeFileSync(path.join(project, 'task-config.json'), JSON.stringify(config));

test('a dataset keeps the text of its block when the file is split again or the block is deleted', async () => {
  await addChunk('c2');
  const again = await addDataset({});
  const deleted = await addDataset({ chunkName: 'c2' });
  const own = await addDataset({ chunkContent: 'its own' });
  await db.chunks.update({ where: { id: 'c1' }, data: { fileId: 'other', content: 'first text' } });
  await call('DELETE', 'chunks/[chunkId]', undefined, { params: { chunkId: 'c2' } });
  const chunk = { projectId, name: 'c1', fileId: 'other', fileName: 'doc.md', content: 'new', summary: '', size: 3 };
  await replaceChunksOfFile(projectId, 'other', [chunk]);
  const { data } = await call('POST', 'datasets/export', { batchMode: true, batchSize: 10 });
  const texts = Object.fromEntries(data.map(row => [row.id, row.chunkContent]));
  assert.deepEqual(texts, { [again.id]: 'first text', [deleted.id]: 'x'.repeat(600), [own.id]: 'its own' });
});

test('a dataset that outlives its question keeps the text also when the file is deleted', async () => {
  const kept = await addDataset({ questionId: 'gone' });
  await db.chunks.update({ where: { id: 'c1' }, data: { fileId: 'f', content: 'first text' } });
  await db.uploadFiles.create({
    data: { id: 'f', projectId, fileName: 'doc.md', fileExt: '.md', path: '', size: 1, md5: '' }
  });
  const { delUploadFileInfoById } = await import('@/lib/db/upload-files');
  await delUploadFileInfoById('f');
  assert.equal(await db.chunks.count({ where: { id: 'c1' } }), 0);
  assert.equal((await db.datasets.findUnique({ where: { id: kept.id } })).chunkContent, 'first text');
});

test('a block whose test questions fail for one type is tried again', async () => {
  setTasks({ questionGenerationLength: 10, evalQuestionTypeRatios: { short_answer: 1, open_ended: 1 } });
  let calls = 0;
  ai.reply = () => (calls++ === 1 ? refuse() : '[{"question":"Q?","correctAnswer":"A"}]');
  const failed = await runTask('eval-generation');
  assert.deepEqual([failed.status, await db.evalDatasets.count()], [2, 0]);
  assert.match(failed.note, /failed: 1, .*, errors: .*no credit/);
  assert.equal((await runTask('eval-generation')).status, 1);
  const types = (await db.evalDatasets.findMany()).map(row => row.questionType).sort();
  assert.deepEqual(types, ['open_ended', 'short_answer']);
});

test('the note of a task says why something failed', async () => {
  setTasks({ multiTurnRounds: 2, multiTurnRoleA: 'a', multiTurnRoleB: 'b', multiTurnScenario: 's' });
  await addQuestion({ id: 'q', answered: true });
  await addDataset({});
  ai.reply = refuse;
  for (const type of ['multi-turn-generation', 'data-cleaning', 'dataset-evaluation'])
    assert.match((await runTask(type)).note, /^Processed: 1\/1, succeeded: 0, failed: 1.*, errors: .*no credit/, type);
});

test('a file task with one bad file says which one and why', async () => {
  for (const [id, fileName] of Object.entries({ good: 'good.md', bad: 'bad.pdf' }))
    await db.uploadFiles.create({
      data: { id, projectId, fileName, fileExt: path.extname(fileName), path: '', size: 1, md5: '' }
    });
  fs.writeFileSync(path.join(project, 'files/good.md'), `# A\n\n${'text '.repeat(400)}`);
  fs.writeFileSync(path.join(project, 'files/bad.pdf'), 'not a pdf');
  const run = ids =>
    runTask('file-processing', {
      note: JSON.stringify({ fileList: ids.map(fileId => ({ fileId })), strategy: 'default', domainTreeAction: 'keep' })
    });
  const { status, note } = await run(['good', 'bad']);
  assert.equal(status, 1);
  assert.match(note, /^Processed: 2\/2, succeeded: 1, failed: 1, errors: .*bad\.pdf/);
  assert.match((await run(['bad'])).note, /^Processing failed: .*bad\.pdf/);
  assert.match((await run(['good'])).note, /^\{/);
});

test('a comment in a code block is no heading, and a block that is never closed hides none', async () => {
  const { default: splitter } = await import('@/lib/file/split-markdown/index');
  const titles = items => items.flatMap(({ title, children }) => [title, ...titles(children)]);
  const headings = text => titles(splitter.extractTableOfContents(text));
  const code = '# One\n\n```bash\n# no\n#\n```\n## Two\n~~~~\n# no\n~~~\n```\n# no\n~~~~\n```x``` y\n# Three\n';
  assert.deepEqual(headings(code), ['One', 'Two', 'Three']);
  assert.deepEqual(headings(code.replaceAll('\n', '\r\n')), ['One', 'Two', 'Three']);
  assert.deepEqual(headings('# One\n```\n# Two\n'), ['One', 'Two']);
});

test('an answer that fails while it is streamed is a failure, with its reason', async () => {
  const config = { endpoint: 'http://ai/v1', model: 'mock', apiKey: 'secret-1' };
  const ask = async (client, lines) => {
    client.fetch = async () => new Response(lines.join('\n'));
    return (await client.chatStreamAPI([{ role: 'user', content: 'q' }], {})).text();
  };
  const openai = new OpenAIClient(config);
  await assert.rejects(ask(openai, ['data: {"error":{"message":"no quota secret-1"}}']), { message: 'no quota ***' });
  await assert.rejects(ask(new OllamaClient(config), ['{"error":"no model"}']), /no model/);
  await assert.rejects(ask(openai, ['data: [DONE]']), /empty answer/);
  // After the first text the answer can only break off
  const text = 'data: {"choices":[{"delta":{"content":"a"}}]}';
  await assert.rejects(ask(openai, [text, 'data: {"error":{"message":"late"}}']), /late/);

  ai.reply = refuse;
  const question = { modelConfigId: 'm', messages: [{ role: 'user', content: 'q' }] };
  await assert.rejects(call('POST', 'playground/chat/stream', question), /no credit/);
});

test('deleting files says when the domain tree could not follow', async () => {
  const add = id =>
    db.uploadFiles.create({
      data: { id, projectId, fileName: `${id}.md`, fileExt: '.md', path: '', size: 1, md5: '' }
    });
  const body = { domainTreeAction: 'rebuild', modelConfigId: 'm', language: 'en' };
  for (const [reply, reason] of [
    [refuse, /no credit/],
    [() => '[]', /no usable domain tree/]
  ]) {
    ai.reply = reply;
    await add('one');
    await add('two');
    const many = await call('POST', 'batch-delete-files', { ...body, fileIds: ['one'] });
    const single = await call('DELETE', 'files', body, { query: '?fileId=two&domainTreeAction=rebuild' });
    assert.match(many.domainTreeError, reason);
    assert.match(single.domainTreeError, reason);
    assert.equal(await db.uploadFiles.count(), 0);
  }
  ai.reply = () => '[{"label":"1 New"}]';
  await add('one');
  assert.equal((await call('POST', 'batch-delete-files', { ...body, fileIds: ['one'] })).domainTreeError, undefined);
});

test('the answers of an image question are still counted after its text changed', async () => {
  await db.images.create({ data: { id: 'i', projectId, imageName: 'a.png', path: '', size: 1 } });
  await addQuestion({ id: 'q', imageId: 'i', question: 'old' });
  await addQuestion({ id: 'r', imageId: 'i', question: 'other' });
  const row = { projectId, imageId: 'i', imageName: 'a.png', answer: 'a', model: 'm' };
  await db.imageDatasets.create({ data: { ...row, questionId: 'q', question: 'old' } });
  // From before the question id was saved
  await db.imageDatasets.create({ data: { ...row, question: 'other' } });
  await call('PUT', 'questions', { id: 'q', question: 'new' });
  const { data } = await call('GET', 'questions', undefined, { query: '?page=1&size=10' });
  assert.deepEqual(Object.fromEntries(data.map(({ id, datasetCount }) => [id, datasetCount])), { q: 1, r: 1 });
});

test('a test question is not imported when its answer is none of its options', async () => {
  const { POST } = await import('@/app/api/projects/[projectId]/eval-datasets/import/route');
  const upload = async (questionType, correctAnswer) => {
    const body = new FormData();
    body.set('questionType', questionType);
    body.set('file', new File([JSON.stringify([{ question: 'q', options: ['x', 'y'], correctAnswer }])], 'a.json'));
    const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
    return (await POST(new Request('http://localhost/x', { method: 'POST', headers, body }), { params: { projectId } }))
      .status;
  };
  assert.deepEqual([await upload('single_choice', 'B'), await upload('multiple_choice', ['A', 'B'])], [200, 200]);
  assert.deepEqual([await upload('single_choice', 'C'), await upload('multiple_choice', ['A', 'C'])], [400, 400]);
  assert.equal(await db.evalDatasets.count(), 2);
});

test('the list of blocks holds the start of each text, finds words behind it, and gives all of it on request', async () => {
  await db.chunks.update({ where: { id: 'c1' }, data: { content: `${'ก'.repeat(500)} ÜBER` } });
  await addChunk('c2');
  const get = async query =>
    (await call('GET', 'split', undefined, { query })).chunks.map(c => [c.id, c.content.length]);
  assert.deepEqual((await get('')).sort(), [
    ['c1', 151],
    ['c2', 151]
  ]);
  assert.deepEqual(await get(`?keyword=${encodeURIComponent('über')}`), [['c1', 151]]);
  assert.deepEqual((await get('?full=1')).sort(), [
    ['c1', 505],
    ['c2', 600]
  ]);
  await db.uploadFiles.create({
    data: { id: 'f', projectId, fileName: 'doc.md', fileExt: '.md', path: '', size: 1, md5: '' }
  });
  const ofFile = await call('POST', 'chunks', { array: ['f'] });
  assert.deepEqual(new Set(ofFile.map(({ content }) => content.length)), new Set([151]));
});

test('MinerU on this computer: the text arrives whole, and only the last ending of the name changes', async () => {
  const { minerULocalProcessing } = await import('@/lib/file/file-process/pdf/mineru-local');
  const { runInTask } = await import('@/lib/services/task-context');
  const text = 'ภาษาไทย'.repeat(20000);
  const body = Buffer.from(JSON.stringify({ results: { x: { md_content: text } } }));
  const server = http.createServer(async (request, response) => {
    for await (const _ of request);
    // Pieces that end in the middle of a character
    for (let i = 0; i < body.length; i += 65536) {
      response.write(body.subarray(i, i + 65536));
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    response.end();
  });
  await new Promise(resolve => server.listen(0, resolve));
  try {
    const minerULocalUrl = `http://127.0.0.1:${server.address().port}`;
    fs.writeFileSync(path.join(project, 'task-config.json'), JSON.stringify({ minerULocalUrl }));
    fs.writeFileSync(path.join(project, 'files', 'a.pdf.pdf'), '%PDF');
    const task = { projectId, userId: 'u', taskType: 'file-processing', status: 0, language: 'en', modelInfo: '{}' };
    const { id } = await db.task.create({ data: task });
    const options = {
      updateTask: async () => {},
      task: { id, completedCount: 0 },
      message: { current: { totalPage: 1 } }
    };
    await runInTask(id, () => minerULocalProcessing(projectId, 'a.pdf.pdf', options));
    assert.equal(fs.readFileSync(path.join(project, 'files', 'a.pdf.md'), 'utf8') === text, true);
  } finally {
    server.close();
  }
});

test('a chosen file: endings in capitals are read, other types and other encodings are refused', async () => {
  const { getContent } = await import('@/lib/file/file-process/get-content');
  const { checkFiles } = await import('@/lib/file/file-process/check-file');
  const t = key => key;
  const files = ['a.MD', 'b.Pdf', 'c.exe', 'd'].map(name => new File(['ก'], name));
  const { valid, unsupported } = checkFiles(files);
  assert.deepEqual([valid, unsupported], [files.slice(0, 2), files.slice(2)]);
  const thai874 = Uint8Array.from([0xc0, 0xd2, 0xc9, 0xd2]);
  assert.equal((await getContent(new File(['ก'], 'a.txt.TXT'), t)).fileName, 'a.txt.md');
  assert.equal((await getContent(new File([thai874], 'b.PDF'), t)).fileName, 'b.pdf');
  await assert.rejects(getContent(new File([thai874], 'c.txt'), t), /notUtf8/);
});

test('the questions of a block are saved for all of its GA pairs or for none', async () => {
  fs.writeFileSync(path.join(project, 'task-config.json'), '{"questionMaskRemovingProbability":0}');
  await db.uploadFiles.create({
    data: { id: 'f', projectId, fileName: 'doc.md', fileExt: '.md', path: '', size: 1, md5: '' }
  });
  const pair = { projectId, fileId: 'f', genreTitle: 'g', genreDesc: '', audienceTitle: 'a', audienceDesc: '' };
  for (const pairNumber of [1, 2])
    await db.gaPairs.create({ data: { ...pair, id: `g${pairNumber}`, pairNumber, isActive: true } });
  let calls = 0;
  const answer = () => (calls++ % 2 === 0 ? '["Q?"]' : '[{"question":"Q?","label":"l"}]');
  ai.reply = () => (calls < 2 ? answer() : { status: 401, text: '{"error":{"message":"no credit"}}' });
  await runTask('question-generation');
  assert.equal(await db.questions.count(), 0);
  calls = 0;
  ai.reply = answer;
  assert.equal((await runTask('question-generation')).status, 1);
  const saved = await db.questions.findMany({ orderBy: { gaPairId: 'asc' } });
  assert.deepEqual(
    saved.map(({ gaPairId, question, label }) => [gaPairId, question, label]),
    [
      ['g1', 'Q?', 'l'],
      ['g2', 'Q?', 'l']
    ]
  );
});

test('distillation with conversations stops before the first AI call when their settings are missing', async () => {
  let calls = 0;
  ai.reply = () => {
    calls++;
    return '[]';
  };
  const note = { topic: 't', levels: 1, tagsPerLevel: 1, questionsPerTag: 1, estimatedQuestions: 1 };
  const task = await runTask('data-distillation', { note: JSON.stringify({ ...note, datasetType: 'both' }) });
  assert.deepEqual([task.status, calls], [2, 0]);
  assert.match(task.note, /missing multi-turn config/);
});

test('an image question keeps its answer after its text changed', async () => {
  const { getImageDetailWithQuestions } = await import('@/lib/services/images');
  await db.images.create({ data: { id: 'i', projectId, imageName: 'a.png', path: '', size: 1 } });
  for (const id of ['q', 'r', 's']) await addQuestion({ id, imageId: 'i', imageName: 'a.png', question: id });
  const row = { projectId, imageId: 'i', imageName: 'a.png', answer: 'a', model: 'm' };
  await db.imageDatasets.create({ data: { ...row, questionId: 'q', question: 'before' } });
  // From before the question id was saved
  await db.imageDatasets.create({ data: { ...row, question: 'r' } });
  // Belongs to q, although s has this text now
  await db.imageDatasets.create({ data: { ...row, questionId: 'q', question: 's' } });
  const { answeredQuestions, unansweredQuestions } = await getImageDetailWithQuestions(projectId, 'i');
  const ids = list => list.map(({ id }) => id).sort();
  assert.deepEqual([ids(answeredQuestions), ids(unansweredQuestions)], [['q', 'r'], ['s']]);
});

test('a tag is found as a whole, however the list of tags was written', async () => {
  await addDataset({ id: 'a', tags: '["law"]' });
  await addDataset({ id: 'b', tags: '["lawyer"]' });
  await call('POST', 'datasets/import', { datasets: [{ question: 'x', answer: 'y', tags: 'law, tax' }] });
  const { data } = await call('GET', 'datasets', undefined, { query: '?page=1&size=10&customTag=law' });
  assert.deepEqual(data.map(({ tags }) => tags).sort(), ['["law","tax"]', '["law"]']);

  const found = ['law', 'law,tax', 'tax, law', 'a，law，b', 'a, law ,b'];
  for (const tags of [...found, 'lawyer', 'tax,lawyer', 'tax law', ''])
    await db.evalDatasets.create({
      data: { projectId, question: 'q', questionType: 'open_ended', correctAnswer: 'a', tags }
    });
  const { items } = await call('GET', 'eval-datasets', undefined, { query: '?page=1&pageSize=20&tags=law' });
  assert.deepEqual(items.map(({ tags }) => tags).sort(), found.toSorted());
});

test('a conversation in which the AI did not answer with text is not saved', async () => {
  await addQuestion({ id: 'q', answered: true });
  const config = { multiTurnRounds: 2, multiTurnRoleA: 'a', multiTurnRoleB: 'b', multiTurnScenario: 's' };
  fs.writeFileSync(path.join(project, 'task-config.json'), JSON.stringify(config));
  ai.reply = () => '{"content":{"text":"hi"},"question":["a"]}';
  assert.equal((await runTask('multi-turn-generation')).status, 2);
  assert.equal(await db.datasetConversations.count(), 0);
});

test('a CSV file keeps commas, line breaks and quotes inside its fields', async () => {
  const { parseCsv } = await import('@/lib/util/csv');
  const text = 'question,answer\r\n"Hello, who are you?","I am ""it"",\r\nreally"\r\n\r\na 5" pipe, 0 \r\nalone';
  assert.deepEqual(parseCsv(text), [
    { question: 'Hello, who are you?', answer: 'I am "it",\r\nreally' },
    { question: 'a 5" pipe', answer: '0' },
    { question: 'alone', answer: '' }
  ]);
  assert.deepEqual(parseCsv(''), []);
});

test('an import takes numbers as texts and counts every row once', async () => {
  const datasets = [
    { question: 'q', answer: 0 },
    { question: 7, answer: false },
    { question: 'q', answer: ['a'] },
    { question: ' ', answer: 'a' }
  ];
  const { success, failed, skipped, errors } = await call('POST', 'datasets/import', { datasets });
  assert.deepEqual([success, failed, skipped, errors], [2, 0, 2, [{ row: 3 }, { row: 4 }]]);
  const rows = await db.datasets.findMany();
  assert.deepEqual(rows.map(({ question, answer }) => `${question} ${answer}`).sort(), ['7 false', 'q 0']);
});

test('only a GET is sent again after a lost connection', async t => {
  const { default: request } = await import('@/lib/util/request');
  let sent = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    sent++;
    throw new TypeError('Failed to fetch');
  });
  for (const [options, times] of [
    [undefined, 2],
    [{ method: 'POST' }, 1],
    [{ method: 'DELETE' }, 1]
  ]) {
    sent = 0;
    await assert.rejects(request('/x', options));
    assert.equal(sent, times, options?.method);
  }
});

test('the tags of a conversation may have spaces, and older rows stay readable', async () => {
  const conversation = { projectId, questionId: 'q', question: 'q', chunkId: 'c1', model: 'm', questionLabel: 'l' };
  const talk = { scenario: 's', roleA: 'a', roleB: 'b', turnCount: 1, maxTurns: 1, rawMessages: '[]' };
  for (const tags of ['["needs review","5"]', 'old  words', '2024', ''])
    await db.datasetConversations.create({ data: { ...conversation, ...talk, tags } });
  const { tags } = await call('GET', 'dataset-conversations/tags');
  assert.deepEqual(tags, ['2024', '5', 'needs review', 'old', 'words']);
});

test('a test question cannot be edited into a broken one, but a broken one can be mended', async () => {
  const question = { projectId, question: 'q', tags: '', note: '' };
  const choice = { ...question, questionType: 'single_choice', options: '["x","y"]', correctAnswer: 'B' };
  await db.evalDatasets.create({ data: { ...choice, id: 'good' } });
  await db.evalDatasets.create({ data: { ...choice, id: 'bad', options: 'x, y', correctAnswer: 'y' } });
  await db.evalDatasets.create({
    data: { ...choice, id: 'many', questionType: 'multiple_choice', correctAnswer: '["A","B"]' }
  });
  const { PUT } = await import('@/app/api/projects/[projectId]/eval-datasets/[evalId]/route');
  const edit = async (evalId, body) => {
    const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
    const request = new Request('http://localhost/x', { method: 'PUT', headers, body: JSON.stringify(body) });
    return (await PUT(request, { params: { projectId, evalId } })).status;
  };
  for (const [id, body] of [
    ['good', { options: 'x, y' }],
    ['good', { options: '"xy"' }],
    ['good', { options: '["x"]' }],
    ['good', { correctAnswer: 'C' }],
    ['good', { question: '' }],
    ['many', { correctAnswer: '["A","C"]' }],
    ['many', { correctAnswer: '[]' }]
  ])
    assert.equal(await edit(id, body), 400, JSON.stringify(body));
  assert.equal((await db.evalDatasets.findUnique({ where: { id: 'good' } })).options, '["x","y"]');
  for (const [id, body] of [
    ['good', { options: '["x","y","z"]' }],
    ['good', { correctAnswer: 'C' }],
    ['many', { correctAnswer: '["B"]' }],
    ['bad', { note: 'n' }],
    ['bad', { options: '["x","y"]' }],
    ['bad', { correctAnswer: 'B' }]
  ])
    assert.equal(await edit(id, body), 200, JSON.stringify(body));
});

describe('a picture', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  const addImage = async () => {
    fs.mkdirSync(path.join(project, 'images'), { recursive: true });
    fs.writeFileSync(path.join(project, 'images/a.png'), png);
    await db.images.create({ data: { id: 'i', projectId, imageName: 'a.png', path: '', size: 1 } });
  };

  test('gets the good questions of an AI answer that has odd items too', async () => {
    await addImage();
    await db.modelConfig.updateMany({ data: { type: 'vision' } });
    ai.reply = () => '["What is it?",{"question":"x"}," ","What is it?","Why?"]';
    await call('POST', 'images/questions', { imageName: 'a.png', count: 3, modelConfigId: 'm', language: 'en' });
    const saved = await db.questions.findMany({ where: { imageId: 'i' } });
    assert.deepEqual(saved.map(({ question }) => question).sort(), ['What is it?', 'Why?']);
  });

  test('of a PDF has the name of the PDF, so that the same PDF does not come twice', async () => {
    const { POST } = await import('@/app/api/projects/[projectId]/images/pdf-convert/route');
    const convert = async pages => {
      const body = new FormData();
      body.append('file', new File([makePdf(pages)], 'คู่มือ v1.2.pdf'));
      const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
      const response = await POST(new Request('http://localhost/x', { method: 'POST', headers, body }), {
        params: { projectId }
      });
      const { count, skipped } = await response.json();
      return [response.status, count, skipped];
    };
    assert.deepEqual(await convert(2), [200, 2, []]);
    assert.deepEqual(await convert(2), [200, 2, []]);
    const names = (await db.images.findMany()).map(({ imageName }) => imageName).sort();
    assert.deepEqual(names, ['คู่มือ v1.2-0001.png', 'คู่มือ v1.2-0002.png']);
    assert.ok(!fs.existsSync(path.join(project, 'temp')));
  });

  test('has answers with one before and one after them, also when they are of the same moment', async () => {
    await addImage();
    const answer = { projectId, imageId: 'i', imageName: 'a.png', question: 'q', answer: 'a', model: 'm' };
    const createAt = new Date();
    for (const id of ['a', 'b', 'c']) await db.imageDatasets.create({ data: { ...answer, id, createAt } });
    const neighbour = async (datasetId, direction) =>
      (
        await call('GET', 'image-datasets/[datasetId]', undefined, {
          params: { datasetId },
          query: `?operateType=${direction}`
        })
      )?.id;
    const { data } = await call('GET', 'image-datasets');
    assert.deepEqual(
      data.map(({ id }) => id),
      ['c', 'b', 'a']
    );
    assert.deepEqual(
      [await neighbour('b', 'next'), await neighbour('b', 'prev'), await neighbour('a', 'next')],
      ['a', 'c', undefined]
    );
  });
});

test('a language without prompts of its own gets the English ones, never the Chinese ones', async () => {
  const { promptLanguage } = await import('@/lib/llm/common/prompt-language');
  for (const [language, code] of Object.entries({ en: 'en', it: 'en', 'pt-BR': 'en', tr: 'tr', th: 'th' }))
    assert.equal(promptLanguage(language), code);
  for (const language of ['zh', 'zh-CN', '中文', '', undefined]) assert.equal(promptLanguage(language), 'zh');

  const chinese = /[\u4e00-\u9fff]/;
  const { getQuestionPrompt } = await import('@/lib/llm/prompts/question');
  const { getEnhancedAnswerPrompt } = await import('@/lib/llm/prompts/enhancedAnswer');
  const { distillTagsPrompt } = await import('@/lib/llm/prompts/distillTags');
  const { distillQuestionsPrompt } = await import('@/lib/llm/prompts/distillQuestions');
  const { getLabelRevisePrompt } = await import('@/lib/llm/prompts/labelRevise');
  const { getAssistantReplyPrompt } = await import('@/lib/llm/prompts/multiTurnConversation');
  const { getDefaultScoreAnchors } = await import('@/lib/llm/prompts/scoreAnchors');
  const { getQuestionTemplate } = await import('@/lib/llm/common/question-template');
  const activeGaPair = { genre: 'g', audience: 'a', active: true };
  const texts = async language => [
    await getQuestionPrompt(language, { text: 't', number: 1, activeGaPair }),
    await getEnhancedAnswerPrompt(language, { text: 't', question: 'q', activeGaPair }),
    await distillTagsPrompt(language, { tagPath: 'a', parentTag: 'a', existingTags: ['b'], count: 1 }),
    await distillQuestionsPrompt(language, { tagPath: 'a', currentTag: 'a', existingQuestions: ['b'], count: 1 }),
    await getLabelRevisePrompt(language, { text: 't', existingTags: [], newContent: 'n', deletedContent: 'd' }),
    await getAssistantReplyPrompt(language, { chunkContent: '', conversationHistory: '' }),
    JSON.stringify(getDefaultScoreAnchors('open_ended', language)),
    getQuestionTemplate({ answerType: 'label', labels: 'x' }, language).outputFormatPrompt
  ];
  const english = await texts('en');
  for (const language of ['it', 'pt-BR']) assert.deepEqual(await texts(language), english);
  for (const text of await texts('zh-CN')) assert.match(text, chinese);
  // Turkish has no text of its own here
  assert.doesNotMatch(getQuestionTemplate({ answerType: 'label', labels: 'x' }, 'tr').outputFormatPrompt, chinese);

  // A custom prompt is found under the key that the settings save it with
  const data = { promptType: 'question', promptKey: 'QUESTION_PROMPT_EN', language: 'en', content: 'mine {{text}}' };
  await call('POST', 'custom-prompts', data);
  assert.equal(await getQuestionPrompt('it', { text: 't', number: 1 }, projectId), 'mine t');
});

test('the answer with the labels cannot lose or change the questions', async () => {
  fs.writeFileSync(path.join(project, 'task-config.json'), '{"questionMaskRemovingProbability":0}');
  const generate = async (questions, labelled) => {
    await db.questions.deleteMany();
    const replies = [questions, labelled].map(reply => JSON.stringify(reply));
    ai.reply = () => replies.shift();
    await call(
      'POST',
      'chunks/[chunkId]/questions',
      { modelConfigId: 'm', language: 'en' },
      { params: { chunkId: 'c1' } }
    );
    return (await db.questions.findMany({ orderBy: { question: 'asc' } })).map(q => [q.question, q.label]);
  };
  const both = [
    ['a?', 'x'],
    ['b?', '']
  ];
  const a = { question: 'a?', label: 'x' };
  assert.deepEqual(await generate(['a?', 'b?'], [a]), both, 'left out');
  assert.deepEqual(await generate(['a?', 'b?'], [a, { question: 'b?', label: null }]), both, 'no label');
  assert.deepEqual(await generate(['a?', 'b?'], [a, { label: ['z'] }]), both, 'no question');
  assert.deepEqual(await generate([{ question: 'a?' }, 'b?', null, ' ', 3], [a]), both, 'odd items');
  assert.deepEqual(await generate(['a?'], [{ question: 'A', label: 'x' }]), [['a?', 'x']], 'changed');
  assert.deepEqual(await generate(['a?'], 'I cannot do that'), [['a?', '']], 'no list');
  await assert.rejects(generate([{}, ''], []), /no usable questions/);
});

test('test questions are only saved with an answer that can be graded', async () => {
  const generate = async (type, items) => {
    const config = { questionGenerationLength: 240, evalQuestionTypeRatios: { [type]: 1 } };
    fs.writeFileSync(path.join(project, 'task-config.json'), JSON.stringify(config));
    await db.evalDatasets.deleteMany();
    ai.reply = () => JSON.stringify(items);
    await call(
      'POST',
      'chunks/[chunkId]/eval-questions',
      { modelConfigId: 'm', language: 'en' },
      { params: { chunkId: 'c1' } }
    );
    return (await db.evalDatasets.findMany({ orderBy: { question: 'asc' } })).map(q => q.correctAnswer);
  };
  const ask = (...answers) => answers.map((correctAnswer, i) => ({ question: `q${i}`, correctAnswer }));
  const choose = (...answers) => ask(...answers).map(item => ({ ...item, options: ['cat', 'dog', 'A'] }));
  assert.deepEqual(await generate('true_false', ask(true, false, '✅', 'maybe')), ['✅', '❌', '✅']);
  assert.deepEqual(await generate('single_choice', choose('dog', 'b', 'A', 'cow', 'Z')), ['B', 'B', 'A']);
  assert.deepEqual(await generate('multiple_choice', choose(['cat', 'B'], 'C', [])), ['["A","B"]', '["C"]']);
  assert.deepEqual(await generate('short_answer', ask(42, 'x', null)), ['42', 'x']);
  await assert.rejects(generate('single_choice', ask('A')), /no usable questions/);

  // What the AI makes of a dataset is shown to a person first
  await db.evalDatasets.deleteMany();
  await addDataset({ id: 'd' });
  ai.reply = () => JSON.stringify(ask(true, false));
  const body = { datasetId: 'd', questionType: 'true_false', modelConfigId: 'm', language: 'en' };
  const { data } = await call('POST', 'datasets/generate-eval-variant', body);
  assert.deepEqual(
    data.map(({ correctAnswer }) => correctAnswer),
    ['✅', '❌']
  );
  const items = data.map(item => ({ ...item, questionType: 'true_false' }));
  assert.equal((await call('POST', 'eval-datasets', { items })).count, 2);
  const wrong = [items[0], { ...items[1], correctAnswer: 'no' }];
  await assert.rejects(call('POST', 'eval-datasets', { items: wrong }), /Item 2: .*correctAnswer/);
  assert.equal(await db.evalDatasets.count(), 2, 'all or none');

  for (const [questionType, answer, saved] of [
    ['single_choice', 'dog', 'B'],
    ['multiple_choice', ['cat', 'dog'], '["A","B"]']
  ]) {
    await db.evalDatasets.deleteMany();
    ai.reply = () => JSON.stringify(choose(answer));
    const variants = await call('POST', 'datasets/generate-eval-variant', { ...body, questionType });
    await call('POST', 'eval-datasets', { items: variants.data.map(item => ({ ...item, questionType })) });
    const { correctAnswer, options } = await db.evalDatasets.findFirst();
    assert.deepEqual([correctAnswer, options], [saved, '["cat","dog","A"]']);
  }

  await call('POST', 'eval-datasets', { items });
  const ids = (await db.evalDatasets.findMany({ where: { questionType: 'true_false' } })).map(({ id }) => id);
  assert.equal((await call('DELETE', 'eval-datasets', { ids })).deleted, 2);
  assert.equal(await db.evalDatasets.count(), 1);
});

test('the AI does not write over what a person changed meanwhile', async () => {
  const waitForAi = () => {
    let release;
    const gate = new Promise(resolve => (release = resolve));
    return { gate, release };
  };
  const edit = (id, data) => call('PATCH', 'datasets', data, { query: `?id=${id}` });

  await addQuestion({ id: 'q1' });
  let { gate, release } = waitForAi();
  let calls = 0;
  ai.reply = async () => (calls++ === 0 ? '<think>raw</think>the answer' : (await gate, 'better'));
  const { dataset } = await call('POST', 'datasets', { questionId: 'q1', modelConfigId: 'm', language: 'en' });
  await ai.waitFor(2);
  await edit(dataset.id, { cot: 'mine' });
  release();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await datasetRow(dataset.id)).cot, 'mine');

  await addDataset({ id: 'd', answer: 'old' });
  const optimize = () =>
    call('POST', 'datasets/optimize', { datasetId: 'd', modelConfigId: 'm', advice: 'x', language: 'en' });
  ({ gate, release } = waitForAi());
  ai.reply = async () => (await gate, '{"answer":"of the AI"}');
  const asked = ai.requests.length;
  const optimizing = assert.rejects(optimize(), /changed while the AI/);
  await ai.waitFor(asked + 1);
  await edit('d', { answer: 'mine' });
  release();
  await optimizing;
  assert.equal((await datasetRow('d')).answer, 'mine');
  assert.equal((await optimize()).dataset.answer, 'of the AI');
});

test('a project whose files cannot all be deleted says so, and is no missing project', async t => {
  const { deleteProject } = await import('@/lib/db/projects');
  t.mock.method(fs.promises, 'rm', async () => {
    throw Object.assign(new Error('busy'), { code: 'EBUSY' });
  });
  await assert.rejects(deleteProject(projectId), /was deleted, but not all of its files.*EBUSY.*local-db.p$/);
  assert.equal(await db.projects.count(), 0);
  assert.equal(await deleteProject(projectId), false);
});

test('blocks can be cut without an overlap', async () => {
  const words = Array.from({ length: 400 }, (_, i) => `word${i}`);
  fs.writeFileSync(path.join(project, 'files', 'a.md'), words.join(' '));
  const cut = async chunkOverlap => {
    await db.chunks.deleteMany();
    const config = { splitType: 'recursive', chunkSize: 1000, chunkOverlap, separators: [' '] };
    fs.writeFileSync(path.join(project, 'task-config.json'), JSON.stringify(config));
    const { chunks } = await splitProjectFile(projectId, { fileName: 'a.md', fileId: 'f' });
    return chunks.flatMap(({ content }) => content.trim().split(/\s+/));
  };
  assert.deepEqual(await cut(0), words);
  assert.ok((await cut(200)).length > words.length);
});

test('a save in several steps that fails leaves nothing behind', async () => {
  /** Does something while the database refuses one row, and then again without that */
  const twice = async (write, condition, act, check) => {
    await db.$executeRawUnsafe(
      `CREATE TRIGGER refuse BEFORE ${write} WHEN ${condition} BEGIN SELECT RAISE(ABORT, 'refused'); END`
    );
    try {
      await assert.rejects(act());
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER refuse');
    }
    await check(0);
    await act();
  };

  await addChunk('c2');
  const text = { position: 'end', content: 'added', chunkIds: ['c1', 'c2'] };
  const added = async count =>
    assert.equal(await db.chunks.count({ where: { content: { endsWith: 'x\n\nadded' } } }), count);
  await twice('UPDATE ON Chunks', "NEW.id = 'c2'", () => call('POST', 'chunks/batch-edit', text), added);
  await added(2);

  await db.images.create({ data: { id: 'i', projectId, imageName: 'a.png', path: '', size: 1 } });
  await addQuestion({ id: 'q1', imageId: 'i' });
  const annotation = { imageId: 'i', questionId: 'q1', question: 'q', answerType: 'text', answer: 'a' };
  const answered = async count => {
    assert.equal(await db.imageDatasets.count(), count);
    assert.equal(await db.questions.count({ where: { answered: true } }), count);
  };
  await twice('INSERT ON ImageDatasets', '1', () => call('POST', 'images/annotations', annotation), answered);
  await answered(1);

  const { POST } = await import('@/app/api/projects/[projectId]/eval-datasets/import/route');
  const rows = Array.from({ length: 5000 }, (_, i) => ({ question: `q${i}`, correctAnswer: 'a' }));
  const importRows = async () => {
    const form = new FormData();
    form.set('file', new File([JSON.stringify(rows)], 'a.json'));
    form.set('questionType', 'open_ended');
    const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
    const request = new Request('http://localhost/x', { method: 'POST', headers, body: form });
    const response = await POST(request, { params: { projectId } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.total, rows.length);
  };
  const imported = async count => assert.equal(await db.evalDatasets.count(), count);
  await twice('INSERT ON EvalDatasets', "NEW.question = 'q4900'", importRows, imported);
  await imported(rows.length);
});

test('an image that cannot be read is named, and the others are imported', async t => {
  const { importImagesFromDirectories } = await import('@/lib/services/images/index');
  const { default: files } = await import('node:fs/promises');
  const folder = path.join(dir, 'pictures');
  fs.mkdirSync(folder, { recursive: true });
  for (const name of ['a.png', 'b.png', 'c.png']) fs.writeFileSync(path.join(folder, name), name);
  const copy = files.copyFile;
  t.mock.method(files, 'copyFile', async (from, to) => {
    if (from.endsWith('b.png')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return copy(from, to);
  });
  const { count, failed, skipped } = await importImagesFromDirectories(projectId, [folder]);
  assert.deepEqual({ count, failed, skipped }, { count: 2, failed: ['b.png'], skipped: [] });
  await assert.rejects(importImagesFromDirectories(projectId, [folder, path.join(dir, 'nowhere')]), /ENOENT.*nowhere/);
});

test('the numbers of the monitoring page are the same for days and for hours', async () => {
  const { GET } = await import('@/app/api/monitoring/summary/route');
  const today = new Date().toISOString().slice(0, 10);
  const log = data => ({ projectId, provider: 'openai', model: 'a', dateString: today, ...data });
  await db.llmUsageLogs.deleteMany();
  await db.llmUsageLogs.createMany({
    data: [
      log({ inputTokens: 1, outputTokens: 2, totalTokens: 3, latency: 100 }),
      log({ inputTokens: 10, outputTokens: 20, totalTokens: 30, latency: 300 }),
      log({ model: 'b', status: 'FAILED', latency: 9999, provider: 'ollama' })
    ]
  });
  for (const range of ['24h', '7d', '30d']) {
    const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
    const { summary, trend, modelDistribution, providers } = await (
      await GET(new Request(`http://localhost/x?timeRange=${range}`, { headers }))
    ).json();
    assert.deepEqual(summary, {
      totalTokens: 33,
      inputTokens: 11,
      outputTokens: 22,
      totalCalls: 3,
      successCalls: 2,
      failedCalls: 1,
      totalLatency: 400,
      avgLatency: 200,
      avgTokensPerCall: 11,
      failureRate: 1 / 3
    });
    assert.deepEqual(
      trend.map(({ input, output }) => [input, output]),
      [[11, 22]]
    );
    assert.deepEqual(modelDistribution, [
      { name: 'a', value: 33 },
      { name: 'b', value: 0 }
    ]);
    assert.deepEqual(providers.sort(), ['ollama', 'openai']);
  }
});

test('a CSV row can be read again, whatever its cells hold', async () => {
  const { csvRow, parseCsv } = await import('@/lib/util/csv');
  const cells = { name: 'Sales, "Q1"', error: 'bad\n{"a":1}', calls: 0, none: null };
  const text = [csvRow(Object.keys(cells)), csvRow(Object.values(cells))].join('\n');
  assert.deepEqual(parseCsv(text), [{ ...cells, calls: '0', none: '' }]);
});

test('a migration that fails late stays failed', async t => {
  const { GET, POST } = await import('@/app/api/projects/migrate/route');
  await db.users.update({ where: { id: 'u' }, data: { role: 'admin' } });
  t.after(() => db.users.update({ where: { id: 'u' }, data: { role: 'user' } }));
  t.mock.method(console, 'error', () => {});
  const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
  const ask = (handler, method, query = '') =>
    handler(new Request(`http://localhost/x${query}`, { method, headers })).then(response => response.json());
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  t.mock.method(fs.promises, 'readdir', () => wait(1200).then(() => Promise.reject(new Error('disk gone'))));
  const { taskId } = await ask(POST, 'POST');
  await wait(2400);
  const { task } = await ask(GET, 'GET', `?taskId=${taskId}`);
  assert.deepEqual([task.status, task.error], ['failed', 'disk gone']);
});

test('the quality report filters, sorts and pages the datasets', async () => {
  const { GET } = await import('@/app/api/projects/[projectId]/datasets/quality/route');
  const add = (id, data) =>
    db.datasets.create({
      data: {
        id,
        projectId,
        questionId: id,
        question: `question ${id}`,
        answer: `an answer that is long enough ${id}`,
        chunkName: 'c1',
        chunkContent: '',
        model: 'm',
        questionLabel: '',
        cot: 'because',
        confirmed: true,
        ...data
      }
    });
  await add('fine');
  await add('no-cot', { cot: '' });
  await add('empty', { answer: '' });
  for (const id of ['t1', 't2']) {
    await db.questions.create({ data: { id, projectId, chunkId: 'c1', question: 'q', label: '', templateId: 't' } });
    await add(id, { question: 'same for every chunk' });
  }
  const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
  const ask = async query => {
    const request = new Request(`http://localhost/x?${new URLSearchParams(query)}`, { headers });
    const { items, pagination } = await (await GET(request, { params: { projectId } })).json();
    return { ids: items.map(({ id }) => id), page: pagination.page, total: pagination.total };
  };
  assert.deepEqual((await ask({})).ids, ['empty', 'no-cot']);
  assert.deepEqual((await ask({ issue: 'blocking' })).ids, ['empty']);
  assert.deepEqual((await ask({ issue: 'missing_cot' })).ids, ['no-cot']);
  assert.deepEqual((await ask({ issue: 'conflicting_answer' })).ids, []);
  assert.deepEqual((await ask({ issue: 'ready' })).ids.sort(), ['fine', 'no-cot', 't1', 't2']);
  // A page after the last one is the last one
  const last = await ask({ issue: 'all', pageSize: 2, page: 9 });
  assert.deepEqual([last.ids.length, last.page, last.total], [1, 3, 5]);

  // The report is kept until the data changes
  await db.datasets.update({ where: { id: 'fine' }, data: { answer: '' } });
  assert.deepEqual((await ask({ issue: 'blocking' })).ids.sort(), ['empty', 'fine']);
  await db.datasets.delete({ where: { id: 'empty' } });
  assert.deepEqual((await ask({ issue: 'blocking' })).ids, ['fine']);
});
