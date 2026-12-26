import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

// A throwaway database and folder, never the real ones in prisma/ and local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-models-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.env.INTERNAL_AUTH_SECRET = 'the secret';

const { db } = await import('@/lib/db/index');
const { createSession } = await import('@/lib/auth/session');
const { withAuth } = await import('@/lib/auth/guard');
const { MODEL_NOT_READY } = await import('@/constant/model');
const { isModelReady } = await import('@/lib/util/model');
const { getUserTokens, loadDefaultModel, loadModel, publicModel, saveModel, saveUserTokens } =
  await import('@/lib/services/model-access');

const projectId = 'pa';
const settings = {
  projectId,
  providerId: 'openai',
  providerName: 'OpenAI',
  endpoint: 'http://ai.test/v1',
  modelId: 'gpt',
  modelName: 'GPT',
  type: 'vision',
  temperature: 0.5,
  maxTokens: 9,
  topP: 0.4,
  topK: 3,
  status: 1
};
const rowOf = id => db.modelConfig.findUnique({ where: { id } });
const tokensOf = userId => getUserTokens({ projectId, userId });
const notReady = { status: 400, message: MODEL_NOT_READY };

beforeEach(async () => {
  await db.projects.deleteMany();
  await db.users.deleteMany();
  for (const id of ['a', 'b']) await db.users.create({ data: { id, username: `user-${id}`, passwordHash: 'x' } });
  await db.projects.create({ data: { id: projectId, name: 'p', description: '', ownerId: 'a' } });
  for (const [userId, upper] of [
    ['a', 'A'],
    ['b', 'B']
  ]) {
    const tokens = { huggingfaceToken: `HF-${upper}`, minerUToken: `MU-${upper}` };
    await db.projectMembers.create({ data: { projectId, userId, ...tokens } });
  }
  await db.modelConfig.create({ data: { ...settings, id: 'm', userId: 'a', apiKey: 'KEY-A' } });
});
after(async () => {
  await db.$disconnect();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a key stays when it is left out or blank, goes with null, and is replaced by anything else', async () => {
  const save = input => saveModel({ projectId, userId: 'a', input: { id: 'm', ...input } });
  for (const apiKey of [undefined, '', '   ']) {
    await save({ temperature: 0.2, apiKey });
    const row = await rowOf('m');
    assert.equal(row.apiKey, 'KEY-A');
    assert.equal(row.temperature, 0.2);
    assert.equal((await save({ apiKey })).hasKey, true, 'also when nothing else is sent');
  }
  assert.equal((await save({ apiKey: null })).hasKey, false);
  assert.equal((await rowOf('m')).apiKey, '');
  assert.equal((await save({ apiKey: ' KEY-NEW ' })).hasKey, true);
  assert.equal((await rowOf('m')).apiKey, 'KEY-NEW');
  for (const apiKey of [5, {}, ['x'], false]) await assert.rejects(save({ apiKey }), { status: 400 });
  assert.equal((await rowOf('m')).apiKey, 'KEY-NEW');
});

test('saving some fields leaves the others', async () => {
  const before = await rowOf('m');
  const saved = await saveModel({ projectId, userId: 'a', input: { id: 'm', apiKey: null } });
  const { updateAt, ...now } = await rowOf('m');
  assert.deepEqual({ ...now, updateAt: before.updateAt }, { ...before, apiKey: '' });
  assert.ok(!('apiKey' in saved));

  // The key goes with the row to a new address, because its owner asked for it
  const endpoint = 'http://other.test/v1/chat/completions';
  await saveModel({ projectId, userId: 'a', input: { id: 'm', apiKey: 'KEY-A' } });
  await saveModel({ projectId, userId: 'a', input: { id: 'm', endpoint, apiKey: '' } });
  const { endpoint: savedEndpoint, apiKey } = await loadModel({ projectId, userId: 'a', modelConfigId: 'm' });
  assert.deepEqual([savedEndpoint, apiKey], ['http://other.test/v1', 'KEY-A']);
});

