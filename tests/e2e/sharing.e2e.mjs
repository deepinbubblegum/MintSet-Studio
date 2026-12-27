// Sharing and accounts through the API: who may do what, and what ends when somebody leaves or is closed.
// A owns the projects that are shared, B is a member with keys and work of their own, C is nobody there.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { makePdf, PASSWORD, startApp } from './harness.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const people = {};
let app;

const usersUrl = (id = '') => `/api/users${id && `/${id}`}`;
const setDisabled = (name, disabled) =>
  people.admin.send('PATCH', usersUrl(people[name].user.id), { json: { disabled } });
const rowOf = id => app.db.task.findUnique({ where: { id } });
async function until(condition, what) {
  for (let i = 0; i < 400; i++) {
    if (await condition()) return;
    await sleep(25);
  }
  assert.fail(`Timed out waiting for ${what}`);
}
const ended = async id => {
  await until(async () => (await rowOf(id)).status !== 0, 'the end of a task');
  return rowOf(id);
};
const ok = (answer, status = 200) => {
  assert.equal(answer.status, status, answer.text);
  return answer.json;
};
const asked = key => app.ai.requests.filter(request => request.key === key);

before(async () => {
  app = await startApp();
  for (const name of ['a', 'b', 'c']) people[name] = await app.login(`user-${name}`);
  people.admin = await app.login('admin');
  // The first request for a task starts the recovery, which would take tasks of the tests
  const { id } = ok(await people.a.send('POST', '/api/projects', { json: { name: 'first', description: '' } }), 201);
  await people.a.send('GET', `/api/projects/${id}/tasks`);
});
beforeEach(() => {
  app.ai.requests.length = 0;
  app.ai.reply = () => 'mock answer';
});
after(() => app?.stop());

let count = 0;
/** A project of this person, with a model for them */
async function makeProject(name) {
  const json = { name: `Project ${++count}`, description: '' };
  const { id } = ok(await people[name].send('POST', '/api/projects', { json }), 201);
  const project = { id, url: `/api/projects/${id}`, models: {} };
  await addModels(project, name, `KEY-${name}`);
  return project;
}
async function addModels(project, name, apiKey) {
  project.models[name] = [];
  for (const modelId of ['mock', 'mock-2']) {
    const json = { providerId: 'openai', endpoint: app.ai.url, apiKey, modelId, modelName: modelId, type: 'vision' };
    const { id } = ok(await people[name].send('POST', `${project.url}/model-config`, { json }));
    project.models[name].push(id);
  }
}
const invite = ({ url }, username) => people.a.send('POST', `${url}/members`, { json: { username } });
const remove = (by, { url }, username) => people[by].send('DELETE', `${url}/members`, { json: { username } });
/** A project of A that B is a member of, with models and a token */
async function makeShared() {
  const project = await makeProject('a');
  ok(await invite(project, 'user-b'), 201);
  await addModels(project, 'b', 'KEY-b');
  ok(await people.b.send('PUT', `${project.url}/tasks`, { json: { huggingfaceToken: 'TOKEN-B' } }));
  return project;
}

