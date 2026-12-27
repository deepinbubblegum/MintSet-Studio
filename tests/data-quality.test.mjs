// What goes into a dataset has to be complete: no text, image, answer or grade may get lost or change on the way
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { startAi } from './e2e/harness.mjs';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');
const JSZip = require('jszip');
const domino = createRequire(require.resolve('turndown'))('@mixmark-io/domino');

// A throwaway database and folder, never the real ones in prisma/ and local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-quality-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.chdir(dir);
process.env.INITED = 'true';
process.env.INTERNAL_AUTH_SECRET = 'the secret';

const { db } = await import('@/lib/db/index');
const { default: LLMClient } = await import('@/lib/llm/core/index');
const { extractJsonFromLLMOutput, safeParseJSON } = await import('@/lib/llm/common/util');
const { processPrompt } = await import('@/lib/llm/common/prompt-loader');
const { getQuestionPrompt } = await import('@/lib/llm/prompts/question');
const { splitMarkdown } = (await import('@/lib/file/split-markdown/index')).default;
const { processEpub } = await import('@/lib/file/file-process/epub/index');
const { parseJudgeResponse } = await import('@/lib/services/evaluation');
const { getEvalResultsByTaskId, getEvalResultsStats } = await import('@/lib/db/evalResults');
const { generateDatasetForQuestion } = await import('@/lib/services/datasets');
const { runForUser } = await import('@/lib/services/task-context');
const { processTask } = await import('@/lib/services/tasks/index');
const { recoverPendingTasks } = await import('@/lib/services/tasks/recovery');
const { createSession } = await import('@/lib/auth/session');
const { getImages } = await import('@/lib/db/images');
const { getProjectTocByName, splitProjectFile } = await import('@/lib/file/text-splitter');
const { batchSaveTags } = await import('@/lib/db/tags');
const { handleDomainTree } = await import('@/lib/util/domain-tree');
const { hasFileWithSameName, saveNewFile } = await import('@/lib/db/upload-files');
const { DEFAULT_SETTINGS } = await import('@/constant/setting');
const { POST: exportDatasets } = await import('@/app/api/projects/[projectId]/datasets/export/route');
const { POST: importZip } = await import('@/app/api/projects/[projectId]/images/zip-import/route');

const projectId = 'p';
const person = { userId: 'u', projectId };
const project = path.join(dir, 'local-db', projectId);
const row = id => db.task.findUnique({ where: { id } });
let ai;
let model;

