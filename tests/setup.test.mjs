import assert from 'node:assert/strict';
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, test } from 'node:test';

// A throwaway database and project folder, never the real ones
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-setup-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
const script = path.resolve('electron/scripts/reset-password.cjs');
// Project files are looked up under the current folder
const home = process.cwd();
process.chdir(dir);

const { db } = await import('@/lib/db/index');
const { verifyPassword } = await import('../electron/modules/password.cjs');
const { createSession } = await import('@/lib/auth/session');
const { getProjectAccess } = await import('@/lib/auth/access');
const { createFirstAdmin, hasAccounts } = await import('@/lib/auth/setup');
const { POST: check } = await import('@/app/api/internal/auth-check/route');

const password = 'a good password';
const configPath = id => path.join(dir, 'local-db', id, 'task-config.json');
const readConfig = id => JSON.parse(fs.readFileSync(configPath(id), 'utf8'));
const writeConfig = (id, content) => {
  fs.mkdirSync(path.dirname(configPath(id)), { recursive: true });
  fs.writeFileSync(configPath(id), typeof content === 'string' ? content : JSON.stringify(content));
};

after(async () => {
  await db.$disconnect();
  process.chdir(home);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
afterEach(async () => {
  await db.users.deleteMany();
  await db.projects.deleteMany();
});

async function addProject(id, { tasks = [], ...data } = {}) {
  await db.projects.create({ data: { id, name: id, description: '', ...data } });
  for (const task of tasks) await db.task.create({ data: { projectId: id, taskType: 't', status: 1, ...task } });
}

/** What the middleware is told about a path. */
async function statusOf(path, { cookie = '', secret = 'the secret' } = {}) {
  process.env.INTERNAL_AUTH_SECRET = 'the secret';
  const headers = { 'x-internal-secret': secret, cookie };
  const init = { method: 'POST', headers, body: JSON.stringify({ path }) };
  const response = await check(new Request('http://127.0.0.1/api/internal/auth-check', init), {});
  return response.ok ? (await response.json()).status : response.status;
}

test('only one of several first admins is created', async t => {
  t.mock.method(console, 'log', () => {}); // Prisma logs the attempts that lose
  const results = await Promise.allSettled(
    [1, 2, 3, 4].map(n => createFirstAdmin({ username: `admin${n}`, password }))
  );
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  for (const { reason } of results.filter(r => r.status === 'rejected')) assert.equal(reason.status, 409);
  assert.equal(await db.users.count(), 1);
  const user = await db.users.findFirst();
  assert.equal(user.id, 'first-admin');
  assert.equal(user.role, 'admin');
  assert.equal(await verifyPassword(password, user.passwordHash), true);
  await assert.rejects(createFirstAdmin({ username: 'later', password }), { status: 409 });
});

test('any account closes the setup, whatever its id', async () => {
  await db.users.create({ data: { username: 'someone', passwordHash: 'x', disabled: true } });
  await assert.rejects(createFirstAdmin({ username: 'admin', password }), { status: 409 });
  assert.equal(await db.users.count(), 1);
  assert.equal(await hasAccounts(), true);
});

test('the first admin is an admin like any other', async () => {
  await createFirstAdmin({ username: ' First ', password });
  for (const username of ['second', 'third'])
    await db.users.create({ data: { username, passwordHash: 'x', role: 'admin' } });
  const admins = await db.users.findMany({ orderBy: { username: 'asc' } });
  assert.deepEqual(
    admins.map(user => [user.username, user.role]),
    [
      ['first', 'admin'],
      ['second', 'admin'],
      ['third', 'admin']
    ]
  );
  assert.equal(new Set(admins.map(user => user.id)).size, 3);
  for (const { id } of admins)
    assert.equal(await statusOf('/admin', { cookie: `easy_dataset_session=${await createSession(id)}` }), 'ok');

  // Closing the first account ends its access and does not open the setup again
  const cookie = `easy_dataset_session=${await createSession('first-admin')}`;
  await db.users.update({ where: { id: 'first-admin' }, data: { disabled: true } });
  assert.equal(await statusOf('/', { cookie }), 'login');
  await assert.rejects(createFirstAdmin({ username: 'again', password }), { status: 409 });
});

test('a refused name or password creates nothing', async () => {
  for (const input of [
    { username: 'ab', password },
    { username: 'admin', password: '1234567' },
    { username: 'admin', password: 'x'.repeat(129) },
    { username: 'admin' },
    { password }
  ])
    await assert.rejects(createFirstAdmin(input), { status: 400 });
  assert.equal(await hasAccounts(), false);
});

test('existing data goes to the first admin and loses its stored keys', async t => {
  const model = { modelId: 'm', modelName: 'M', endpoint: 'http://ai.test', apiKey: 'KEY' };
  const kept = { modelId: 'm', modelName: 'M' };
  const note = { projectId: 'old', vsionModel: { ...model, type: 'vision' }, fileList: [{ fileId: 'f' }] };
  await addProject('old', {
    defaultModelConfigId: 'model-1',
    tasks: [
      { id: 'running', status: 0, modelInfo: JSON.stringify(model) },
      { id: 'pdf', modelInfo: JSON.stringify(model), note: JSON.stringify(note) },
      { id: 'plain', status: 2, modelInfo: '', note: 'not json' }
    ]
  });
  const config = { providerId: 'p', providerName: 'p', type: 'text', temperature: 1, maxTokens: 1, topP: 1, topK: 1 };
  await db.modelConfig.create({ data: { ...config, ...model, id: 'model-1', projectId: 'old', status: 1 } });
  writeConfig('old', { textSplitMinLength: 7, huggingfaceToken: 'HF', minerUToken: 'MU' });
  await addProject('no-file');
  await addProject('broken');
  writeConfig('broken', '{ "huggingfaceToken": ');
  await addProject('odd');
  writeConfig('odd', { huggingfaceToken: 5, minerUToken: null });
  for (const [id, content] of Object.entries({ number: '5', text: '"HF"', list: '["HF"]', nothing: 'null' })) {
    await addProject(id);
    writeConfig(id, content);
  }
  const log = t.mock.method(console, 'error', () => {});
  await addProject('ไม่ปกติ');

  const { id: userId } = await createFirstAdmin({ username: 'admin', password });

  assert.ok((await db.projects.findMany()).every(project => project.ownerId === userId));
  assert.equal(await getProjectAccess(userId, 'old'), 'owner');
  const row = { userId, defaultModelConfigId: null, huggingfaceToken: '', minerUToken: '' };
  assert.deepEqual(
    (await db.projectMembers.findMany()).sort((x, y) => (x.projectId < y.projectId ? -1 : 1)),
    [
      { ...row, projectId: 'broken' },
      { ...row, projectId: 'list' },
      { ...row, projectId: 'no-file' },
      { ...row, projectId: 'nothing' },
      { ...row, projectId: 'number' },
      { ...row, projectId: 'odd' },
      { ...row, projectId: 'old', defaultModelConfigId: 'model-1', huggingfaceToken: 'HF', minerUToken: 'MU' },
      { ...row, projectId: 'text' },
      { ...row, projectId: 'ไม่ปกติ' }
    ]
  );
  const [saved] = await db.modelConfig.findMany();
  assert.deepEqual([saved.userId, saved.apiKey, saved.endpoint], [userId, 'KEY', 'http://ai.test']);

  const tasks = Object.fromEntries((await db.task.findMany()).map(task => [task.id, task]));
  assert.ok(Object.values(tasks).every(task => task.userId === userId));
  assert.deepEqual([tasks.running.status, tasks.pdf.status, tasks.plain.status], [3, 1, 2]);
  assert.ok(tasks.running.endTime);
  for (const id of ['running', 'pdf']) assert.deepEqual(JSON.parse(tasks[id].modelInfo), kept);
  assert.deepEqual(JSON.parse(tasks.pdf.note), { ...note, vsionModel: { ...kept, type: 'vision' } });
  assert.deepEqual([tasks.plain.modelInfo, tasks.plain.note], ['', 'not json']);

  assert.deepEqual(readConfig('old'), { textSplitMinLength: 7 });
  assert.equal(fs.existsSync(configPath('no-file')), false);
  assert.equal(fs.readFileSync(configPath('broken'), 'utf8'), '{ "huggingfaceToken": ');
  assert.equal(readConfig('number'), 5);
  assert.equal(readConfig('odd').huggingfaceToken, 5, 'a value that was not copied stays');
  assert.equal(log.mock.callCount(), 0);
});

test('a config file that cannot be read stops the setup instead of losing its tokens', async t => {
  await addProject('busy');
  writeConfig('busy', { huggingfaceToken: 'HF' });
  const { readFile } = fs.promises;
  let failures = 1;
  t.mock.method(fs.promises, 'readFile', (...args) =>
    String(args[0]) === configPath('busy') && failures-- > 0
      ? Promise.reject(Object.assign(new Error('resource busy'), { code: 'EBUSY' }))
      : readFile(...args)
  );
  await assert.rejects(createFirstAdmin({ username: 'admin', password }), /busy/);
  assert.equal(await hasAccounts(), false);
  assert.deepEqual(readConfig('busy'), { huggingfaceToken: 'HF' });

  await createFirstAdmin({ username: 'admin', password });
  assert.equal((await db.projectMembers.findFirst()).huggingfaceToken, 'HF');
  assert.deepEqual(readConfig('busy'), {});
});

test('a token that changed after it was copied stays in the file', async t => {
  await addProject('changing');
  writeConfig('changing', { huggingfaceToken: 'OLD', minerUToken: 'MU' });
  const { readFile } = fs.promises;
  let first = true;
  t.mock.method(fs.promises, 'readFile', async (...args) => {
    const content = await readFile(...args);
    if (first && String(args[0]) === configPath('changing')) {
      first = false;
      writeConfig('changing', { huggingfaceToken: 'NEW', minerUToken: 'MU' });
    }
    return content;
  });
  await createFirstAdmin({ username: 'admin', password });
  assert.deepEqual(readConfig('changing'), { huggingfaceToken: 'NEW' });
});

test('a config file that cannot be cleaned does not undo the setup', async t => {
  await addProject('locked');
  writeConfig('locked', { huggingfaceToken: 'HF' });
  const log = t.mock.method(console, 'error', () => {});
  t.mock.method(fs.promises, 'writeFile', () => Promise.reject(new Error('disk full')));
  await createFirstAdmin({ username: 'admin', password });
  assert.equal((await db.projectMembers.findFirst()).huggingfaceToken, 'HF');
  assert.doesNotMatch(log.mock.calls.map(call => call.arguments.join(' ')).join(), /HF/);
});

test('a failure in the middle leaves no account and no changes', async t => {
  await addProject('kept', { tasks: [{ id: 'task', status: 0, modelInfo: '{"apiKey":"KEY"}' }] });
  writeConfig('kept', { huggingfaceToken: 'HF' });
  await db.$executeRawUnsafe(
    `CREATE TRIGGER no_member BEFORE INSERT ON ProjectMembers BEGIN SELECT RAISE(ABORT, 'no'); END`
  );
  t.mock.method(console, 'log', () => {}); // Prisma logs the failure this test causes
  try {
    await assert.rejects(createFirstAdmin({ username: 'admin', password }), error => error.status === undefined);
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER no_member');
  }
  assert.equal(await hasAccounts(), false);
  assert.equal((await db.projects.findFirst()).ownerId, null);
  assert.equal((await db.task.findFirst()).modelInfo, '{"apiKey":"KEY"}');
  assert.deepEqual(readConfig('kept'), { huggingfaceToken: 'HF' });
});

test('the check route answers only callers who know the secret', async () => {
  assert.equal(await statusOf('/'), 'setup');
  for (const secret of ['', 'wrong', 'the secret ä']) assert.equal(await statusOf('/', { secret }), 404);

  const withoutSecret = new Request('http://127.0.0.1/', { method: 'POST', body: '{"path":"/"}' });
  assert.equal((await check(withoutSecret, {})).status, 404);
  delete process.env.INTERNAL_AUTH_SECRET;
  for (const secret of ['', 'undefined']) {
    const headers = { 'x-internal-secret': secret };
    const request = new Request('http://127.0.0.1/', { method: 'POST', headers, body: '{"path":"/"}' });
    assert.equal((await check(request, {})).status, 503, 'an unset secret never matches');
  }
});

test('the check route judges paths as the router reads them', async () => {
  await createFirstAdmin({ username: 'admin', password });
  for (const id of ['owner', 'member', 'outsider'])
    await db.users.create({ data: { id, username: id, passwordHash: 'x' } });
  await addProject('Pa_1-x', { ownerId: 'owner' });
  await db.projectMembers.create({ data: { projectId: 'Pa_1-x', userId: 'member' } });
  const cookies = {};
  for (const id of ['first-admin', 'owner', 'member', 'outsider'])
    cookies[id] = `easy_dataset_session=${await createSession(id)}`;
  const as = (user, path) => statusOf(path, { cookie: cookies[user] });

  assert.equal(await statusOf('/projects/Pa_1-x'), 'login');
  for (const path of [
    '/projects/Pa_1-x',
    '/projects/Pa_1-x/tasks',
    '/api/projects/Pa_1-x',
    '/api/projects/Pa_1-x/chunks/c',
    '/api/projects/%50a_1-x',
    '/%61pi/%70rojects/Pa_1%2Dx/tasks',
    '/api/projects/Pa_1-x/'
  ]) {
    assert.equal(await as('owner', path), 'ok', path);
    assert.equal(await as('member', path), 'ok', path);
    assert.equal(await as('outsider', path), 'forbidden', path);
    assert.equal(await as('first-admin', path), 'forbidden', path);
  }
  for (const path of ['/', '/monitoring', '/api/projects', '/api/projects/migrate', '/api/projects/%6Digrate'])
    assert.equal(await as('outsider', path), 'ok', path);
  // Below a static name, the router takes the name as a project id
  for (const name of ['migrate', 'unmigrated', 'open-directory', 'delete-directory'])
    assert.equal(await as('member', `/api/projects/${name}/preview/f`), 'forbidden');
  assert.equal(await as('member', '/projects/migrate'), 'forbidden');
  for (const path of [
    '/api/projects/Pa_1-x%2Ftasks',
    '/api%2Fprojects/other',
    '/api/projects%2Fother',
    '/api/projects/a%5Cb',
    '/api/projects/%zz',
    '/x%',
    'api/projects'
  ])
    assert.equal(await as('member', path), 'forbidden', path);

  for (const path of ['/admin', '/admin/users', '/%61dmin']) {
    assert.equal(await as('member', path), 'forbidden', path);
    assert.equal(await as('first-admin', path), 'ok', path);
  }
});

test('an unreadable database is an error, not a first start', async t => {
  t.mock.method(console, 'log', () => {}); // Prisma logs the failures this test causes
  await db.$executeRawUnsafe('ALTER TABLE Users RENAME TO Gone');
  try {
    await assert.rejects(statusOf('/'), /does not exist/);
    await assert.rejects(createFirstAdmin({ username: 'admin', password }), /does not exist/);
  } finally {
    await db.$executeRawUnsafe('ALTER TABLE Gone RENAME TO Users');
  }
});

test('reset-password sets a new password and ends the sessions of that account', async () => {
  for (const id of ['target', 'other'])
    await db.users.create({ data: { id, username: id, passwordHash: 'x', disabled: id === 'target' } });
  for (const id of ['target', 'target', 'other']) await createSession(id);
  const run = (args, input) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', input });
  const hash = async () => (await db.users.findUnique({ where: { id: 'target' } })).passwordHash;

  let result = run([' Target ']);
  assert.equal(result.status, 0, result.stderr);
  const [, generated] = result.stdout.match(/password: (\S{16,})\s/);
  assert.equal(await verifyPassword(generated, await hash()), true);
  assert.equal(await db.sessions.count({ where: { userId: 'target' } }), 0);
  assert.equal(await db.sessions.count({ where: { userId: 'other' } }), 1);

  result = run(['target', '--stdin'], ' chosen password \r\n');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /chosen/);
  assert.equal(await verifyPassword(' chosen password ', await hash()), true);

  const before = await hash();
  for (const [args, input] of [
    [['target', '--stdin'], 'short\n'],
    [['target', '--stdin'], ''],
    [['target', 'chosen-on-the-command-line']],
    [['nobody']],
    [[]]
  ]) {
    result = run(args, input);
    assert.equal(result.status, 1, args.join(' '));
    assert.notEqual(result.stderr, '');
  }
  assert.equal(await hash(), before);
});

test('the Electron menu resets an admin who can log in, and says when it cannot', async t => {
  const require = createRequire(import.meta.url);
  const shown = [];
  let choose;
  let copied;
  const answer = options => {
    shown.push(options);
    return choose(options);
  };
  const electron = {
    dialog: {
      showMessageBox: async (window, options) => ({ response: answer(options) }),
      showErrorBox: (title, text) => shown.push({ title, message: text })
    },
    clipboard: { writeText: text => (copied = text) }
  };
  for (const [name, exports] of [
    ['electron', electron],
    ['../electron/modules/server.js', { startedServer: () => started }]
  ]) {
    const file = require.resolve(name);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
  }
  let started = false;
  global.appLog = () => {};
  t.after(() => delete global.appLog);
  const { resetAdminPassword } = require('../electron/modules/menu.js');

  // The window shows another server, whose database this is not
  await db.users.create({ data: { id: 'boss', username: 'boss', passwordHash: 'x', role: 'admin' } });
  choose = () => 0;
  await resetAdminPassword(null);
  assert.match(shown.pop().detail, /npm run reset-password/);

  started = true;
  for (const [id, data] of Object.entries({
    chief: { role: 'admin' },
    closed: { role: 'admin', disabled: true },
    person: {}
  }))
    await db.users.create({ data: { id, username: id, passwordHash: 'x', ...data } });
  for (const id of ['boss', 'chief']) await createSession(id);
  const hashes = async () => (await db.users.findMany({ orderBy: { id: 'asc' } })).map(user => user.passwordHash);

  // Cancel
  await resetAdminPassword(null);
  assert.deepEqual(shown.pop().buttons, ['Cancel', 'boss', 'chief']);
  assert.deepEqual(await hashes(), ['x', 'x', 'x', 'x']);

  choose = ({ buttons }) => Math.max(buttons.indexOf('chief'), buttons.indexOf('Copy Password'));
  await resetAdminPassword(null);
  assert.match(shown.at(-1).message, /"chief"/);
  assert.ok(shown.at(-1).detail.includes(copied));
  assert.equal(await verifyPassword(copied, (await hashes())[1]), true);
  assert.deepEqual([(await hashes()).filter(hash => hash === 'x').length, shown.length], [3, 2]);
  assert.deepEqual(
    (await db.sessions.findMany()).map(session => session.userId),
    ['boss']
  );

  await db.users.deleteMany();
  shown.length = 0;
  await resetAdminPassword(null);
  assert.match(shown[0].message, /no admin/);
});