/** Enough in a project for every type of task */
async function seed({ id: projectId, url }, owner = 'a') {
  const settings = {
    questionGenerationLength: 20,
    concurrencyLimit: 2,
    multiTurnScenario: 'a talk',
    multiTurnRoleA: 'guest',
    multiTurnRoleB: 'host',
    multiTurnRounds: 2,
    evalQuestionTypeRatios: { open_ended: 1 },
    minerULocalUrl: app.mineru?.url ?? ''
  };
  ok(await people[owner].send('PUT', `${url}/tasks`, { json: settings }));
  const folder = path.join(app.dataDir, 'local-db', projectId);
  for (const [file, content] of [
    ['files/doc.md', '# Title\n\ntext\n'],
    ['files/doc.pdf', makePdf()],
    ['images/pic.png', PNG],
    ['images/pic2.png', PNG]
  ]) {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), content);
  }
  const add = (table, name, data) => app.db[table].create({ data: { id: `${projectId}-${name}`, projectId, ...data } });
  for (const type of ['md', 'pdf'])
    await add('uploadFiles', type, { fileName: `doc.${type}`, fileExt: `.${type}`, path: 'x', size: 1, md5: type });
  const chunk = { fileId: 'f', fileName: 'x.md', content: 'x'.repeat(40), summary: '', size: 40 };
  for (const name of ['c1', 'c2', 'of a']) await add('chunks', name, { ...chunk, name });
  // One image has a question that waits for its answer, the other waits for questions
  await add('images', 'image', { imageName: 'pic.png', path: 'x', size: 1 });
  await add('images', 'image2', { imageName: 'pic2.png', path: 'x', size: 1 });
  const question = { chunkId: `${projectId}-c1`, label: 'l' };
  await add('questions', 'q', { ...question, question: 'q' });
  await add('questions', 'iq', { ...question, question: 'iq', imageId: `${projectId}-image`, imageName: 'pic.png' });
  await add('evalDatasets', 'e', { question: 'q', questionType: 'open_ended', correctAnswer: 'a' });
  const dataset = { question: 'q', answer: 'a', model: 'm', questionId: '', questionLabel: 'l', cot: '' };
  await add('datasets', 'd', { ...dataset, chunkName: 'c1', chunkContent: 'x' });
}

/** Everything that a task saves in a project, but the chunk that A cleans */
async function saved({ id: projectId }) {
  const rows = {};
  for (const table of [
    ...['chunks', 'questions', 'datasets', 'datasetConversations', 'evalDatasets', 'evalResults'],
    ...['imageDatasets', 'tags']
  ])
    rows[table] = await app.db[table].findMany({
      where: { projectId, id: { not: `${projectId}-of a` } },
      orderBy: { id: 'asc' }
    });
  return rows;
}

async function startTask(name, { url, models }, taskType, note) {
  const json = { taskType, modelConfigId: models[name][0], language: 'en', note };
  return ok(await people[name].send('POST', `${url}/tasks`, { json })).data.id;
}
const openBlindTest = async ({ id, url, models }) => {
  const [modelA, modelB] = models.b.map(model => ({ id: model }));
  const json = { modelA, modelB, evalDatasetIds: [`${id}-e`] };
  return ok(await people.b.send('POST', `${url}/blind-test-tasks`, { json })).data.id;
};
/** Asks for an answer that streams, as the browser does */
const stream = (url, json) =>
  fetch(`${app.baseUrl}${url}`, {
    method: 'POST',
    headers: { cookie: people.b.cookie, 'content-type': 'application/json' },
    body: JSON.stringify(json)
  });
const file = ({ id }, type, strategy, more) => ({
  fileList: [{ fileId: `${id}-${type}` }],
  strategy,
  domainTreeAction: 'rebuild',
  ...more
});

/** Every type of task in processTask, both ways to convert a PDF on this computer, and a blind test */
const WORK = {
  'question-generation': {},
  'answer-generation': {},
  'data-cleaning': {},
  'eval-generation': {},
  'multi-turn-generation': {},
  'image-question-generation': {},
  'image-dataset-generation': {},
  'data-distillation': {
    note: () => ({
      topic: 'Colours',
      levels: 1,
      tagsPerLevel: 2,
      questionsPerTag: 1,
      datasetType: 'both',
      estimatedQuestions: 2
    })
  },
  'file-processing': { note: project => file(project, 'md', 'default') },
  'file-processing of a PDF by a model': {
    note: project => file(project, 'pdf', 'vision', { visionModelConfigId: project.models.b[1] })
  },
  'file-processing of a PDF by MinerU': { note: project => file(project, 'pdf', 'mineru-local'), service: true },
  'dataset-evaluation': {
    start: async ({ url, models }) => {
      const json = { modelConfigId: models.b[0], language: 'en' };
      return ok(await people.b.send('POST', `${url}/datasets/batch-evaluate`, { json })).data.taskId;
    }
  },
  autopilot: {
    start: async ({ id, url, models }) => {
      const texts = { questionId: 'x', question: 'q', answer: 'a', chunkName: 'x', chunkContent: 'x', cot: '' };
      await app.db.datasets.create({ data: { projectId: id, model: 'm', questionLabel: 'l', ...texts } });
      const json = { writerId: models.b[0], judgeIds: [models.b[1]], maxCalls: 100, language: 'en' };
      return ok(await people.b.send('POST', `${url}/autopilot`, { json }), 201).task.id;
    }
  },
  'model-evaluation': {
    start: async ({ id, url, models }) => {
      const json = {
        models: [{ modelConfigId: models.b[0] }],
        judgeModelConfigId: models.b[1],
        evalDatasetIds: [`${id}-e`],
        language: 'en'
      };
      return ok(await people.b.send('POST', `${url}/eval-tasks`, { json })).data[0].id;
    }
  },
  'blind-test': {
    start: async project => {
      const id = await openBlindTest(project);
      const { url } = project;
      for (const model of ['A', 'B'])
        stream(`${url}/blind-test-tasks/${id}/stream-model?model=${model}`)
          .then(answer => answer.text())
          .catch(() => {});
      return id;
    },
    requests: 2
  }
};

