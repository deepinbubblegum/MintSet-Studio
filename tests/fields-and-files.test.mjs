import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// A throwaway database and folder: project files are looked up under the current one
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-files-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
const home = process.cwd();
process.chdir(dir);
after(async () => {
  await db.$disconnect();
  process.chdir(home);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const { pickFields } = await import('@/lib/util/pick-fields');
const { projectFile } = await import('@/lib/util/project-file');
const { redactText } = await import('@/lib/util/redact');
const { db } = await import('@/lib/db/index');
const { deleteProject } = await import('@/lib/db/projects');

test('pickFields keeps the listed fields that the body itself has', () => {
  const body = JSON.parse('{"name":"n","note":null,"ownerId":"x","__proto__":{"description":"inherited"}}');
  assert.deepEqual(pickFields(body, ['name', 'note', 'description', 'missing']), { name: 'n', note: null });
  assert.deepEqual(pickFields(Object.create({ name: 'inherited' }), ['name']), {});
  assert.deepEqual(pickFields({}, ['toString', 'constructor']), {});
  for (const other of [null, undefined, 'text', 1, []]) assert.deepEqual(pickFields(other, ['name']), {});
});

test('redactText finds a key in an error inside an error', () => {
  const key = `sk-"$&\\+/='1`;
  let text = `Bad key ${key}`;
  for (let i = 0; i < 3; i++) {
    assert.doesNotMatch(redactText(text, key), /sk-/, text);
    text = JSON.stringify({ error: text });
  }
  assert.equal(redactText(encodeURIComponent(key), key), '***');
});

test('projectFile accepts plain names only', async () => {
  const folder = path.join(process.cwd(), 'local-db', 'p-1', 'files');
  for (const name of [
    'a.md',
    'เอกสาร บริษัท.md',
    'v1.2.3 final.tar.md',
    '..hidden.md',
    'a..b.md',
    '报告 (1).pdf',
    'x%2Fy.md',
    '-toc.json'
  ])
    assert.equal(await projectFile('p-1', 'files', name), path.join(folder, name));

  for (const name of [
    '../x.md',
    '..\\x.md',
    'C:\\x.md',
    'C:x.md',
    '/etc/x',
    'a/b.md',
    'a\\b.md',
    'x.md/',
    '',
    '.',
    '..',
    'x\0.md',
    undefined,
    null,
    1,
    ['a.md'],
    { name: 'a.md' }
  ])
    await assert.rejects(projectFile('p-1', 'files', name), { status: 400 }, JSON.stringify(name));
  for (const id of ['..', '', 'a/b', undefined]) await assert.rejects(projectFile(id, 'files', 'a.md'), /Invalid/);
});

test('the task settings are replaced as a whole, so that no task reads half a file', async () => {
  process.env.INTERNAL_AUTH_SECRET = 'the secret';
  const { createSession } = await import('@/lib/auth/session');
  const { PUT } = await import('@/app/api/projects/[projectId]/tasks/route');
  await db.users.create({ data: { id: 'u', username: 'user', passwordHash: 'x' } });
  await db.projects.create({
    data: { id: 'settings', name: 'n', description: '', ownerId: 'u', ProjectMembers: { create: { userId: 'u' } } }
  });
  const folder = path.join(process.cwd(), 'local-db', 'settings');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'task-config.json');
  fs.writeFileSync(file, 'old');
  // A second name for the same file: it changes too when the file is written over
  fs.linkSync(file, path.join(folder, 'opened'));

  const headers = { cookie: `easy_dataset_session=${await createSession('u')}` };
  const request = new Request('http://localhost/x', { method: 'PUT', headers, body: '{"concurrencyLimit":2}' });
  assert.equal((await PUT(request, { params: { projectId: 'settings' } })).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { concurrencyLimit: 2 });
  assert.equal(fs.readFileSync(path.join(folder, 'opened'), 'utf8'), 'old');
  assert.equal(await deleteProject('settings'), true);
});

test('deleting a project removes its own folder and nothing else', async () => {
  const root = path.join(process.cwd(), 'local-db');
  const folders = ['outside', 'local-db/Victim_1/files', 'local-db/own/files'].map(name => path.resolve(name));
  for (const folder of folders) fs.mkdirSync(folder, { recursive: true });
  const [outside, victim, own] = folders;
  const add = id => db.projects.create({ data: { id, name: 'n', description: 'd' } });

  // Such ids could be saved before the fields of a project were limited
  for (const id of ['../outside', 'x/../Victim_1', 'x/..', '.', './', '..', '..\\outside', '', outside]) {
    await add(id);
    await assert.rejects(deleteProject(id), /Invalid project ID/, id);
    assert.ok(await db.projects.findUnique({ where: { id } }), id);
    for (const folder of folders) assert.ok(fs.existsSync(folder), `${id} removed ${folder}`);
  }

  // Where names that differ in case are the same folder, it belongs to the other project
  for (const id of ['Victim_1', 'victim_1', 'own']) await add(id);
  assert.equal(await deleteProject('victim_1'), true);
  assert.equal(await db.projects.count({ where: { id: 'victim_1' } }), 0);
  assert.ok(fs.existsSync(victim));

  assert.equal(await deleteProject('own'), true);
  assert.deepEqual([fs.existsSync(own), fs.readdirSync(root)], [false, ['Victim_1']]);
  assert.equal(await deleteProject('missing'), false);
});
