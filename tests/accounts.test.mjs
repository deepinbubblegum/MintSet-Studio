import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';

// A throwaway database, never the real one in prisma/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-accounts-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });

const { db } = await import('@/lib/db/index');
const { verifyPassword } = await import('../electron/modules/password.cjs');
const { addMember, createUser, removeMember, setUserDisabled } = await import('@/lib/auth/accounts');
const { createSession } = await import('@/lib/auth/session');
const { assertActive, currentSignal, runForUser, runInTask, TaskStoppedError } =
  await import('@/lib/services/task-context');

const password = 'a good password';
const names = { modelId: 'mock', modelName: 'Mock', providerId: 'openai', providerName: 'p' };
const addModel = (id, projectId, userId) => {
  const settings = { endpoint: 'http://ai.test', type: 'text', temperature: 1, maxTokens: 1, topP: 1, topK: 0 };
  const data = { ...names, ...settings, id, projectId, userId, status: 1, apiKey: `KEY-${id}` };
  return db.modelConfig.create({ data });
};
const addTask = (id, projectId, userId, data) =>
  db.task.create({
    data: { id, projectId, userId, taskType: 't', status: 0, modelInfo: JSON.stringify(names), ...data }
  });
const statuses = async () =>
  Object.fromEntries((await db.task.findMany({ orderBy: { id: 'asc' } })).map(({ id, status }) => [id, status]));
const memberRow = (projectId, userId) =>
  db.projectMembers.findUnique({ where: { projectId_userId: { projectId, userId } } });