describe('work in progress', () => {
  let own;
  before(async () => {
    // A MinerU that never answers
    const requests = [];
    const server = http
      .createServer((req, res) => {
        const entry = {};
        requests.push(entry);
        res.on('close', () => (entry.closedAt = Date.now()));
        req.resume();
      })
      .listen(0, '127.0.0.1');
    await once(server, 'listening');
    const stop = () => {
      server.close();
      server.closeAllConnections();
    };
    app.mineru = { url: `http://127.0.0.1:${server.address().port}`, requests, stop };
    own = await makeProject('b');
    // To tell the two projects of B apart
    for (const id of own.models.b)
      ok(await people.b.send('POST', `${own.url}/model-config`, { json: { id, apiKey: 'KEY-own' } }));
    await seed(own, 'b');
  });
  after(() => app.mineru.stop());

  const ENDS = {
    'the owner removes the person': project => remove('a', project, 'user-b'),
    'the person leaves': project => remove('b', project, 'user-b'),
    'an administrator closes the account': () => setDisabled('b', true)
  };
  for (const [type, { note, start, service, requests = 1 }] of Object.entries(WORK))
    for (const [how, end] of Object.entries(ENDS)) {
      const isClosed = how.startsWith('an administrator');
      test(`${type}, when ${how}: cancelled at once, and the work of others goes on`, async () => {
        const project = await makeShared();
        await seed(project);
        app.mineru.requests.length = 0;
        const { promise: gate, resolve: release } = Promise.withResolvers();
        app.ai.reply = async () => {
          await gate;
          return 'mock answer';
        };
        try {
          const id = await (start?.(project) ?? startTask('b', project, type.split(' ')[0], note?.(project)));
          const cleaning = projectId => ({ chunkIds: [`${projectId}-of a`] });
          const ofOther = await startTask('a', project, 'data-cleaning', cleaning(project.id));
          const elsewhere = await startTask('b', own, 'data-cleaning', cleaning(own.id));
          const held = () => (service ? app.mineru.requests : asked('KEY-b'));
          await until(
            () => held().length >= requests && asked('KEY-a').length > 0 && asked('KEY-own').length > 0,
            'the requests'
          );
          await sleep(100); // those that are sent together with the first
          const [before, sent] = [await saved(project), held().length];

          const from = Date.now();
          ok(await end(project));
          // Nothing is released yet, so only a cancelled request can close
          const cancelled = () => [...held(), ...(isClosed ? asked('KEY-own') : [])];
          while (Date.now() - from < 2000 && !cancelled().every(({ closedAt }) => closedAt)) await sleep(20);
          assert.ok(
            cancelled().every(({ closedAt }) => closedAt),
            'every request is cancelled within 2 seconds'
          );
          assert.equal(asked('KEY-a')[0].closedAt, undefined);
          assert.equal((await rowOf(id)).status, 3);

          release();
          assert.equal((await ended(ofOther)).status, 1);
          assert.equal((await ended(elsewhere)).status, isClosed ? 3 : 1);
          await sleep(300);
          assert.equal(held().length, sent, 'nothing more is asked');
          assert.equal(asked('KEY-b').length, service ? 0 : sent);
          assert.deepEqual(await saved(project), before);
          assert.equal((await rowOf(id)).status, 3);

          const person = { projectId: project.id, userId: people.b.user.id };
          const keys = (await app.db.modelConfig.findMany({ where: person })).map(({ apiKey }) => apiKey);
          assert.deepEqual(keys, isClosed ? ['KEY-b', 'KEY-b'] : []);
          const member = await app.db.projectMembers.findFirst({ where: person });
          assert.equal(member?.huggingfaceToken, isClosed ? 'TOKEN-B' : undefined);
          assert.equal(await app.db.modelConfig.count({ where: { projectId: own.id, apiKey: 'KEY-own' } }), 2);
          assert.equal((await people.b.send('GET', project.url)).status, isClosed ? 401 : 404);
          assert.equal((await people.b.send('GET', own.url)).status, isClosed ? 401 : 200);
        } finally {
          release();
          if (isClosed) {
            ok(await setDisabled('b', false));
            people.b = await app.login('user-b');
          }
        }
      });
    }

  for (const [how, end] of Object.entries(ENDS))
    test(`an open answer in the playground, when ${how}: cut off at once`, async () => {
      const project = await makeShared();
      const release = app.ai.holdMidway();
      try {
        const ask = ({ url, models }) =>
          stream(`${url}/playground/chat/stream`, {
            modelConfigId: models.b[0],
            messages: [{ role: 'user', content: 'hi' }]
          });
        const [here, elsewhere] = (await Promise.all([ask(project), ask(own)])).map(({ body }) => body.getReader());
        for (const reader of [here, elsewhere]) assert.equal((await reader.read()).done, false);
        const isClosed = how.startsWith('an administrator');
        ok(await end(project));
        await until(() => asked('KEY-b')[0].closedAt, 'the end of the request');
        while (!(await here.read()).done);
        if (isClosed) await until(() => asked('KEY-own')[0].closedAt, 'the end of the other request');
        else assert.equal(asked('KEY-own')[0].closedAt, undefined);
        release();
        while (!(await elsewhere.read()).done);
      } finally {
        release();
        await setDisabled('b', false);
        people.b = await app.login('user-b');
      }
    });
});

