import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';

// A throwaway database, never the real one in prisma/ or local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-guard-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.env.INTERNAL_AUTH_SECRET = 'the secret';

const { db } = await import('@/lib/db/index');
const { createSession } = await import('@/lib/auth/session');
const { withAuth, HttpError } = await import('@/lib/auth/guard');
const { getProjectAccess, assertInProject } = await import('@/lib/auth/access');

const tokens = {};
let calls = [];

before(async () => {
  for (const id of ['a', 'b', 'c', 'admin', 'off']) {
    await db.users.create({
      data: { id, username: `user-${id}`, passwordHash: 'x', role: id === 'admin' ? 'admin' : 'user' }
    });
    tokens[id] = await createSession(id);
  }
  for (const [id, ownerId] of [
    ['pa', 'a'],
    ['pc', 'c'],
    ['ownerless', null]
  ]) {
    await db.projects.create({ data: { id, name: id, description: '', ownerId } });
    const row = { projectId: id, fileId: 'f', fileName: 'f', content: '', summary: '', size: 1 };
    for (const n of [1, 2]) await db.chunks.create({ data: { ...row, id: `${id}-${n}`, name: `${id}-${n}` } });
  }
  for (const [projectId, userId] of [
    ['pa', 'a'],
    ['pa', 'b'],
    ['pa', 'off'],
    ['pc', 'c']
  ])
    await db.projectMembers.create({ data: { projectId, userId } });
  await db.users.update({ where: { id: 'off' }, data: { disabled: true } });
  const model = { providerId: 'p', providerName: 'p', endpoint: '', apiKey: 'KEY', modelId: 'm', modelName: 'm' };
  for (const userId of ['a', 'b', null])
    await db.modelConfig.create({
      data: {
        ...model,
        id: `model-${userId}`,
        projectId: 'pa',
        userId,
        type: 'text',
        temperature: 1,
        maxTokens: 1,
        topP: 1,
        topK: 1,
        status: 1
      }
    });
});
after(async () => {
  await db.$disconnect();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
afterEach(() => (calls = []));

/** Calls a wrapped handler the way Next does, without middleware. */
async function call(options, { as, params = { projectId: 'pa' }, query = '', headers = {}, body } = {}) {
  const route = withAuth(options, async (request, context) => {
    calls.push(context);
    return Response.json({ body: request.method === 'POST' ? await request.text() : null });
  });
  const init = { headers: { ...headers } };
  if (as) init.headers.cookie = `easy_dataset_session=${tokens[as]}`;
  if (body !== undefined) {
    init.method = 'POST';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const response = await route(new Request(`http://localhost/x${query}`, init), { params });
  return { status: response.status, json: await response.json() };
}

/** Asserts that a call is refused before the handler runs. */
async function refused(status, options, request) {
  const result = await call(options, request);
  assert.equal(result.status, status, JSON.stringify(request));
  const { missingIds, ...rest } = result.json;
  assert.deepEqual(Object.keys(rest), ['error']);
  if (status !== 404 || !options.ids) assert.equal(missingIds, undefined);
  assert.deepEqual(calls, [], 'the handler must not run');
  return missingIds;
}

test('no session, a made-up one or a disabled account gets 401 everywhere but public', async () => {
  const forged = { 'x-user-id': 'admin', 'x-role': 'admin', 'x-internal-secret': 'x' };
  tokens.unknown = 'nonsense';
  for (const scope of ['user', 'project', 'owner', 'admin'])
    for (const as of [undefined, 'unknown', 'off']) await refused(401, { scope }, { as, headers: forged });
  assert.equal((await call({ scope: 'public' })).status, 200);
});

test('project scopes', async () => {
  for (const scope of ['project', 'owner']) {
    await refused(404, { scope }, { as: 'c' });
    // Administrators have no way into other people's projects
    await refused(404, { scope }, { as: 'admin', headers: { 'x-role': 'owner' } });
    await refused(404, { scope }, { as: 'a', params: { projectId: 'missing' } });
    await refused(404, { scope }, { as: 'a', params: { projectId: 'ownerless' } });
    await refused(404, { scope }, { as: 'a', params: {} });
    await refused(404, { scope }, { as: 'a', params: { projectId: { not: 'x' } } });
  }
  await refused(404, { scope: 'owner' }, { as: 'b' });

  assert.equal((await call({ scope: 'project' }, { as: 'b' })).status, 200);
  assert.equal((await call({ scope: 'owner' }, { as: 'a' })).status, 200);
  const params = { projectId: 'pa' };
  assert.deepEqual(calls, [
    { params, user: { id: 'b', username: 'user-b', role: 'user' }, projectId: 'pa', isOwner: false },
    { params, user: { id: 'a', username: 'user-a', role: 'user' }, projectId: 'pa', isOwner: true }
  ]);
});

test('admin scope ignores forged headers', async () => {
  await refused(404, { scope: 'admin' }, { as: 'a', headers: { 'x-role': 'admin', 'x-user-id': 'admin' } });
  assert.equal((await call({ scope: 'admin' }, { as: 'admin' })).status, 200);
  assert.equal(calls[0].user.id, 'admin');
});

test('ids in params, query and body must all belong to the project', async () => {
  const scope = 'project';
  const inParams = { scope, ids: { params: { chunkId: 'chunks' } } };
  const inQuery = { scope, ids: { query: { id: 'chunks' } } };
  const inObject = { scope, ids: { body: { id: 'chunks', 'updates[].id': 'chunks', 'note.chunkIds': 'chunks' } } };
  const inArray = { scope, ids: { body: { '[].top': 'chunks' } } };
  const params = chunkId => ({ projectId: 'pa', chunkId });

  for (const id of ['pc-1', 'missing', { not: 'x' }]) await refused(404, inParams, { as: 'a', params: params(id) });
  for (const query of ['?id=pc-1', '?id=pa-1&id=pc-1', '?id=pc-1&id=pa-1'])
    await refused(404, inQuery, { as: 'a', query });
  for (const body of [
    { id: 'pc-1' },
    { id: ['pa-1', 'pc-1'] },
    { updates: [{ id: 'pa-1' }, { id: 'pc-1' }] },
    { note: { chunkIds: ['pa-1', 'pa-2', 'pc-2'] } }
  ])
    await refused(404, inObject, { as: 'a', body });
  await refused(404, inArray, { as: 'a', body: [{ top: 'pa-1' }, { top: 'pc-1' }] });
  // A shape that was not declared could carry ids past the check
  for (const body of [
    '{"id": ',
    '"text"',
    [{ id: 'pc-1' }],
    { id: { not: 'x' } },
    { id: 1 },
    { id: 0 },
    { id: false },
    { id: [['pa-1']] },
    { id: ['pa-1', null] },
    { id: ['pa-1', { id: 'pc-1' }] },
    { updates: [[{ id: 'pc-1' }]] },
    { updates: { 0: { id: 'pc-1' } } },
    { updates: { id: 'pc-1' } },
    { updates: ['pc-1'] },
    { updates: [{ id: 'pa-1' }, null] },
    { updates: 'pc-1' },
    { note: [{ chunkIds: ['pc-1'] }] },
    { note: '{"chunkIds":["pc-1"]}' },
    { note: { chunkIds: { 0: 'pc-1' } } }
  ])
    await refused(400, inObject, { as: 'a', body });
  for (const body of [{ 0: { top: 'pc-1' } }, [[{ top: 'pc-1' }]], ['pc-1']])
    await refused(400, inArray, { as: 'a', body });

  assert.equal((await call(inParams, { as: 'b', params: params('pa-1') })).status, 200);
  assert.equal((await call(inQuery, { as: 'b', query: '?id=pa-1&id=pa-2' })).status, 200);
  for (const body of [
    { id: ['pa-1', 'pa-1', 'pa-2'], updates: [{ id: 'pa-1' }, {}], note: { chunkIds: ['pa-2'] } },
    { id: null, updates: null, note: null },
    { id: '', updates: [], note: {} },
    { id: [], updates: '', note: { chunkIds: null } },
    {},
    'null',
    ''
  ]) {
    const { status, json } = await call(inObject, { as: 'b', body });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(json.body, typeof body === 'string' ? body : JSON.stringify(body), 'the handler reads it again');
  }
});

test('a refusal names the ids that are not in the project, and only those', async () => {
  const options = { scope: 'project', ids: { body: { ids: 'chunks' } } };
  const missing = ids => refused(404, options, { as: 'b', body: { ids } });
  assert.deepEqual(await missing(['pa-1', 'pc-1', 'gone', 'pa-2', 'gone']), ['pc-1', 'gone']);
  assert.deepEqual(await missing('gone'), ['gone']);
  // Whoever has no access to the project learns nothing about the ids
  assert.equal(await refused(404, options, { as: 'c', body: { ids: ['pa-1', 'gone'] } }), undefined);
});

test('the body is left alone unless ids are declared in it', async t => {
  const clone = t.mock.method(Request.prototype, 'clone');
  const body = 'not json';
  assert.equal((await call({ scope: 'project' }, { as: 'a', body })).json.body, body);
  assert.equal((await call({ scope: 'project', ids: { query: { id: 'chunks' } } }, { as: 'a', body })).status, 200);
  assert.equal(clone.mock.callCount(), 0);
});

test('a model configuration must also belong to the caller', async () => {
  const options = { scope: 'project', ids: { body: { modelConfigId: 'modelConfig' } } };
  assert.equal((await call(options, { as: 'b', body: { modelConfigId: 'model-b' } })).status, 200);
  calls = [];
  for (const modelConfigId of ['model-a', 'model-null', ['model-b', 'model-a']])
    await refused(404, options, { as: 'b', body: { modelConfigId } });
  await assert.rejects(assertInProject('pa', 'modelConfig', 'model-a'), { status: 404 });
  await assert.rejects(assertInProject(undefined, 'chunks', 'pa-1'), { status: 404 });
});

test('a long list of ids is checked to the end', async () => {
  const ids = Array.from({ length: 40_000 }, (_, i) => `many-${i}`);
  const row = { projectId: 'pa', fileId: 'f', fileName: 'f', name: 'n', content: '', summary: '', size: 1 };
  await db.chunks.createMany({ data: ids.map(id => ({ ...row, id })) });
  await assertInProject('pa', 'chunks', ids);
  await assert.rejects(assertInProject('pa', 'chunks', ['gone', ...ids, 'pc-1']), {
    status: 404,
    missingIds: ['gone', 'pc-1']
  });
});

test('getProjectAccess', async () => {
  const cases = [
    ['a', 'pa', 'owner'],
    ['b', 'pa', 'member'],
    ['c', 'pa', null],
    ['off', 'pa', null],
    ['a', 'ownerless', null],
    ['nobody', 'pa', null],
    [undefined, 'pa', null],
    [null, 'ownerless', null],
    ['a', undefined, null]
  ];
  for (const [user, project, expected] of cases)
    assert.equal(await getProjectAccess(user, project), expected, `${user} ${project}`);

  // An owner whose account is closed keeps the project but cannot use it
  await db.users.update({ where: { id: 'a' }, data: { disabled: true } });
  assert.equal(await getProjectAccess('a', 'pa'), null);
  assert.equal(await getProjectAccess('b', 'pa'), 'member');
  await db.users.update({ where: { id: 'a' }, data: { disabled: false } });
});

test('HttpError becomes a JSON answer, other errors stay errors', async () => {
  const failing = error => withAuth({ scope: 'public' }, () => Promise.reject(error));
  const response = await failing(new HttpError(409, 'Taken'))(new Request('http://localhost/'));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'Taken' });
  await assert.rejects(failing(new Error('boom'))(new Request('http://localhost/')), /boom/);
});

test('a wrong declaration fails when the route is loaded', () => {
  const handler = () => {};
  assert.throws(() => withAuth({ scope: 'projects' }, handler), /Unknown scope/);
  assert.throws(() => withAuth({}, handler), /Unknown scope/);
  assert.throws(() => withAuth({ scope: 'user', ids: { query: { id: 'chunks' } } }, handler), /no project/);
});

test('without the internal secret, every wrapped handler refuses', async () => {
  delete process.env.INTERNAL_AUTH_SECRET;
  try {
    for (const scope of ['public', 'user', 'project', 'owner', 'admin']) await refused(503, { scope }, { as: 'a' });
  } finally {
    process.env.INTERNAL_AUTH_SECRET = 'the secret';
  }
});

test('without the internal secret, middleware refuses everything', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const { default: middleware } = await import('@/middleware');
  const { NextRequest } = await import('next/server');
  delete process.env.INTERNAL_AUTH_SECRET;
  for (const url of ['/', '/login', '/api/auth/login', '/api/internal/auth-check', '/_next/static/a.js']) {
    const response = await middleware(new NextRequest(`http://localhost${url}`));
    assert.equal(response.status, 503, url);
  }
  assert.match(String(log.mock.calls[0].arguments[0]), /INTERNAL_AUTH_SECRET/);
});
