import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

// A throwaway database, never the real one in prisma/ or local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-test-'));
// Waits 1 instead of 5 seconds for a lock
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}?socket_timeout=1`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });

const { db, oneConnection } = await import('@/lib/db/index');
const { batchSaveTags, deleteTag, updateTag } = await import('@/lib/db/tags');
const { getDatasetsIds } = await import('@/lib/db/datasets');
const { getQuestionsByTag } = await import('@/lib/db/questions');
const { getActiveGaPairsByFileId, getGaPairsByFileId, saveGaPairs } = await import('@/lib/db/ga-pairs');
const { without } = await import('@/lib/util/gone-items');
const { hasFileWithSameName, saveNewFile } = await import('@/lib/db/upload-files');
const { getProjectPath } = await import('@/lib/db/base');
const { formatDataBatch } = await import('@/lib/util/datasetFormat');
const { extractChoices } = await import('@/lib/services/evaluation/choices');
const { getAssistantReplyPrompt } = await import('@/lib/llm/prompts/multiTurnConversation');
const { distillQuestionsPrompt } = await import('@/lib/llm/prompts/distillQuestions');

const projectId = 'p';
const addQuestion = label => db.questions.create({ data: { projectId, chunkId: 'c', question: `q-${label}`, label } });
const addDataset = questionLabel =>
  db.datasets.create({
    data: {
      projectId,
      questionId: 'x',
      question: 'q',
      answer: 'a',
      chunkName: 'c',
      chunkContent: '',
      model: 'm',
      questionLabel,
      cot: ''
    }
  });
const tagByLabel = label => db.tags.findFirst({ where: { label } });

before(async () => {
  await db.projects.create({ data: { id: projectId, name: 'n', description: '' } });
  await db.chunks.create({
    data: { id: 'c', name: 'c', projectId, fileId: 'f', fileName: 'f', content: '', summary: '', size: 1 }
  });
});

beforeEach(async () => {
  await db.datasets.deleteMany();
  await db.questions.deleteMany();
  await db.tags.deleteMany();
});

after(async () => {
  await db.$disconnect();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('GA pairs of a file stay when new ones cannot be saved, and other projects do not see them', async () => {
  await db.uploadFiles.create({
    data: { id: 'ga', projectId, fileName: 'f', size: 1, md5: '', fileExt: '.md', path: '' }
  });
  const pair = title => ({ genre: { title, description: '' }, audience: { title, description: '' } });
  const titles = async () => (await getGaPairsByFileId(projectId, 'ga')).map(({ genreTitle }) => genreTitle);
  await saveGaPairs(projectId, 'ga', [pair('old')]);
  await assert.rejects(saveGaPairs(projectId, 'ga', [pair('new'), pair(undefined)]));
  assert.deepEqual(await titles(), ['old']);
  assert.deepEqual(await getGaPairsByFileId('other', 'ga'), []);
  assert.deepEqual(await getActiveGaPairsByFileId('other', 'ga'), []);
  assert.equal((await getActiveGaPairsByFileId(projectId, 'ga')).length, 1);
  await saveGaPairs(projectId, 'ga', [pair('new')]);
  assert.deepEqual(await titles(), ['new']);
});

test('only the ids that are gone leave a selection', () => {
  assert.deepEqual(without(['b', 'x'])(['a', 'b', 'c']), ['a', 'c']);
});

test('project paths cannot leave the data directory', async () => {
  for (const id of ['..', '.', '', 'a/b', 'a\\b', 'x" & calc', undefined, ['..']]) {
    await assert.rejects(getProjectPath(id), /Invalid project ID/);
  }
  assert.equal(path.basename(await getProjectPath('V1StGXR8_Z-j')), 'V1StGXR8_Z-j');
});

test('a second file with the same name is detected, also across .pdf and .md', async () => {
  await db.uploadFiles.create({
    data: { projectId, fileName: 'Report.pdf', size: 1, md5: 'm', fileExt: '.pdf', path: '' }
  });
  assert.equal(await hasFileWithSameName(projectId, 'report.md'), true);
  assert.equal(await hasFileWithSameName(projectId, 'report2.md'), false);
  assert.equal(await hasFileWithSameName('other', 'Report.pdf'), false);
});

test('of files with the same name that are saved at once only one gets it, and none is written over', async t => {
  const folder = path.join(await getProjectPath(projectId), 'files');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const names = ['same.md', 'same.pdf', 'SAME.md', 'same.md'];
  const saved = await Promise.all(names.map(fileName => saveNewFile({ projectId, fileName, content: fileName })));
  const [row, ...more] = saved.filter(Boolean);
  assert.deepEqual(more, []);
  assert.deepEqual(fs.readdirSync(folder), [row.fileName]);
  assert.equal(fs.readFileSync(path.join(folder, row.fileName), 'utf8'), row.fileName);
  assert.deepEqual([row.size, row.fileExt, row.path], [row.fileName.length, path.extname(row.fileName), folder]);
  assert.equal(row.md5, createHash('md5').update(row.fileName).digest('hex'));

  // The name is free again when the file cannot be written
  fs.mkdirSync(path.join(folder, 'folder.md'));
  await assert.rejects(saveNewFile({ projectId, fileName: 'folder.md', content: 'x' }));
  assert.equal(await hasFileWithSameName(projectId, 'folder.md'), false);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['folder.md', row.fileName].sort());
});

test('a failed tag save keeps the old tag tree', async () => {
  await batchSaveTags(projectId, [{ label: 'A', child: [{ label: 'B' }] }]);
  await assert.rejects(batchSaveTags(projectId, [{ label: 'C' }, { name: 'no label' }]));
  assert.deepEqual(
    (await db.tags.findMany({ orderBy: { label: 'asc' } })).map(t => t.label),
    ['A', 'B']
  );
});

test('deleting a tag keeps data that a same-named tag still uses', async () => {
  await batchSaveTags(projectId, [
    { label: 'A', child: [{ label: 'Intro' }, { label: 'Only A' }] },
    { label: 'B', child: [{ label: 'Intro' }] }
  ]);
  for (const label of ['Intro', 'Only A']) {
    await addQuestion(label);
    await addDataset(label);
  }

  await deleteTag((await tagByLabel('A')).id);
  assert.deepEqual(
    (await db.questions.findMany()).map(q => q.label),
    ['Intro']
  );
  assert.deepEqual(
    (await db.datasets.findMany()).map(d => d.questionLabel),
    ['Intro']
  );

  await deleteTag((await tagByLabel('B')).id);
  assert.equal(await db.questions.count(), 0);
  assert.equal(await db.tags.count(), 0);
});

test('renaming a tag renames the label on its questions and datasets', async () => {
  await batchSaveTags(projectId, [{ label: 'Old' }]);
  await addQuestion('Old');
  await addDataset('Old');
  await updateTag('New', (await tagByLabel('Old')).id);
  assert.equal((await db.questions.findFirst()).label, 'New');
  assert.equal((await db.datasets.findFirst()).questionLabel, 'New');
});

test('filters: datasets without COT, uncategorized questions without any tags', async () => {
  await addDataset('x');
  await addQuestion('x');
  assert.equal((await getDatasetsIds(projectId, { hasCot: 'no' })).length, 1);
  assert.equal((await getQuestionsByTag(projectId, 'uncategorized')).length, 1);
});

test('prompts contain the document and the existing questions', async () => {
  const reply = await getAssistantReplyPrompt('en', {
    scenario: 's',
    roleA: 'a',
    roleB: 'b',
    chunkContent: 'REALDOC',
    conversationHistory: 'h',
    currentRound: 1,
    totalRounds: 2
  });
  assert.match(reply, /REALDOC/);
  for (const language of ['zh-CN', 'en', 'tr', 'th']) {
    const prompt = await distillQuestionsPrompt(language, {
      tagPath: 'x',
      currentTag: 'x',
      existingQuestions: ['OLDQ']
    });
    assert.match(prompt, /OLDQ/, language);
    assert.doesNotMatch(prompt, /\{\{existingQuestions/, language);
  }
});

test('single choice answers', () => {
  const cases = {
    B: 'B',
    b: 'B',
    '**B**': 'B',
    '(B)': 'B',
    'B. Paris': 'B',
    'b) a city': 'B',
    'B: Vitamin C': 'B',
    'B. Vitamin C': 'B',
    'The answer is B': 'B',
    'Answer: C': 'C',
    '答案是B。': 'B',
    'คำตอบคือ B': 'B',
    'The answer is B, not A': 'B',
    'Answer A is wrong. The answer is **B**': 'B',
    'คำตอบคือข้อ B เพราะ A ผิด': 'B',
    'I do not know': '',
    '': ''
  };
  for (const [answer, expected] of Object.entries(cases))
    assert.equal(extractChoices(answer, 4, true), expected, answer);
  const open = [
    'A or B',
    'The answer is A or B',
    'คำตอบคือ A หรือ B',
    '答案是A或B',
    'I thought the answer is A, but the answer is B'
  ];
  for (const answer of open) assert.notEqual(extractChoices(answer, 4, true).length, 1, answer);
});

test('multiple choice answers', () => {
  const cases = {
    AC: 'AC',
    'C, A': 'AC',
    'A and C': 'AC',
    '["A","C"]': 'AC',
    'Answer: A, C': 'AC',
    'a,c': 'AC',
    'The answers are A and C. B is wrong because': 'AC',
    'คำตอบคือ A และ C ส่วน B ผิด': 'AC',
    AAC: 'AC'
  };
  for (const [answer, expected] of Object.entries(cases)) assert.equal(extractChoices(answer, 4), expected, answer);
});

test('export format keeps the reasoning inside <think> and sets its language', () => {
  const row = { question: 'q', answer: 'a', cot: 'c', questionLabel: '1.1 Data Science', chunkContent: 'text' };
  const [alpaca] = formatDataBatch([row], { formatType: 'alpaca', alpacaFieldType: 'instruction', includeCOT: true });
  assert.equal(alpaca.output, '<think>c</think>\na');
  const [thinking] = formatDataBatch([row], { formatType: 'multilingualthinking', reasoningLanguage: 'Thai' });
  assert.equal(thinking.reasoning_language, 'Thai');
  const customFields = { questionField: 'q', answerField: 'a', includeLabels: true, includeChunk: true };
  assert.deepEqual(formatDataBatch([row], { formatType: 'custom', customFields }), [
    { q: 'q', a: 'a', label: 'Data Science', chunk: 'text' }
  ]);
});

const PAIR = { question: 'q', answer: 'new', cot: '', aiReviewData: '{"original":{"answer":"old","cot":""}}' };
const pairOf = (data, options) => formatDataBatch([{ ...PAIR, ...data }], { formatType: 'dpo', ...options });
const kept = original => ({ aiReviewData: JSON.stringify({ original }) });

test('DPO puts the answer after the correction against the one before it', () => {
  const said = content => [{ role: 'assistant', content }];
  const prompt = [{ role: 'user', content: 'q' }];
  assert.deepEqual(pairOf(), [{ prompt, chosen: said('new'), rejected: said('old') }]);
  const [{ prompt: withSystem }] = pairOf({}, { systemPrompt: 's' });
  assert.deepEqual(withSystem, [{ role: 'system', content: 's' }, ...prompt]);
});

test('DPO has reasoning on both sides or on none', () => {
  const both = { cot: 'c2', ...kept({ answer: 'old', cot: 'c1' }) };
  const texts = rows => rows.map(({ chosen, rejected }) => [chosen[0].content, rejected[0].content]);
  const includeCOT = true;
  assert.deepEqual(texts(pairOf(both, { includeCOT })), [['<think>c2</think>\nnew', '<think>c1</think>\nold']]);
  assert.deepEqual(texts(pairOf(both)), [['new', 'old']]);
  assert.deepEqual(texts(pairOf({ cot: 'c2' }, { includeCOT })), [['new', 'old']]);
});

test('DPO leaves out what teaches nothing', () => {
  assert.deepEqual(pairOf({ aiReviewData: '' }), []);
  assert.deepEqual(pairOf({ aiReviewData: '{"reason":"ok"}' }), []);
  assert.deepEqual(pairOf(kept({ answer: ' ', cot: '' })), []);
  assert.deepEqual(pairOf(kept({ answer: 'new ', cot: '' })), []);
  // The autopilot takes these out, and nobody sees the difference
  assert.deepEqual(pairOf(kept({ answer: 'n\u200Bew', cot: '' })), []);
  const onlyReasoning = { cot: 'c2', ...kept({ answer: 'new', cot: 'c1' }) };
  assert.deepEqual(pairOf(onlyReasoning), []);
  assert.equal(pairOf(onlyReasoning, { includeCOT: true }).length, 1);
});

test('the database address gets one connection, unless it names a number itself', () => {
  for (const [from, to] of [
    ['file:./db.sqlite', 'file:./db.sqlite?connection_limit=1'],
    ['file:C:\\Users\\ก ข#1\\db.sqlite', 'file:C:\\Users\\ก ข#1\\db.sqlite?connection_limit=1'],
    ['file:/a/db.sqlite?socket_timeout=9', 'file:/a/db.sqlite?socket_timeout=9&connection_limit=1'],
    ['file:/a/db.sqlite?socket_timeout=9&connection_limit=3', 'file:/a/db.sqlite?socket_timeout=9&connection_limit=3'],
    [undefined, undefined]
  ])
    assert.equal(oneConnection(from), to);
});

test('a write waits for a long transaction instead of failing at the lock of SQLite', async () => {
  let entered;
  const inside = new Promise(resolve => (entered = resolve));
  const long = db.$transaction(async tx => {
    await tx.projects.update({ where: { id: projectId }, data: { description: 'long' } });
    entered();
    // Longer than the socket_timeout above, after which a second connection gives up
    await new Promise(resolve => setTimeout(resolve, 2500));
  });
  await inside;
  await Promise.all([
    long,
    db.projects.update({ where: { id: projectId }, data: { description: 'short' } }),
    db.$transaction(tx => tx.projects.count())
  ]);
  assert.equal((await db.projects.findUnique({ where: { id: projectId } })).description, 'short');
});