const chat = (name, { url, models }) =>
  people[name].send('POST', `${url}/playground/chat`, {
    json: { modelConfigId: models[name][0], messages: [{ role: 'user', content: 'hi' }] }
  });

test('whoever is removed and invited again has no key, and the old tasks stay stopped and open', async () => {
  const project = await makeShared();
  await seed(project);
  const { url, models } = project;
  ok(await people.b.send('PUT', url, { json: { defaultModelConfigId: models.b[0] } }));
  const release = app.ai.hold();
  const id = await startTask('b', project, 'answer-generation');
  await app.ai.waitFor(1);
  ok(await remove('a', project, 'user-b'));
  release();
  ok(await invite(project, 'user-b'), 201);
  await sleep(300);

  const { data, defaultModelConfigId } = ok(await people.b.send('GET', `${url}/model-config`));
  assert.ok(data.every(({ hasKey }) => !hasKey));
  assert.equal(defaultModelConfigId, null);
  const { hasHuggingfaceToken, hasMinerUToken } = ok(await people.b.send('GET', `${url}/tasks`));
  assert.deepEqual([hasHuggingfaceToken, hasMinerUToken], [false, false]);
  assert.equal((await chat('b', project)).status, 400);
  const requests = app.ai.requests.length;
  for (const name of ['a', 'b']) {
    const { data: task } = ok(await people[name].send('GET', `${url}/tasks/${id}`));
    assert.equal(task.status, 3);
    assert.match(JSON.stringify(task.modelInfo), /mock/);
    assert.ok(ok(await people[name].send('GET', `${url}/tasks/list`)).data.some(each => each.id === id));
  }
  assert.equal(app.ai.requests.length, requests);
});

