// Automatic distillation asks the app itself for everything. It has to work to its end, and stop at any moment.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { startApp } from './harness.mjs';

const KEYS = { a: 'KEY-A', b: 'KEY-B' };
const people = {};
let app;

/** What a request to the AI is for */
function stageOf({ messages }) {
  const text = JSON.stringify(messages);
  if (text.includes('Tag Distillation Expert')) return 'tags';
  if (text.includes('Question Distillation Expert')) return 'questions';
  if (text.includes('Multi-turn Conversation')) return 'conversation';
  return 'answers';
}
const REPLIES = {
  tags: () => '["Red","Blue"]',
  // Questions can only be told apart by their tag
  questions: body => JSON.stringify([`What is ${/for the tag \\?"(\w+)/.exec(JSON.stringify(body))[1]}?`]),
  conversation: () => '{"content":"said","question":"and then?"}',
  answers: () => 'an answer'
};

before(async () => {
  // Nobody listens there, and requests of the app to itself must not go that way
  const proxy = 'http://127.0.0.1:1';
  app = await startApp({ env: { HTTP_PROXY: proxy, http_proxy: proxy } });
  for (const name of ['a', 'b']) people[name] = await app.login(`user-${name}`);
});
after(() => app?.stop());

/** A project of A that B is a member of, in which `name` can start work */
async function makeProject(name) {
  const { json, text } = await people.a.send('POST', '/api/projects', {
    json: { name: `Colours ${Date.now()}`, description: '' }
  });
  assert.ok(json.id, text);
  const projectId = json.id;
  await app.db.projectMembers.create({ data: { projectId, userId: people.b.user.id } });
  const url = `/api/projects/${projectId}`;
  const settings = {
    concurrencyLimit: 2,
    multiTurnScenario: 'a talk',
    multiTurnRoleA: 'guest',
    multiTurnRoleB: 'host',
    multiTurnRounds: 2
  };
  assert.equal((await people.a.send('PUT', `${url}/tasks`, { json: settings })).status, 200);
  const model = { providerId: 'openai', endpoint: app.ai.url, apiKey: KEYS[name], modelId: 'mock', modelName: 'mock' };
  const { json: saved } = await people[name].send('POST', `${url}/model-config`, { json: model });
  return { projectId, modelConfigId: saved.id };
}

/** Starts a distillation of two tags with one question each */
async function distill(name, datasetType = 'single-turn', project) {
  project ??= await makeProject(name);
  const { projectId, modelConfigId } = project;
  const note = { topic: 'Colours', levels: 1, tagsPerLevel: 2, questionsPerTag: 1, datasetType, estimatedQuestions: 2 };
  const { status, text, json } = await people[name].send('POST', `/api/projects/${projectId}/tasks`, {
    json: { taskType: 'data-distillation', modelConfigId, language: 'en', note }
  });
  assert.equal(status, 200, text);
  return { ...project, id: json.data.id };
}

const rowOf = ({ id }) => app.db.task.findUnique({ where: { id } });
async function ended(task) {
  for (let i = 0; i < 600 && (await rowOf(task)).status === 0; i++) await sleep(50);
  return rowOf(task);
}
async function saved({ projectId }) {
  const where = { projectId };
  const tables = ['tags', 'questions', 'datasets', 'datasetConversations'];
  return Promise.all(tables.map(table => app.db[table].count({ where })));
}
const asked = name => app.ai.requests.filter(({ key }) => key === KEYS[name]);

describe('a distillation that nobody stops', () => {
  for (const [datasetType, counts, stages] of [
    ['single-turn', [2, 2, 2, 0], { tags: 1, questions: 2, answers: 2 }],
    // Two rounds are three requests for each question
    ['multi-turn', [2, 2, 0, 2], { tags: 1, questions: 2, conversation: 6 }],
    ['both', [2, 2, 2, 2], { tags: 1, questions: 2, answers: 2, conversation: 6 }]
  ])
    test(`runs to its end (${datasetType}), with the key of the member who started it`, async () => {
      app.ai.requests.length = 0;
      app.ai.reply = body => REPLIES[stageOf(body)](body);
      const task = await distill('b', datasetType);
      const { status, detail, note } = await ended(task);
      assert.equal(status, 1, `${detail} ${note}`);
      assert.doesNotMatch(note, /Failed/);
      assert.deepEqual(await saved(task), counts);
      assert.equal(asked('b').length, app.ai.requests.length);
      const seen = {};
      for (const { body } of app.ai.requests) seen[stageOf(body)] = (seen[stageOf(body)] ?? 0) + 1;
      assert.deepEqual(seen, stages);
    });
});