test('nobody saves a model of someone else, or chooses whose it is', async () => {
  const before = await rowOf('m');
  const save = (userId, input, project = projectId) => saveModel({ projectId: project, userId, input });
  await assert.rejects(save('b', { id: 'm', apiKey: 'X' }), { status: 404 });
  await assert.rejects(save('a', { id: 'm', apiKey: 'X' }, 'other'), { status: 404 });
  await assert.rejects(save('a', { id: { not: '' }, apiKey: 'X' }), { status: 404 });
  await assert.rejects(save(undefined, { id: 'm', apiKey: 'X' }), { status: 404 });
  assert.deepEqual(await rowOf('m'), before);

  const made = await save('b', { ...settings, id: '', userId: 'a', projectId: 'other', apiKey: 'KEY-B' });
  assert.deepEqual([made.userId, made.projectId, made.hasKey], ['b', projectId, true]);
  for (const maxTokens of [0, 1.5, 'x']) await assert.rejects(save('a', { id: 'm', maxTokens }), { status: 400 });
});

test('a model is only loaded for its owner, and with a key', async () => {
  const load = (userId, modelConfigId, project = projectId) => loadModel({ projectId: project, userId, modelConfigId });
  assert.equal((await load('a', 'm')).apiKey, 'KEY-A');
  const endpoint = `${settings.endpoint}/chat/completions`;
  await db.modelConfig.update({ where: { id: 'm' }, data: { endpoint } });
  assert.equal((await load('a', 'm')).endpoint, settings.endpoint);
  for (const args of [
    ['b', 'm'],
    ['a', 'm', 'other'],
    ['a', 'gone'],
    ['a', undefined],
    ['a', { not: '' }],
    [undefined, 'm'],
    [null, 'm']
  ])
    await assert.rejects(load(...args), notReady);
  await db.modelConfig.update({ where: { id: 'm' }, data: { apiKey: '  ' } });
  await assert.rejects(load('a', 'm'), notReady);
  await db.modelConfig.update({ where: { id: 'm' }, data: { providerId: 'Ollama' } });
  assert.equal((await load('a', 'm')).id, 'm');
  // Without an address, some clients send the key to one of their own
  for (const providerId of ['openai', 'minimax', 'ollama'])
    for (const endpoint of ['', '  ', '/chat/completions']) {
      await db.modelConfig.update({ where: { id: 'm' }, data: { providerId, endpoint, apiKey: 'KEY-A' } });
      await assert.rejects(load('a', 'm'), notReady, `${providerId} "${endpoint}"`);
    }
});

test('the default model is the one of the person who asks', async () => {
  const choose = (userId, defaultModelConfigId) =>
    db.projectMembers.update({ where: { projectId_userId: { projectId, userId } }, data: { defaultModelConfigId } });
  const load = userId => loadDefaultModel({ projectId, userId });
  await choose('b', 'm');
  for (const userId of ['a', 'b', 'nobody', undefined]) await assert.rejects(load(userId), notReady);
  await choose('a', 'm');
  assert.equal((await load('a')).apiKey, 'KEY-A');
});

test('hasKey is false for a stored key that is null, empty or blank', () => {
  for (const apiKey of [null, undefined, '', ' \t'])
    assert.deepEqual(publicModel({ id: 'm', apiKey }), { id: 'm', hasKey: false });
  assert.deepEqual(publicModel({ id: 'm', apiKey: 'KEY' }), { id: 'm', hasKey: true });

  const model = { ...settings, hasKey: true };
  assert.equal(isModelReady(model), true);
  assert.equal(isModelReady({ ...model, hasKey: false }), false);
  assert.equal(isModelReady({ ...model, hasKey: false, providerId: 'Ollama' }), true);
  assert.equal(isModelReady({ ...model, endpoint: '' }), false);
  assert.equal(isModelReady({ ...model, modelId: '', modelName: '' }), false);
  for (const none of [null, undefined, {}]) assert.equal(isModelReady(none), false);
});