test('what failed for the owner is a task of the member who starts it again, with the key of that member', async () => {
  const project = await makeShared();
  await seed(project);
  const note = file(project, 'pdf', 'vision', { visionModelConfigId: project.models.a[1] });
  app.ai.reply = () => ({ status: 401, text: '{"error":{"message":"no"}}' });
  const first = await startTask('a', project, 'file-processing', note);
  const failed = await ended(first);
  assert.deepEqual([failed.status, failed.userId], [2, people.a.user.id]);

  app.ai.requests.length = 0;
  app.ai.reply = () => '# Page';
  // The page is no domain tree
  const again = { ...note, domainTreeAction: 'keep', visionModelConfigId: project.models.b[1] };
  const second = await ended(await startTask('b', project, 'file-processing', again));
  assert.notEqual(second.id, first);
  assert.deepEqual([second.status, second.userId], [1, people.b.user.id], second.detail);
  assert.ok(app.ai.requests.length > 0);
  assert.equal(asked('KEY-b').length, app.ai.requests.length);
  assert.deepEqual(await rowOf(first), failed);
});

test('a closed account that is opened again has to log in, finds its keys, and its tasks stay stopped', async () => {
  const project = await makeShared();
  await seed(project);
  const release = app.ai.hold();
  const id = await startTask('b', project, 'answer-generation');
  await app.ai.waitFor(1);
  const old = people.b;
  const elsewhere = await app.login('user-b');
  ok(await setDisabled('b', true));
  release();
  for (const browser of [old, elsewhere]) assert.equal((await browser.send('GET', '/api/auth/me')).status, 401);
  await assert.rejects(app.login('user-b'), /answered 401/);
  const { length } = app.ai.requests;

  assert.equal(ok(await setDisabled('b', false)).disabled, false);
  for (const browser of [old, elsewhere]) assert.equal((await browser.send('GET', '/api/auth/me')).status, 401);
  people.b = await app.login('user-b');
  await sleep(300);
  assert.deepEqual([(await rowOf(id)).status, app.ai.requests.length], [3, length]);
  ok(await chat('b', project));
  assert.equal(asked('KEY-b').length, length + 1);
  assert.equal(ok(await people.b.send('GET', `${project.url}/tasks`)).hasHuggingfaceToken, true);
});

test('when the owner is closed, members go on with their own keys, and nobody can share or delete', async () => {
  const project = await makeShared();
  await seed(project);
  const { id: projectId, url } = project;
  const release = app.ai.hold();
  const [ofA, ofB] = [
    await startTask('a', project, 'answer-generation'),
    await startTask('b', project, 'data-cleaning')
  ];
  await until(() => asked('KEY-a').length > 0 && asked('KEY-b').length > 0, 'both tasks');
  const old = people.a;
  ok(await setDisabled('a', true));
  try {
    await until(() => asked('KEY-a').every(({ closedAt }) => closedAt), 'the end of the requests of A');
    release();
    assert.deepEqual([(await rowOf(ofA)).status, (await ended(ofB)).status], [3, 1]);
    assert.equal((await old.send('GET', url)).status, 401);

    ok(await chat('b', project));
    const json = { content: 'Changed' };
    ok(await people.b.send('PATCH', `${url}/chunks/${encodeURIComponent(`${projectId}-c1`)}`, { json }));
    for (const name of ['b', 'admin'])
      for (const [method, part, json] of [
        ['GET', '/members'],
        ['POST', '/members', { username: 'user-c' }],
        ['DELETE', '/members', { username: 'user-a' }],
        ['DELETE', '']
      ])
        assert.equal((await people[name].send(method, url + part, { json })).status, 404, `${name} ${method} ${part}`);
    assert.equal(await app.db.projectMembers.count({ where: { projectId } }), 2);
    assert.equal(await app.db.modelConfig.count({ where: { projectId, apiKey: 'KEY-a' } }), 2);
  } finally {
    release();
    ok(await setDisabled('a', false));
  }
  assert.equal((await old.send('GET', url)).status, 401);
  people.a = await app.login('user-a');
  assert.equal((await rowOf(ofA)).status, 3);
  ok(await chat('a', project));
  ok(await invite(project, 'user-c'), 201);
});