beforeEach(async () => {
  ai?.stop();
  ai = await startAi();
  await db.projects.deleteMany();
  await db.users.deleteMany();
  await db.evalResults.deleteMany();
  await db.users.create({ data: { id: 'u', username: 'user', passwordHash: 'x' } });
  await db.projects.create({ data: { id: projectId, name: 'p', description: '', ownerId: 'u' } });
  await db.projectMembers.create({ data: { projectId, userId: 'u' } });
  const add = data =>
    db.modelConfig.create({
      data: {
        projectId,
        userId: 'u',
        providerId: 'openai',
        providerName: 'p',
        endpoint: ai.url,
        apiKey: 'key',
        modelName: data.modelId,
        type: 'text',
        temperature: 0,
        maxTokens: 77,
        topP: 0.4,
        topK: 0,
        status: 1,
        ...data
      }
    });
  model = await add({ id: 'm', modelId: 'mock' });
  await add({ id: 'judge', modelId: 'judge' });
  for (const id of ['c1', 'c2'])
    await db.chunks.create({
      data: { id, projectId, name: id, fileId: 'f', fileName: 'doc.md', content: `text of ${id}`, summary: '', size: 9 }
    });
  fs.rmSync(project, { recursive: true, force: true });
  for (const name of ['files', 'toc', 'images']) fs.mkdirSync(path.join(project, name), { recursive: true });
  fs.writeFileSync(path.join(project, 'files/doc.md'), '# Title\n\ntext\n');
  fs.writeFileSync(path.join(project, 'task-config.json'), '{"questionGenerationLength":2,"concurrencyLimit":1}');
});
after(async () => {
  ai.stop();
  await db.$disconnect();
  process.chdir(os.tmpdir());
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const makeTask = data =>
  db.task.create({
    data: { projectId, userId: 'u', status: 0, language: 'en', modelConfigId: 'm', modelInfo: '{}', ...data }
  });
const makeQuestion = data =>
  db.questions.create({ data: { projectId, chunkId: 'c1', question: 'q', label: 'l', ...data } });

describe('splitting a document', () => {
  const plain = text => text.replace(/\s/g, '');
  const thai = 'ผู้ป่วยควรรับประทานยาหลังอาหารทันทีและหลีกเลี่ยงการขับขี่ยานพาหนะ ';
  const documents = {
    'Thai with a decimal near the start': `ปริมาณ 1.5 มิลลิกรัม ${thai.repeat(40)}`,
    'Thai with decimals everywhere': `ข้อ 1.2 ${thai}`.repeat(60),
    'no sentence marks at all': thai.repeat(60),
    'an end without a full stop': `${'A sentence. '.repeat(300)}and the end`,
    'marks at the start': `...${'x'.repeat(3000)}`,
    'short, too long, and short sentences': `Short. ${'x'.repeat(4500)}. Last.`,
    'a paragraph of exactly the maximum': `${'a'.repeat(1999)}\n\nbb\n\n${'c'.repeat(2000)}`,
    'a table': `| a | b |\n${'| cell | 1.5 mg |\n'.repeat(200)}Note. End`,
    'long and short sections': `intro\n\n# One\n${'A b c. '.repeat(500)}\n## Two\nshort\n## Three\n${'d'.repeat(1800)}\n# Four\nend`,
    'only short sections': '# One\na\n## Two\nb\n# Three\n',
    'headings without text': `# One\n# Two\n${'e'.repeat(1990)}`
  };
  for (const [name, text] of Object.entries(documents))
    test(`keeps everything once and in order: ${name}`, () => {
      for (const [min, max] of [
        [1500, 2000],
        [100, 300],
        [3000, 2000]
      ]) {
        const contents = splitMarkdown(text, min, max).map(({ content }) => content);
        assert.equal(plain(contents.join('')), plain(text), `${min}-${max}`);
        assert.ok(contents.every(content => content.length > 0 && content.trim().length <= max));
      }
    });
});

test('a number is not split at its decimal point', () => {
  const chunks = splitMarkdown('Take 1.5 mg now. '.repeat(20), 10, 40);
  assert.ok(chunks.length > 3);
  for (const { content } of chunks) assert.match(content.trim(), /^Take .* now\.$/);
});

test('an EPUB keeps its headings, paragraphs and lists', async t => {
  // The browser's own parser is not there in Node
  globalThis.DOMParser = class {
    parseFromString = text => domino.createWindow(text).document;
  };
  t.after(() => delete globalThis.DOMParser);
  let link = 'a.xhtml';
  const convert = async (title, file = 'o/a.xhtml') => {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', '<container><rootfile full-path="o/c.opf"></rootfile></container>');
    zip.file(
      'o/c.opf',
      `<package><dc:title>Book</dc:title><item id="a" href="${link}" media-type="application/xhtml+xml"></item>
    <itemref idref="a"></itemref></package>`
    );
    const body = '<h2>Rule</h2><p>First <b>para</b>.</p><p>Second.</p><ul><li>one</li><li>two</li></ul>';
    zip.file(file, `<html><head><title>${title}</title></head><body>${body}</body></html>`);
    const markdown = await processEpub(await zip.generateAsync({ type: 'arraybuffer' }));
    return markdown.split('\n').filter(Boolean);
  };
  const text = ['## Rule', 'First **para**.', 'Second.', '*   one', '*   two'];
  assert.deepEqual(await convert('Chapter'), ['# Book', '## Chapter', ...text]);
  assert.deepEqual(await convert('Rule'), ['# Book', ...text]);

  // Links are encoded and can lead out of the folder. A chapter that is not there is said, not left out
  link = '../Text/chapter%202.xhtml';
  assert.deepEqual(await convert('Rule', 'Text/chapter 2.xhtml'), ['# Book', ...text]);
  await assert.rejects(convert('Rule', 'Text/other.xhtml'), /chapter%202\.xhtml/);
});

test('a project without saved settings splits with the lengths that the settings page shows', async () => {
  fs.rmSync(path.join(project, 'task-config.json'));
  fs.writeFileSync(path.join(project, 'files/doc.md'), 'A sentence - of a text. '.repeat(1000));
  const file = { fileName: 'doc.md', fileId: 'f' };
  const longest = async () => Math.max(...(await splitProjectFile(projectId, file)).chunks.map(({ size }) => size));
  const markdown = await longest();
  assert.ok(markdown > 3900 && markdown <= DEFAULT_SETTINGS.textSplitMaxLength, String(markdown));
  fs.writeFileSync(path.join(project, 'task-config.json'), '{"splitType":"recursive"}');
  const recursive = await longest();
  assert.ok(recursive > 2900 && recursive <= 3000, String(recursive));
});

test('the headings of a deleted file are those of this file only', async () => {
  for (const name of ['a', 'ba', 'v1.2'])
    fs.writeFileSync(
      path.join(project, `toc/${name}-toc.json`),
      JSON.stringify([{ title: `In ${name}`, children: [] }])
    );
  for (const [file, name] of [
    ['a.pdf', 'a'],
    ['a.md', 'a'],
    ['v1.2.docx', 'v1.2']
  ]) {
    const toc = await getProjectTocByName(projectId, file);
    assert.deepEqual(toc.match(/In \S+/g), [`In ${name}`], file);
  }
  assert.equal(await getProjectTocByName(projectId, 'none.pdf'), '');
});

describe('an export in batches', () => {
  const add = (id, minute, questionLabel = 'l') => {
    const texts = { question: id, answer: 'a', cot: '', model: 'm', chunkName: 'c', chunkContent: '' };
    const createAt = new Date(Date.UTC(2026, 0, 1, 0, minute));
    return db.datasets.create({ data: { ...texts, id, projectId, questionId: id, questionLabel, createAt } });
  };
  const ask = async body => {
    const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
    const options = { method: 'POST', headers, body: JSON.stringify({ batchSize: 2, ...body }) };
    const response = await exportDatasets(new Request('http://localhost/x', options), { params: { projectId } });
    return { status: response.status, ...(await response.json()) };
  };
  /** As the page does it: what one answer says about the place goes into the next question */
  const readAll = async (body, change) => {
    const seen = [];
    let place = {};
    for (let i = 0, more = true; more && i < 10; i++) {
      const {
        status,
        data,
        hasMore,
        offset,
        after,
        selectedIds = place.selectedIds
      } = await ask({ ...body, ...place });
      assert.equal(status, 200);
      seen.push(...data.map(({ question }) => question));
      if (i === 0) await change();
      more = hasMore;
      place = { offset, after, selectedIds };
    }
    return seen;
  };
  // The first batch is e and d. One of the two, where the next batch begins, goes away
  const change = async () => {
    await add('new-1', 10);
    await add('new-2', 11);
    await db.datasets.delete({ where: { id: 'd' } });
  };
  beforeEach(async () => {
    // Some came in at the same time
    for (const [id, minute] of Object.entries({ a: 1, b: 2, c: 2, d: 2, e: 3 })) await add(id, minute);
  });

  test('has every row once while others are added and deleted', async () => {
    assert.deepEqual(await readAll({}, change), ['e', 'd', 'c', 'b', 'a']);
  });

  test('does so when it is balanced by tags too', async () => {
    const balanceConfig = [{ tagLabel: 'l', maxCount: 5 }];
    const seen = await readAll({ balanceMode: true, balanceConfig }, change);
    assert.deepEqual([seen.length, seen.filter(id => id !== 'd').sort()], [new Set(seen).size, ['a', 'b', 'c', 'e']]);
  });

  test('refuses a place that it does not know', async () => {
    for (const body of [{ offset: 2 }, { after: { id: 'a' } }, { after: { id: { not: 'a' }, createAt: '2026-01-01' } }])
      assert.equal((await ask(body)).status, 400, JSON.stringify(body));
  });
});

test('the list of images counts and filters', async () => {
  const createAt = new Date();
  for (let i = 0; i < 30; i++) {
    const id = `i${String(i).padStart(2, '0')}`;
    await db.images.create({ data: { id, projectId, imageName: `${id}.png`, path: 'x', size: 1, createAt } });
    fs.writeFileSync(path.join(project, 'images', `${id}.png`), id);
  }
  for (const imageId of ['i01', 'i01', 'i02']) await makeQuestion({ imageId });
  const dataset = { projectId, imageName: 'x', question: 'q', answer: 'a', model: 'm' };
  for (const imageId of ['i02', 'i03']) await db.imageDatasets.create({ data: { ...dataset, imageId } });
  const list = (page, size, ...filters) => getImages(projectId, page, size, '', ...filters);
  const ids = ({ data }) => data.map(({ id }) => id).sort();

  // The route passes null for what the page leaves out
  const first = await list(1, 20, null, null, null);
  const second = await list(2, 20, null, null, null);
  assert.deepEqual([first.total, new Set([...ids(first), ...ids(second)]).size], [30, 30]);
  const [two] = second.data.filter(({ id }) => id === 'i02');
  assert.deepEqual([two.questionCount, two.datasetCount], [1, 1]);
  assert.equal(two.base64, `data:image/png;base64,${Buffer.from('i02').toString('base64')}`);

  assert.deepEqual(ids(await list(1, 20, 'true', null)), ['i01', 'i02']);
  assert.deepEqual(ids(await list(1, 20, null, 'true')), ['i02', 'i03']);
  assert.deepEqual(ids(await list(1, 20, 'true', 'false')), ['i01']);
  const without = await list(2, 20, 'false', 'false');
  assert.deepEqual([without.total, without.data.length], [27, 7]);
  assert.equal((await list(1, 1, null, null, 'true')).data.length, 30);
});

describe('images from a zip', () => {
  const send = async entries => {
    const zip = new AdmZip();
    for (const [name, text] of Object.entries(entries)) zip.addFile(name, Buffer.from(text));
    const body = new FormData();
    body.append('file', new File([zip.toBuffer()], 'a.zip'));
    const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
    const request = new Request('http://localhost/x', { method: 'POST', headers, body });
    const response = await importZip(request, { params: { projectId } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const stored = () =>
    Object.fromEntries(
      fs
        .readdirSync(path.join(project, 'images'))
        .map(f => [f, fs.readFileSync(path.join(project, 'images', f), 'utf8')])
    );

  test('with the same name in two folders are all kept', async () => {
    const { count, skipped } = await send({
      'cat/1.png': 'cat',
      'dog/1.png': 'dog',
      'dog_1.png': 'other',
      'cat/2.png': '2'
    });
    assert.deepEqual([count, skipped], [4, []]);
    assert.deepEqual(Object.values(stored()).sort(), ['2', 'cat', 'dog', 'other']);
    assert.deepEqual([stored()['cat_1.png'], stored()['2.png']], ['cat', '2']);
  });

  test('do not stop the app when they are made to do so', async () => {
    // An icon with a part of length 0, which the older image-size read for ever
    const icon = Buffer.alloc(64);
    icon.write('icns', 0);
    icon.writeUInt32BE(64, 4);
    icon.write('ICON', 8);
    assert.equal((await send({ '1.png': icon })).count, 1);
  });

  test('do not replace a picture of the project, which its questions belong to', async () => {
    await send({ '1.png': 'old', '2.png': 'same' });
    const { count, skipped } = await send({ '1.png': 'new', '2.png': 'same', '3.png': 'more' });
    assert.deepEqual([count, skipped], [2, ['1.png']]);
    assert.deepEqual(stored(), { '1.png': 'old', '2.png': 'same', '3.png': 'more' });
    assert.equal(await db.images.count(), 3);
  });
});

describe('an answer that is cut off', () => {
  test('is not saved as an answer', async () => {
    const { id } = await makeQuestion();
    ai.reply = () => ({ cutOff: 'The dose is 5 mg and you must never' });
    await assert.rejects(
      runForUser(person, () => generateDatasetForQuestion(projectId, id, { model, language: 'en' })),
      /cut off/
    );
    assert.equal(await db.datasets.count(), 0);
    assert.equal((await db.questions.findUnique({ where: { id } })).answered, false);
  });

  test('is refused by every way to get an answer, but chat() still gives it', async () => {
    ai.reply = () => ({ cutOff: 'half' });
    await runForUser(person, async () => {
      const client = new LLMClient(model);
      for (const ask of ['getResponse', 'getResponseWithCOT']) await assert.rejects(client[ask]('x'), /cut off/);
      await assert.rejects(client.getVisionResponse('x', 'AAAA'), /cut off/);
      assert.equal(client.extractAnswerAndCOT(await client.chat('x')).answer, 'half');
    });
  });

  test('is noticed with Ollama too, whose reason the SDK does not pass on', async t => {
    const server = http.createServer((req, res) => {
      const message = { role: 'assistant', content: 'half' };
      const answer = {
        model: 'm',
        created_at: '2026-01-01T00:00:00Z',
        message,
        done: true,
        done_reason: reason,
        ...usage
      };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    });
    let reason = 'length';
    const usage = { total_duration: 1, eval_count: 1, eval_duration: 1 };
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const endpoint = `http://127.0.0.1:${server.address().port}/api`;
    await runForUser(person, async () => {
      const client = new LLMClient({ ...model, providerId: 'ollama', endpoint });
      await assert.rejects(client.getResponse('x'), /cut off/);
      reason = 'stop';
      assert.equal(await client.getResponse('x'), 'half');
    });
  });

  test('does not crash the reading of its JSON', () => {
    for (const read of [extractJsonFromLLMOutput, safeParseJSON]) {
      assert.deepEqual(read('```json\n["q1","q2"'), ['q1', 'q2']);
      assert.deepEqual(read('So:\n```json\n["q1"]\n```'), ['q1']);
    }
  });
});

test('the temperature 0 reaches the AI', async () => {
  await runForUser(person, async () => {
    const client = new LLMClient(model);
    await client.chat('x');
    await (await client.chatStreamAPI('x')).text();
    await new LLMClient({ ...model, temperature: undefined }).chat('x');
  });
  assert.deepEqual(
    ai.requests.map(({ body }) => body.temperature),
    [0, 0, 0.7]
  );
});

test('a text with $ gets into a prompt as it is', async () => {
  const text = "math $$E=mc^2$$, $& and $'s";
  assert.equal(await processPrompt('en', 'x', 'X', { en: '<{{text}}>' }, { text }), `<${text}>`);
  const own = { text: 'write {{question}} here', question: 'real?' };
  const both = await processPrompt('en', 'x', 'X', { en: '{{text}} {{question}} {{other}}' }, own);
  assert.equal(both, 'write {{question}} here real? {{other}}');
  const activeGaPair = { active: true, genre: 'costs $$5', audience: "all $'s" };
  const prompt = await getQuestionPrompt('en', { text, number: 1, activeGaPair }, projectId);
  for (const part of [text, 'costs $$5', "all $'s"]) assert.ok(prompt.includes(part), part);
});

describe('an evaluation', () => {
  test('reads a grade, and never guesses one', () => {
    const scoreOf = text => parseJudgeResponse(text).score;
    assert.equal(scoreOf('```json\n{"score": 0.8, "reason": "ok"}\n```'), 0.8);
    assert.equal(scoreOf('My grade: {"reason": "uses {x}", "score": 0.9}'), 0.9);
    assert.equal(scoreOf('{"score": "0"}'), 0);
    assert.equal(scoreOf(' 0.7 '), 0.7);
    for (const text of ['8/10', '', '1. The answer is right', '{"score": 85}', '{"reason": "none"}', '{"score": ""}'])
      assert.throws(() => scoreOf(text), /无法解析/, text);
  });

  const start = async () => {
    const add = (id, questionType) =>
      db.evalDatasets.create({ data: { id, projectId, question: id, questionType, correctAnswer: '✅' } });
    await add('e1', 'true_false');
    await add('e2', 'short_answer');
    const detail = JSON.stringify({ evalDatasetIds: ['e1', 'e2'], judgeModelConfigId: 'judge' });
    const task = await makeTask({ taskType: 'model-evaluation', detail });
    await processTask(task.id);
    return row(task.id);
  };
  const refused = { status: 400, text: '{"error":{"message":"quota used up"}}' };

  test('does not count a question that the judge could not grade', async () => {
    ai.reply = ({ model: name }) => (name === 'judge' ? refused : '✅');
    const { id, status, detail } = await start();
    assert.deepEqual([status, JSON.parse(detail).finalScore], [1, 100]);
    const { totalQuestions, gradedCount, correctCount, byType } = await getEvalResultsStats(projectId, id);
    assert.deepEqual([totalQuestions, gradedCount, correctCount, Object.keys(byType)], [2, 1, 1, ['true_false']]);
    const { items } = await getEvalResultsByTaskId(projectId, id);
    const { modelAnswer, errorMessage, status: ungraded } = items.find(item => item.evalDatasetId === 'e2');
    assert.deepEqual([modelAnswer, errorMessage, ungraded], ['✅', 'quota used up', 2]);
    assert.equal((await getEvalResultsByTaskId(projectId, id, { isCorrect: false })).total, 0);
  });

  test('takes ✅ and ❌ also with words around them, but not both', async () => {
    const graded = {};
    for (const answer of ['✅', '✅.', '**✅** True', '❌ It is wrong', '✅ or ❌', 'True']) {
      await db.evalDatasets.deleteMany();
      ai.reply = ({ model: name }) => (name === 'judge' ? '{"score": 1}' : answer);
      const { id } = await start();
      const { items } = await getEvalResultsByTaskId(projectId, id);
      const { score, status } = items.find(item => item.evalDatasetId === 'e1');
      graded[answer] = [score, status];
    }
    assert.deepEqual(graded, {
      '✅': [1, 0],
      '✅.': [1, 0],
      '**✅** True': [1, 0],
      '❌ It is wrong': [0, 0],
      '✅ or ❌': [0, 1],
      True: [0, 1]
    });
  });

  test('fails when no question got a grade', async () => {
    ai.reply = () => refused;
    const { status, note } = await start();
    assert.equal(status, 2);
    assert.match(note, /quota used up/);
  });

  test('uses the settings of the models', async () => {
    ai.reply = ({ model: name }) => (name === 'judge' ? '{"score": 1}' : '✅');
    assert.equal((await start()).status, 1);
    const settings = ai.requests.map(({ body }) => [body.temperature, body.max_tokens, body.top_p]);
    assert.deepEqual(settings, Array(3).fill([0, 77, 0.4]));
  });
});

describe('a restart', () => {
  test('goes on with the selected chunks that have no questions of this task yet', async () => {
    await makeQuestion({ id: 'old', chunkId: 'c2', createAt: new Date(Date.now() - 60000) });
    const note = JSON.stringify({ chunkIds: ['c1', 'c2'] });
    const createAt = new Date(Date.now() - 30000);
    const task = await makeTask({ taskType: 'question-generation', note, createAt });
    await makeQuestion({ id: 'done', chunkId: 'c1' });
    ai.reply = ({ messages }) =>
      JSON.stringify(messages).includes('text of c2') ? '["new?"]' : '[{"question":"new?","label":"l"}]';
    await processTask(task.id);
    assert.equal((await row(task.id)).status, 1);
    assert.equal(await db.questions.count({ where: { chunkId: 'c1' } }), 1);
    assert.equal(await db.questions.count({ where: { chunkId: 'c2' } }), 2);
  });

  test('is not what a build does', async t => {
    delete process.env.INITED;
    process.env.NEXT_PHASE = 'phase-production-build';
    t.after(() => {
      process.env.INITED = 'true';
      delete process.env.NEXT_PHASE;
    });
    const task = await makeTask({ taskType: 'data-cleaning', createAt: new Date(performance.timeOrigin - 1) });
    await recoverPendingTasks();
    assert.equal((await row(task.id)).status, 0);
    assert.equal(process.env.INITED, undefined);
  });
});

describe('a task without a result fails', () => {
  test('files whose domain tree the AI did not give', async () => {
    const file = { projectId, fileExt: '.md', path: 'x', size: 1, md5: 'x' };
    await db.uploadFiles.create({ data: { ...file, id: 'f', fileName: 'doc.md' } });
    const note = JSON.stringify({ fileList: [{ fileId: 'f' }], domainTreeAction: 'rebuild' });
    for (const [reply, status] of [
      ['{"sorry":"no"}', 2],
      ['[{"label":"1 Title"}]', 1]
    ]) {
      ai.reply = () => reply;
      const task = await makeTask({ taskType: 'file-processing', note });
      await processTask(task.id);
      const ended = await row(task.id);
      assert.equal(ended.status, status, ended.detail);
      if (status === 2) assert.match(ended.detail, /no usable domain tree/);
    }
  });

  test('a distillation whose every request fails', async t => {
    // Stands in for the app, which the task asks for everything
    const server = http.createServer((req, res) => {
      res.writeHead(req.method === 'POST' ? 500 : 200, { 'content-type': 'application/json' }).end('[]');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    process.env.PORT = server.address().port;
    t.after(() => {
      delete process.env.PORT;
      server.close();
    });
    const settings = { topic: 'x', levels: 1, tagsPerLevel: 2, questionsPerTag: 1, estimatedQuestions: 2 };
    const task = await makeTask({ taskType: 'data-distillation', note: JSON.stringify(settings) });
    await processTask(task.id);
    const { status, detail } = await row(task.id);
    assert.equal(status, 2, detail);
    assert.match(detail, /500/);
  });
});

test('the question to revise a domain tree stays short enough, and keeps what changed', async () => {
  ai.reply = () => '[{"label":"1 New"}]';
  const toc = name => `${name}\n${'- A heading\n'.repeat(20000)}`;
  await batchSaveTags(projectId, [{ label: '1 Old' }]);
  const tree = { projectId, action: 'revise', model, language: 'en', allToc: toc('ALL') };
  const changed = { newToc: toc('ADDED'), deleteToc: [toc('GONE'), toc('ALSO')] };
  await runForUser(person, () => handleDomainTree({ ...tree, ...changed }));
  const [{ body }] = ai.requests;
  const prompt = body.messages.at(-1).content;
  for (const name of ['ALL', 'ADDED', 'GONE', '1 Old']) assert.ok(prompt.includes(name), name);
  assert.ok(prompt.length < 110000, `${prompt.length} letters`);
});

test('a question that is gone is told as such', async () => {
  await assert.rejects(generateDatasetForQuestion(projectId, 'gone', { model, language: 'en' }), /问题不存在/);
});

test('of files with the same name that are saved at once only one gets it, and none is written over', async () => {
  const folder = path.join(project, 'files');
  fs.rmSync(folder, { recursive: true, force: true });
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