/** A owns p1 and p2, B is a member of both, with a model and a running task in each */
beforeEach(async () => {
  await db.projects.deleteMany();
  await db.users.deleteMany();
  for (const id of ['a', 'b', 'c']) await db.users.create({ data: { id, username: `user-${id}`, passwordHash: 'x' } });
  for (const id of ['p1', 'p2']) {
    await db.projects.create({ data: { id, name: id, description: '', ownerId: 'a' } });
    for (const userId of ['a', 'b']) {
      const model = `${id}-${userId}`;
      const tokens = { huggingfaceToken: 'TOKEN', minerUToken: 'TOKEN' };
      await db.projectMembers.create({ data: { projectId: id, userId, defaultModelConfigId: model, ...tokens } });
      await addModel(model, id, userId);
      await addTask(model, id, userId, { modelConfigId: model });
    }
  }
});
after(async () => {
  await db.$disconnect();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('createUser', () => {
  test('stores the name as the login looks it up, and answers without the hash', async () => {
    // The first letter is the Kelvin sign, whose small form is an ordinary "k"
    const user = await createUser({ username: ' \u212Aim.New ', password });
    assert.deepEqual(Object.keys(user).sort(), ['createAt', 'disabled', 'id', 'role', 'username']);
    assert.deepEqual([user.username, user.role, user.disabled], ['kim.new', 'user', false]);
    const { passwordHash } = await db.users.findUnique({ where: { id: user.id } });
    assert.equal(await verifyPassword(password, passwordHash), true);
    assert.equal((await createUser({ username: 'boss', password, role: 'admin' })).role, 'admin');
  });

  test('refuses other names, passwords and roles', async () => {
    for (const input of [
      ...['ab', 'x'.repeat(33), '-abc', 'a b c', 'สมชาย', 'usér', '', undefined, { not: 'x' }].map(username => ({
        username
      })),
      ...['1234567', 'x'.repeat(129), undefined, 12345678].map(wrong => ({ password: wrong })),
      ...['owner', '', null, { set: 'admin' }].map(role => ({ role }))
    ])
      await assert.rejects(
        createUser({ username: 'fine', password, ...input }),
        { status: 400 },
        JSON.stringify(input)
      );
    assert.equal(await db.users.count(), 3);
  });

  test('one of several people with the same name gets it, the others 409', async t => {
    t.mock.method(console, 'log', () => {}); // Prisma logs the attempts that lose
    const spellings = ['Same', ' same ', 'SAME', 'same'];
    const results = await Promise.allSettled(spellings.map(username => createUser({ username, password })));
    assert.deepEqual(results.map(({ reason }) => reason?.status ?? 201).sort(), [201, 409, 409, 409]);
  });
});

describe('the last active administrator', () => {
  const active = () => db.users.count({ where: { role: 'admin', disabled: false } });
  const addAdmins = async count => {
    const ids = Array.from({ length: count }, (_, i) => `admin-${i}`);
    for (const id of ids) await db.users.create({ data: { id, username: id, passwordHash: 'x', role: 'admin' } });
    return ids;
  };

  test('stays when all of them are closed at once', async () => {
    for (let round = 0; round < 5; round++)
      for (const count of [2, 5]) {
        await db.users.deleteMany({ where: { role: 'admin' } });
        const ids = await addAdmins(count);
        const results = await Promise.allSettled(ids.map(id => setUserDisabled(id, true)));
        assert.deepEqual(
          results.map(({ reason }) => reason?.status).filter(Boolean),
          [409],
          'every other one is closed, and nothing fails in another way'
        );
        assert.equal(await active(), 1);
      }
  });

  test('is not counted among closed accounts or other people, who can always be closed', async () => {
    const [first, second] = await addAdmins(2);
    await setUserDisabled(first, true);
    await setUserDisabled(first, true);
    await createSession(second);
    await assert.rejects(setUserDisabled(second, true), { status: 409 });
    assert.equal(await db.sessions.count({ where: { userId: second } }), 1, 'a refusal ends no session');
    for (const id of ['a', 'b', 'c']) await setUserDisabled(id, true);
    await setUserDisabled(first, false);
    await setUserDisabled(second, true);
    assert.equal(await active(), 1);
  });

  test('unknown ids get 404', async () => {
    for (const id of ['gone', '', undefined, { not: 'x' }])
      for (const disabled of [true, false]) await assert.rejects(setUserDisabled(id, disabled), { status: 404 });
    assert.equal(await db.users.count({ where: { disabled: true } }), 0);
  });
});

describe('removeMember', () => {
  test('ends everything of this person in this project, and nothing else', async () => {
    // Older rows can use the model of someone else
    await addTask('judged by b', 'p1', 'a', {
      modelConfigId: 'p1-a',
      detail: JSON.stringify({ judgeModelConfigId: 'p1-b' })
    });
    await addTask('done', 'p1', 'b', { status: 1, modelConfigId: 'p1-b' });
    const signals = Object.fromEntries(
      ['p1-a', 'p1-b', 'p2-b', 'judged by b'].map(id => [id, runInTask(id, currentSignal)])
    );
    await removeMember('p1', 'b');

    const all = { done: 1, 'judged by b': 3, 'p1-a': 0, 'p1-b': 3, 'p2-a': 0, 'p2-b': 0 };
    assert.deepEqual(await statuses(), all);
    assert.deepEqual(
      Object.entries(signals).map(([id, { aborted }]) => [id, aborted]),
      Object.keys(signals).map(id => [id, all[id] === 3])
    );
    assert.deepEqual(
      (await db.modelConfig.findMany({ orderBy: { id: 'asc' } })).map(({ id }) => id),
      [...['p1-a', 'p2-a', 'p2-b']]
    );
    assert.equal(await memberRow('p1', 'b'), null);
    assert.equal((await memberRow('p2', 'b')).minerUToken, 'TOKEN');
    const { modelConfigId, modelInfo } = await db.task.findUnique({ where: { id: 'done' } });
    assert.deepEqual([modelConfigId, JSON.parse(modelInfo).modelName], [null, 'Mock']);
  });

  test('is not possible for the owner, strangers and missing ids', async () => {
    await assert.rejects(removeMember('p1', 'a'), { status: 409 });
    for (const [projectId, userId] of [
      ['p1', 'c'],
      ['p1', 'gone'],
      ['gone', 'b'],
      ['p1', undefined],
      [undefined, 'b']
    ])
      await assert.rejects(removeMember(projectId, userId), { status: 404 });
    assert.deepEqual([await db.projectMembers.count(), await db.modelConfig.count()], [4, 4]);
    assert.deepEqual(Object.values(await statuses()), [0, 0, 0, 0]);
  });

  test('whoever is invited again starts with nothing, also what a late request had saved', async t => {
    t.mock.method(console, 'log', () => {}); // Prisma logs the refused invitations
    await removeMember('p1', 'b');
    // These requests had passed the check before the removal
    await addModel('late', 'p1', 'b');
    await addTask('late', 'p1', 'b', { modelConfigId: 'late' });
    assert.deepEqual(await addMember('p1', ' USER-B '), { username: 'user-b' });
    const empty = { defaultModelConfigId: null, huggingfaceToken: '', minerUToken: '' };
    assert.deepEqual(await memberRow('p1', 'b'), { projectId: 'p1', userId: 'b', ...empty });
    assert.equal(await db.modelConfig.count({ where: { projectId: 'p1', userId: 'b' } }), 0);
    assert.deepEqual(await statuses(), { late: 3, 'p1-a': 0, 'p1-b': 3, 'p2-a': 0, 'p2-b': 0 });
    // Inviting someone who has access takes nothing from them
    await assert.rejects(addMember('p2', 'user-b'), { status: 409 });
    await assert.rejects(addMember('p2', 'user-a'), { status: 409 });
    assert.equal((await memberRow('p2', 'b')).defaultModelConfigId, 'p2-b');
    assert.equal(await db.modelConfig.count({ where: { projectId: 'p2' } }), 2);
    await assert.rejects(addMember('gone', 'user-b'), { status: 404 });
  });
});

test('closing an account ends its work and sessions everywhere, and keeps its keys and memberships', async () => {
  for (const id of ['a', 'b', 'b']) await createSession(id);
  await setUserDisabled('b', true);
  const all = { 'p1-a': 0, 'p1-b': 3, 'p2-a': 0, 'p2-b': 3 };
  assert.deepEqual(await statuses(), all);
  assert.deepEqual(
    (await db.sessions.findMany()).map(({ userId }) => userId),
    ['a']
  );
  const kept = async () => [await db.modelConfig.count(), await db.projectMembers.count()];
  assert.deepEqual(await kept(), [4, 4]);
  await setUserDisabled('b', false);
  assert.deepEqual(await statuses(), all);
  assert.deepEqual([await kept(), await db.sessions.count()], [[4, 4], 1]);
});

test('when a step fails, nothing has changed and nothing is cancelled', async t => {
  t.mock.method(console, 'log', () => {}); // Prisma logs the failure
  await createSession('b');
  const signal = runInTask('p1-b', currentSignal);
  for (const [table, end] of [
    ['ModelConfig', () => removeMember('p1', 'b')],
    ['Sessions', () => setUserDisabled('b', true)]
  ]) {
    await db.$executeRawUnsafe(
      `CREATE TRIGGER refuse BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'refused'); END`
    );
    try {
      await assert.rejects(end());
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER refuse');
    }
    assert.ok(await memberRow('p1', 'b'));
    assert.equal((await db.users.findUnique({ where: { id: 'b' } })).disabled, false);
    assert.deepEqual([(await statuses())['p1-b'], signal.aborted], [0, false]);
  }
});

test('what a person asks for directly is cancelled where the access ends, and works again later', async () => {
  const ask = (userId, projectId) => runForUser({ userId, projectId }, currentSignal);
  const aborted = signals => signals.map(signal => signal.aborted);
  const all = [ask('b', 'p1'), ask('b', 'p1'), ask('b', 'p2'), ask('a', 'p1')];
  // A model that is gone refuses one request, not the others of the same person
  await assert.rejects(
    runForUser({ userId: 'b', projectId: 'p1' }, () => assertActive('gone')),
    TaskStoppedError
  );
  assert.deepEqual(aborted(all), [false, false, false, false]);
  await removeMember('p1', 'b');
  assert.deepEqual(aborted(all), [true, true, false, false]);
  await setUserDisabled('b', true);
  assert.deepEqual(aborted(all), [true, true, true, false]);
  await setUserDisabled('b', false);
  await runForUser({ userId: 'b', projectId: 'p2' }, () => assertActive('p2-b'));
});