test('tokens follow the same rule, each by itself, for one person', async () => {
  for (const [name, own, other] of [
    ['huggingfaceToken', 'HF-A', 'minerUToken'],
    ['minerUToken', 'MU-A', 'huggingfaceToken']
  ]) {
    const save = value => saveUserTokens({ projectId, userId: 'a', input: { [name]: value } });
    const untouched = (await tokensOf('a'))[other];
    for (const value of [undefined, '', '   ']) {
      await save(value);
      assert.equal((await tokensOf('a'))[name], own);
    }
    await save(null);
    assert.equal((await tokensOf('a'))[name], '');
    await save(' NEW ');
    assert.equal((await tokensOf('a'))[name], 'NEW');
    await assert.rejects(save({ set: 'x' }), { status: 400 });
    assert.equal((await tokensOf('a'))[other], untouched);
  }
  assert.deepEqual(await tokensOf('b'), { huggingfaceToken: 'HF-B', minerUToken: 'MU-B' });
  assert.deepEqual(await tokensOf(undefined), { huggingfaceToken: '', minerUToken: '' });
});

test('whoever was removed while a request was on its way saves nothing', async () => {
  const { GET } = await import('@/app/api/projects/[projectId]/model-config/route');
  const { createInitModelConfig } = await import('@/lib/db/model-config');
  const person = { projectId, userId: 'b' };
  const models = () => db.modelConfig.count({ where: { userId: 'b' } });
  await db.modelConfig.create({ data: { ...settings, id: 'mb', userId: 'b', apiKey: 'KEY-B' } });
  await db.projectMembers.delete({ where: { projectId_userId: person } });

  const gone = { status: 404, message: 'Not found' };
  await assert.rejects(saveModel({ ...person, input: { ...settings, apiKey: 'KEY-B' } }), gone);
  await assert.rejects(saveModel({ ...person, input: { id: 'mb', apiKey: 'KEY-2' } }), gone);
  assert.equal((await rowOf('mb')).apiKey, 'KEY-B');
  await assert.rejects(saveUserTokens({ ...person, input: { huggingfaceToken: 'HF' } }), gone);
  await assert.rejects(createInitModelConfig(person, [{ ...settings, userId: 'b' }]), gone);
  assert.equal(await models(), 1);

  // A member still gets the models to start with, and can save settings without any token
  await db.projectMembers.create({ data: person });
  await db.modelConfig.deleteMany({ where: person });
  const headers = { cookie: `easy_dataset_session=${await createSession('b')}` };
  const context = { params: { projectId } };
  const answer = await GET(new Request('http://localhost/x', { headers }), context);
  assert.equal(answer.status, 200);
  assert.equal(await models(), (await answer.json()).data.length);
  await saveUserTokens({ ...person, input: {} });
});

test('withAuth loads the model that a request names, or refuses the request', async () => {
  const cookie = `easy_dataset_session=${await createSession('a')}`;
  const handler = withAuth({ scope: 'project', model: true }, async (request, { model }) =>
    Response.json([model.apiKey, model.endpoint, (await request.json()).x])
  );
  const call = async body => {
    const request = new Request('http://localhost/x', { method: 'POST', headers: { cookie }, body });
    const response = await handler(request, { params: { projectId } });
    return [response.status, await response.json()];
  };
  const forged = { endpoint: 'http://evil.test', apiKey: 'X' };
  const good = { modelConfigId: 'm', x: 1, ...forged, model: forged };
  assert.deepEqual(await call(JSON.stringify(good)), [200, ['KEY-A', settings.endpoint, 1]]);
  for (const body of ['', '{}', 'null', '{"modelConfigId":"gone"}', JSON.stringify({ model: { ...forged, id: 'm' } })])
    assert.deepEqual(await call(body), [400, { error: MODEL_NOT_READY }], body);
  assert.throws(() => withAuth({ scope: 'user', model: true }, handler), /no project/);
});