describe('members', () => {
  test('are invited by the exact name, see the project at once, and only the owner sees them', async () => {
    const project = await makeProject('a');
    const { url } = project;
    const list = async () => ok(await people.a.send('GET', `${url}/members`));
    assert.deepEqual(await list(), []);
    assert.deepEqual(ok(await invite(project, '  User-B '), 201), { username: 'user-b' });
    ok(await people.b.send('GET', url));
    ok(await invite(project, 'admin'), 201);
    // Names only
    assert.deepEqual(await list(), [{ username: 'admin' }, { username: 'user-b' }]);

    for (const name of ['user-b', 'USER-B', 'user-a']) {
      const { status, json } = await invite(project, name);
      assert.deepEqual([status, json], [409, { error: 'This person already has access' }], name);
    }
    for (const name of ['b', 'c'])
      for (const method of ['GET', 'POST']) {
        const answer = await people[name].send(method, `${url}/members`, { json: { username: 'user-c' } });
        assert.deepEqual([answer.status, answer.json], [404, { error: 'Not found' }]);
      }
    assert.equal((await list()).length, 2);
  });

  test('names without an active account all get the same answer', async () => {
    const project = await makeProject('a');
    await app.login('closed');
    await app.db.users.update({ where: { username: 'closed' }, data: { disabled: true } });
    for (const name of ['closed', 'nobody', 'user', 'x', '', undefined, null, { not: 'x' }, ['user-b']]) {
      const { status, json } = await invite(project, name);
      assert.deepEqual([status, json], [400, { error: 'There is no active account with this username' }], String(name));
    }
    for (const body of ['', 'null', '[]', '{"username":'])
      assert.equal((await people.a.send('POST', `${project.url}/members`, { body })).status, 400);
    assert.equal(await app.db.projectMembers.count({ where: { projectId: project.id } }), 1);
  });

  test('one of two equal invitations works', async () => {
    const project = await makeProject('a');
    const answers = await Promise.all([1, 2].map(() => invite(project, 'user-b')));
    assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 409]);
  });

  test('can leave, but not remove anybody else or learn who has an account', async () => {
    const project = await makeShared();
    ok(await invite(project, 'user-c'), 201);
    for (const name of ['user-a', 'user-c', 'admin', 'nobody', '', undefined]) {
      const { status, json } = await remove('b', project, name);
      assert.deepEqual([status, json], [404, { error: 'Not found' }], name);
    }
    assert.deepEqual(ok(await remove('b', project, ' USER-B')), { success: true });
    assert.equal((await people.b.send('GET', project.url)).status, 404);
    ok(await people.c.send('GET', project.url));
  });

  test('are removed by the owner, who cannot leave', async () => {
    const project = await makeShared();
    assert.equal((await remove('a', project, 'user-a')).status, 409);
    for (const name of ['user-c', 'nobody', 'x', undefined]) {
      const { status, json } = await remove('a', project, name);
      assert.deepEqual([status, json], [404, { error: 'Not a member' }], name);
    }
    // Also while the account is closed
    ok(await setDisabled('b', true));
    ok(await remove('a', project, 'user-b'));
    ok(await setDisabled('b', false));
    people.b = await app.login('user-b');
    assert.equal((await people.b.send('GET', project.url)).status, 404);
    assert.equal((await remove('a', project, 'user-b')).status, 404);
  });
});