test('a second run asks only for the conversations that a stop left out', async () => {
  app.ai.requests.length = 0;
  const conversations = () => app.ai.requests.filter(({ body }) => stageOf(body) === 'conversation').length;
  const { promise: gate, resolve: release } = Promise.withResolvers();
  // Of two conversations with three requests each, only one comes to its end
  app.ai.reply = async body => {
    if (stageOf(body) === 'conversation' && JSON.stringify(body).includes('What is Blue?')) await gate;
    return REPLIES[stageOf(body)](body);
  };
  const first = await distill('b', 'multi-turn');
  for (let i = 0; i < 600 && (await saved(first))[3] < 1; i++) await sleep(25);
  const url = `/api/projects/${first.projectId}/tasks/${first.id}`;
  assert.equal((await people.b.send('PATCH', url, { json: { status: 3 } })).status, 200);
  release();
  assert.deepEqual(await saved(first), [2, 2, 0, 1]);

  for (const count of [3, 0]) {
    app.ai.requests.length = 0;
    assert.equal((await ended(await distill('b', 'multi-turn', first))).status, 1);
    assert.deepEqual([app.ai.requests.length, conversations()], [count, count]);
    assert.deepEqual(await saved(first), [2, 2, 0, 2]);
  }
});

test('tags of the same name each get their questions', async () => {
  app.ai.reply = body => REPLIES[stageOf(body)](body);
  const project = await makeProject('b');
  const { projectId, modelConfigId } = project;
  const tag = (id, label, parent) => ({
    id: `${id}-${projectId}`,
    projectId,
    label,
    parentId: parent && `${parent}-${projectId}`
  });
  await app.db.tags.createMany({ data: [tag('a', 'Heart'), tag('b', 'Lung')] });
  await app.db.tags.createMany({ data: [tag('a1', 'Basics', 'a'), tag('b1', 'Basics', 'b')] });
  const chunk = { projectId, name: 'Distilled Content', fileId: 'distilled', fileName: 'distilled.md' };
  const { id: chunkId } = await app.db.chunks.create({ data: { ...chunk, content: '', summary: '', size: 0 } });
  await app.db.questions.create({ data: { projectId, chunkId, question: 'one', label: 'Basics' } });
  const note = { topic: 'Body', levels: 2, tagsPerLevel: 1, questionsPerTag: 1, datasetType: 'single-turn' };
  const { json } = await people.b.send('POST', `/api/projects/${projectId}/tasks`, {
    json: { taskType: 'data-distillation', modelConfigId, language: 'en', note }
  });
  assert.equal((await ended(json.data)).status, 1);
  const labels = await app.db.questions.findMany({ where: { projectId }, select: { label: true } });
  assert.deepEqual(labels, [{ label: 'Basics' }, { label: 'Basics' }]);
});

describe('a distillation that is stopped', () => {
  for (const [stage, type] of [
    ['tags', 'single-turn'],
    ['questions', 'single-turn'],
    ['answers', 'single-turn'],
    ['conversation', 'multi-turn']
  ])
    for (const how of ['with the stop button', 'by the end of access in the database only'])
      test(`during "${stage}", ${how}: nothing more is asked or saved, and other work goes on`, async () => {
        app.ai.requests.length = 0;
        let release;
        const gate = new Promise(resolve => (release = resolve));
        app.ai.reply = async (body, key) => {
          if (key === KEYS.b && stageOf(body) === stage) await gate;
          return REPLIES[stageOf(body)](body);
        };
        const held = () => asked('b').filter(({ body }) => stageOf(body) === stage);
        try {
          const task = await distill('b', type);
          for (let i = 0; i < 600 && held().length < (stage === 'tags' ? 1 : 2); i++) await sleep(25);
          assert.ok(held().length > 0, 'the stage is reached');
          const other = await distill('a');
          const [before, count] = [await saved(task), asked('b').length];

          if (how === 'with the stop button') {
            const { projectId, id } = task;
            const stopped = await people.b.send('PATCH', `/api/projects/${projectId}/tasks/${id}`, {
              json: { status: 3 }
            });
            assert.equal(stopped.status, 200, stopped.text);
            for (let i = 0; i < 80 && !held().every(({ closedAt }) => closedAt); i++) await sleep(25);
            assert.ok(
              held().every(({ closedAt }) => closedAt),
              'every request is cancelled within 2 seconds'
            );
          } else {
            // Nobody calls abortTasks, so the answers do arrive
            const { user } = people.b;
            await app.db.projectMembers.delete({
              where: { projectId_userId: { projectId: task.projectId, userId: user.id } }
            });
          }
          release();
          assert.equal((await ended(task)).status, 3);
          assert.equal((await ended(other)).status, 1);
          await sleep(3000);
          assert.equal(asked('b').length, count);
          assert.deepEqual(await saved(task), before);
          assert.equal((await rowOf(task)).status, 3);
          assert.deepEqual(await saved(other), [2, 2, 2, 0]);
        } finally {
          release();
        }
      });
});

test('nobody outside can use the header of a task', async () => {
  let release;
  app.ai.reply = () => new Promise(resolve => (release = resolve));
  const { projectId, id } = await distill('b');
  const url = `/api/projects/${projectId}`;
  for (const secret of [undefined, '', 'undefined', 'x'.repeat(64)]) {
    const headers = { 'x-internal-task': id, ...(secret !== undefined && { 'x-internal-secret': secret }) };
    for (const [client, status] of [
      [app, 401],
      [people.a, 404]
    ])
      for (const path of [url, `${url}/distill/tags/all`, '/api/projects', '/api/admin/users'])
        assert.equal((await client.send('GET', path, { headers })).status, status, path);
  }
  assert.equal((await rowOf({ id })).status, 0);
  release('[]');
  await ended({ id });
  assert.doesNotMatch(app.output(), /KEY-|x-internal/);
});
