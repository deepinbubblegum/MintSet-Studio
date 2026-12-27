// The upload to Hugging Face, with a pretended one. No request leaves this computer.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-hub-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.env.INTERNAL_AUTH_SECRET = 'the secret';
// The route makes its folder in here
const temp = path.join(dir, 'temp');
fs.mkdirSync(temp);
for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = temp;

const { db } = await import('@/lib/db/index');
const { createSession } = await import('@/lib/auth/session');
const { POST } = await import('@/app/api/projects/[projectId]/huggingface/upload/route');

const realFetch = globalThis.fetch;
let cookie;
let requests;
let fails;
let isPublic;
let hasCard;

before(async () => {
  await db.users.create({ data: { id: 'a', username: 'a', passwordHash: 'x' } });
  cookie = `easy_dataset_session=${await createSession('a')}`;
  await db.projects.create({ data: { id: 'pa', name: 'pa', description: 'd', ownerId: 'a' } });
  await db.projectMembers.create({ data: { projectId: 'pa', userId: 'a', huggingfaceToken: 'hf_stored' } });
  const row = { projectId: 'pa', questionId: 'q', chunkName: 'c', chunkContent: '', model: 'm', cot: '' };
  await db.datasets.create({ data: { ...row, question: 'the question', answer: 'the answer', questionLabel: 'l' } });

  globalThis.fetch = async (url, { body, headers } = {}) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, 'https://huggingface.co');
    const token = new Headers(headers).get('authorization');
    requests.push({ pathname, body, token, folders: fs.readdirSync(temp).length });
    if (fails) return Response.json({ error: `refused ${token}` }, { status: 403 });
    if (pathname.includes('/preupload/')) {
      const files = JSON.parse(body).files.map(({ path }) => ({ path, uploadMode: 'regular' }));
      return Response.json({ files });
    }
    if (pathname === '/datasets/someone/data/raw/main/README.md')
      return new Response('', { status: hasCard ? 200 : 404 });
    if (pathname.startsWith('/api/datasets/someone/data/revision/'))
      return Response.json({ id: 'someone/data', private: !isPublic });
    return Response.json({ commitOid: 'x', commitUrl: 'x' });
  };
});
after(async () => {
  globalThis.fetch = realFetch;
  await db.$disconnect();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
beforeEach(async () => {
  await db.projectMembers.updateMany({ data: { huggingfaceToken: 'hf_stored' } });
  requests = [];
  fails = false;
  isPublic = false;
  hasCard = false;
});

async function upload(fields) {
  const json = {
    token: 'hf_typed',
    datasetName: 'someone/data',
    formatType: 'alpaca',
    confirmedOnly: false,
    ...fields
  };
  const request = new Request('http://localhost/x', {
    method: 'POST',
    headers: { cookie },
    body: JSON.stringify(json)
  });
  const response = await POST(request, { params: { projectId: 'pa' } });
  return { status: response.status, json: await response.json() };
}

test('uploads the datasets in the three formats and removes its folder', async () => {
  for (const fileFormat of ['json', 'jsonl', 'csv']) {
    requests = [];
    const { status, json } = await upload({ fileFormat });
    assert.equal(status, 200, JSON.stringify(json));
    const files = requests
      .filter(({ pathname }) => pathname.includes('/commit/'))
      .map(({ body }) => JSON.parse(body.split('\n')[1]).value);
    assert.deepEqual(
      files.map(({ path }) => path),
      [`dataset.${fileFormat}`, 'README.md']
    );
    assert.match(Buffer.from(files[0].content, 'base64').toString(), /the question/);
    assert.equal(requests.at(-1).folders, 1);
    assert.deepEqual(fs.readdirSync(temp), []);
  }
});

test('leaves out what the autopilot rejected, and can upload only what is ready', async () => {
  const [{ id, ...row }] = await db.datasets.findMany();
  const add = (question, data) => db.datasets.create({ data: { ...row, question, ...data } });
  await add('passed one', { aiReview: 'passed' });
  await add('rejected one', { aiReview: 'rejected' });
  await db.datasets.update({ where: { id }, data: { confirmed: false } });
  const uploaded = async status => {
    requests = [];
    assert.equal((await upload({ fileFormat: 'json', status })).status, 200);
    const { body } = requests.find(({ pathname }) => pathname.includes('/commit/'));
    const content = Buffer.from(JSON.parse(body.split('\n')[1]).value.content, 'base64').toString();
    return ['the question', 'passed one', 'rejected one'].filter(text => content.includes(text));
  };
  assert.deepEqual(await uploaded('all'), ['the question', 'passed one']);
  assert.deepEqual(await uploaded('ready'), ['passed one']);
  await db.datasets.deleteMany({ where: { id: { not: id } } });
});

test('DPO uploads the pairs only, and nothing when there are none', async () => {
  const dpo = { fileFormat: 'jsonl', formatType: 'dpo', status: 'all' };
  const { status, json } = await upload(dpo);
  assert.deepEqual([status, requests], [400, []]);
  assert.match(json.error, /autopilot/);
  const [{ id, ...row }] = await db.datasets.findMany();
  const aiReviewData = '{"original":{"answer":"the earlier one","cot":""}}';
  await db.datasets.create({ data: { ...row, question: 'a pair', aiReview: 'passed', aiReviewData } });
  assert.equal((await upload(dpo)).status, 200);
  const { body } = requests.find(({ pathname }) => pathname.includes('/commit/'));
  const content = Buffer.from(JSON.parse(body.split('\n')[1]).value.content, 'base64').toString();
  const { prompt, rejected } = JSON.parse(content);
  assert.deepEqual([prompt[0].content, rejected[0].content], ['a pair', 'the earlier one']);
  await db.datasets.deleteMany({ where: { id: { not: id } } });
});

test('a README that is already on Hugging Face stays as it is', async () => {
  hasCard = true;
  assert.equal((await upload({ fileFormat: 'json' })).status, 200);
  const commits = requests.filter(({ pathname }) => pathname.includes('/commit/'));
  assert.deepEqual(
    commits.map(({ body }) => JSON.parse(body.split('\n')[1]).value.path),
    ['dataset.json']
  );
});

test('another format is refused before anything is written or sent', async () => {
  for (const fileFormat of [undefined, '', 'xml', 'JSON', '/../../x', 'json/../../../x', ['json']])
    assert.equal((await upload({ fileFormat })).status, 400, String(fileFormat));
  assert.deepEqual([requests, fs.readdirSync(temp)], [[], []]);
});

test('the folder is removed when the upload fails, and the token is not shown', async t => {
  fails = true;
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
  const { status, json } = await upload({ fileFormat: 'json' });
  assert.equal(status, 500);
  for (const text of [json.error, logged.join()]) {
    assert.match(text, /refused Bearer \*\*\*/);
    assert.doesNotMatch(text, /hf_stored/);
  }
  assert.equal(requests[0].folders, 1);
  assert.deepEqual(fs.readdirSync(temp), []);
});

test('only the stored token of the person who asks is used', async () => {
  await upload({ fileFormat: 'json' });
  assert.deepEqual([...new Set(requests.map(({ token }) => token))], ['Bearer hf_stored']);

  requests = [];
  await db.projectMembers.updateMany({ data: { huggingfaceToken: '' } });
  assert.equal((await upload({ fileFormat: 'json' })).status, 400);
  assert.deepEqual([requests, fs.readdirSync(temp)], [[], []]);
});

test('nothing is sent to a public dataset when a private one was asked for', async () => {
  isPublic = true;
  const { status, json } = await upload({ fileFormat: 'json', isPrivate: true });
  assert.equal(status, 500);
  assert.match(json.error, /already exists and is public/);
  assert.equal(requests.length, 1);
  const open = await upload({ fileFormat: 'json', isPrivate: false });
  assert.equal(open.status, 200, open.json.error);
  isPublic = false;
  assert.equal((await upload({ fileFormat: 'json', isPrivate: true })).status, 200);
});

test('a CSV file has a column for every field, also when the first row lacks it', async () => {
  const row = { projectId: 'pa', questionId: 'q', chunkName: 'c', chunkContent: '', model: 'm', questionLabel: '' };
  const old = { ...row, id: 'old', question: 'old one', answer: 'a', cot: 'because', createAt: new Date(0) };
  await db.datasets.create({ data: old });
  const customFields = { questionField: 'q', answerField: 'a', cotField: 'why' };
  await upload({ fileFormat: 'csv', formatType: 'custom', includeCOT: true, customFields });
  const { body } = requests.find(({ pathname }) => pathname.includes('/commit/'));
  const csv = Buffer.from(JSON.parse(body.split('\n')[1]).value.content, 'base64').toString();
  assert.equal(csv, 'q,a,why\n"the question","the answer",\n"old one","a","because"');
});