describe('accounts', () => {
  const create = json => people.admin.send('POST', usersUrl(), { json });
  const change = (id, json, by = people.admin) => by.send('PATCH', usersUrl(id), { json });
  const logIn = (username, password) => app.send('POST', '/api/auth/login', { json: { username, password } });

  test('are made and listed by administrators, without anything secret', async () => {
    const made = ok(await create({ username: ' New.One ', password: PASSWORD, disabled: true, id: 'chosen' }), 201);
    assert.deepEqual(Object.keys(made).sort(), ['createAt', 'disabled', 'id', 'role', 'username']);
    assert.deepEqual([made.username, made.role, made.disabled], ['new.one', 'user', false]);
    assert.notEqual(made.id, 'chosen');
    assert.equal((await logIn('NEW.ONE', PASSWORD)).status, 200);
    const list = ok(await people.admin.send('GET', usersUrl()));
    assert.deepEqual(
      list.find(({ id }) => id === made.id),
      made
    );
    assert.ok(list.every(user => Object.keys(user).length === 5));

    for (const input of [
      { username: 'ab' },
      { username: undefined },
      { password: 'short' },
      { password: 'x'.repeat(100_000) },
      { role: 'owner' }
    ])
      assert.equal((await create({ username: 'refused', password: PASSWORD, ...input })).status, 400);
    const race = await Promise.all(['Twin', 'twin'].map(username => create({ username, password: PASSWORD })));
    assert.deepEqual(race.map(({ status }) => status).sort(), [201, 409]);
    assert.equal((await create({ username: 'NEW.one', password: PASSWORD })).status, 409);
  });

  test('a new password logs the person out everywhere, and changes nothing else', async () => {
    const { user } = await app.login('forgetful');
    const browsers = [await app.login('forgetful'), await app.login('forgetful')];
    const next = ' a new password ';
    for (const password of ['short', 'x'.repeat(129), 'x'.repeat(100_000), 12345678, null])
      assert.equal((await change(user.id, { password })).status, 400);
    for (const { send } of browsers) assert.equal((await send('GET', '/api/auth/me')).status, 200);

    const answer = await change(user.id, { password: next });
    assert.equal(ok(answer).username, 'forgetful');
    assert.ok(!answer.text.includes(next.trim()) && !answer.text.includes('scrypt'));
    for (const { send } of browsers) assert.equal((await send('GET', '/api/auth/me')).status, 401);
    assert.equal((await logIn('forgetful', PASSWORD)).status, 401);
    assert.equal((await logIn('forgetful', next)).status, 200);
    // A closed account stays closed
    ok(await change(user.id, { disabled: true }));
    assert.equal(ok(await change(user.id, { password: PASSWORD })).disabled, true);
    assert.equal((await logIn('forgetful', PASSWORD)).status, 401);
  });

  test('administrators change their own password only with the current one', async () => {
    const { id } = people.admin.user;
    assert.equal((await change(id, { password: 'a new password' })).status, 400);
    ok(await people.admin.send('GET', '/api/auth/me'));
    assert.equal((await logIn('admin', PASSWORD)).status, 200);
  });

  test('take one change at a time, for an account that exists', async () => {
    const { id } = people.c.user;
    for (const json of [
      ...[{}, null, [], { disabled: true, password: PASSWORD }, { role: 'admin' }, { disabled: null }],
      ...['true', 1, 0, ''].map(disabled => ({ disabled }))
    ])
      assert.equal((await change(id, json)).status, 400, JSON.stringify(json));
    for (const json of [{ disabled: true }, { disabled: false }, { password: PASSWORD }])
      assert.equal((await change('gone', json)).status, 404);
    ok(await people.c.send('GET', '/api/auth/me'));
  });

  test('of administrators: one always stays active', async () => {
    assert.equal((await change(people.admin.user.id, { disabled: true })).status, 409);
    ok(await people.admin.send('GET', '/api/auth/me'));

    ok(await create({ username: 'second', password: PASSWORD, role: 'admin' }), 201);
    const second = await app.login('second');
    // Each closes the other one
    const answers = await Promise.all([
      change(second.user.id, { disabled: true }),
      change(people.admin.user.id, { disabled: true }, second)
    ]);
    const statuses = answers.map(({ status }) => status);
    assert.equal(statuses.filter(status => status === 200).length, 1, String(statuses));
    // The other one lost the race, or was logged out before it was read
    assert.ok(
      statuses.every(status => [200, 401, 404, 409].includes(status)),
      String(statuses)
    );
    const active = await app.db.users.findMany({ where: { role: 'admin', disabled: false } });
    assert.equal(active.length, 1);

    // With two of them, one can also leave by themselves
    const [left] = [people.admin, second].filter(({ user }) => user.id === active[0].id);
    const other = left === second ? people.admin : second;
    ok(await change(other.user.id, { disabled: false }, left));
    ok(await change(left.user.id, { disabled: true }, left));
    assert.equal((await left.send('GET', '/api/auth/me')).status, 401);
    await app.db.users.updateMany({ where: { role: 'admin' }, data: { disabled: false } });
    people.admin = await app.login('admin');
  });
});

test('nothing secret was printed', () => {
  assert.doesNotMatch(app.output(), /KEY-|TOKEN-|scrypt\$/);
  assert.ok(!app.output().includes(PASSWORD));
});
