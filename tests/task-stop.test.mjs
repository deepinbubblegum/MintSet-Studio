import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { startAi } from './e2e/harness.mjs';

// A throwaway database and folder, never the real ones in prisma/ and local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-stop-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.chdir(dir);
// Loading the recovery starts it, and it would take the tasks of the first tests
process.env.INITED = 'true';

const { db } = await import('@/lib/db/index');
const { default: LLMClient } = await import('@/lib/llm/core/index');
const { processInParallel } = await import('@/lib/util/async');
const { processTask, updateTask } = await import('@/lib/services/tasks/index');
const { recoverPendingTasks } = await import('@/lib/services/tasks/recovery');
const { deleteModelConfigById } = await import('@/lib/db/model-config');
const { deleteProject } = await import('@/lib/db/projects');
const { generateDatasetForQuestion } = await import('@/lib/services/datasets');
const { abortTasks, assertActive, currentSignal, runForUser, runInTask, runTask, stopTasks, TaskStoppedError } =
  await import('@/lib/services/task-context');

const KEY = 'sk-secret+key/1=';
const projectId = 'pa';
const person = { userId: 'b', projectId };
const names = { modelId: 'mock', modelName: 'mock', providerId: 'openai', providerName: 'p' };
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const unhandled = [];
process.on('unhandledRejection', error => unhandled.push(error));

let ai;
let model;
const row = id => db.task.findUnique({ where: { id } });
const statusOf = async id => (await row(id)).status;
const makeTask = (data = {}) =>
  db.task.create({
    data: {
      projectId,
      userId: 'b',
      taskType: 'question-generation',
      status: 0,
      language: 'en',
      modelConfigId: 'm',
      modelInfo: JSON.stringify(names),
      ...data
    }
  });
/** Ends the access of the person in the database only, as if the cancelling had failed */
const removeMember = () => db.projectMembers.delete({ where: { projectId_userId: { projectId, userId: 'b' } } });
const stop = async id => abortTasks(await db.$transaction(tx => stopTasks(tx, { id })));

beforeEach(async () => {
  ai?.stop();
  ai = await startAi();
  await db.projects.deleteMany();
  await db.users.deleteMany();
  await db.evalResults.deleteMany();
  await db.llmUsageLogs.deleteMany();
  for (const id of ['a', 'b']) await db.users.create({ data: { id, username: `user-${id}`, passwordHash: 'x' } });
  await db.projects.create({ data: { id: projectId, name: 'p', description: '', ownerId: 'a' } });
  for (const userId of ['a', 'b']) await db.projectMembers.create({ data: { projectId, userId } });
  const settings = { type: 'vision', temperature: 0.5, maxTokens: 9, topP: 0.4, topK: 0, status: 1 };
  const add = data =>
    db.modelConfig.create({
      data: { ...names, ...settings, projectId, userId: 'b', endpoint: ai.url, apiKey: KEY, ...data }
    });
  model = await add({ id: 'm' });
  await add({ id: 'm-2', modelId: 'judge' });
  await add({ id: 'of-a', userId: 'a' });

  const folder = path.join(dir, 'local-db', projectId);
  fs.rmSync(folder, { recursive: true, force: true });
  for (const name of ['files', 'toc', 'images']) fs.mkdirSync(path.join(folder, name), { recursive: true });
  fs.writeFileSync(path.join(folder, 'files/doc.md'), '# Title\n\ntext\n');
  fs.writeFileSync(path.join(folder, 'images/pic.png'), PNG);
  const config = {
    questionGenerationLength: 2,
    concurrencyLimit: 1,
    multiTurnRounds: 2,
    evalQuestionTypeRatios: { true_false: 1, open_ended: 1 }
  };
  fs.writeFileSync(path.join(folder, 'task-config.json'), JSON.stringify(config));
});
after(async () => {
  ai.stop();
  await db.$disconnect();
  process.chdir(os.tmpdir());
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  assert.deepEqual(unhandled, []);
});

const items = [1, 2, 3, 4, 5, 6];
const askAll = () => processInParallel(items, () => new LLMClient(model).getResponse('x'), 2);

describe('the check', () => {
  test('a stop cancels the request in flight and sends no more', async () => {
    const task = await makeTask();
    ai.hold();
    const running = runTask(task, askAll);
    await ai.waitFor(2);
    abortTasks(await db.$transaction(tx => stopTasks(tx, { id: task.id })));
    await assert.rejects(running, TaskStoppedError);
    await ai.closed(2);
    assert.equal(ai.requests.length, 2);
    const { status, endTime } = await row(task.id);
    assert.equal(status, 3);
    assert.ok(endTime);
    assert.equal(globalThis.__taskControllers.size, 0);
  });

  for (const [event, end] of Object.entries({
    'the status changes': task => db.task.update({ where: { id: task.id }, data: { status: 3 } }),
    'the member is removed': removeMember,
    'the person is disabled': () => db.users.update({ where: { id: 'b' }, data: { disabled: true } }),
    'the model is deleted': () => db.modelConfig.delete({ where: { id: 'm' } }),
    'the task is deleted': task => db.task.delete({ where: { id: task.id } }),
    'the project is deleted': () => db.projects.delete({ where: { id: projectId } })
  }))
    test(`${event} in the database only: late answers do not count, and no request follows`, async () => {
      const task = await makeTask();
      const release = ai.hold();
      const answers = [];
      const running = runTask(task, () =>
        processInParallel(items, async () => answers.push(await new LLMClient(model).getResponse('x')), 2)
      );
      await ai.waitFor(2);
      await end(task);
      release();
      await assert.rejects(running, TaskStoppedError);
      await sleep(50);
      assert.deepEqual([answers, ai.requests.length], [[], 2]);
      assert.equal((await row(task.id))?.status ?? 3, 3);
    });

  test('the retries of the SDK are checked too', async () => {
    const task = await makeTask();
    ai.reply = () => ({ status: 500, text: '{"error":{"message":"busy"}}' });
    const running = runTask(task, () => new LLMClient(model).getResponse('x'));
    await ai.waitFor(1);
    await removeMember();
    await assert.rejects(running, TaskStoppedError);
    assert.equal(ai.requests.length, 1);
    assert.equal(await statusOf(task.id), 3);
  });

  test('a task that runs already is not started again, and can still be stopped', async () => {
    const task = await makeTask();
    ai.hold();
    const rejected = assert.rejects(runTask(task, askAll), TaskStoppedError);
    await ai.waitFor(2);
    // As the recovery does with a task that is made while the app starts
    await processTask(task.id);
    assert.deepEqual([await statusOf(task.id), ai.requests.length], [0, 2]);
    await stop(task.id);
    await rejected;
    await ai.closed(2);
  });

  test('a stream that is read inside processInParallel ends with the task', async () => {
    const task = await makeTask();
    ai.holdMidway();
    const read = async () => {
      const response = await new LLMClient(model).chatStreamAPI('x');
      assert.ok(currentSignal() && !currentSignal().aborted);
      await response.text();
    };
    const running = runTask(task, () => processInParallel(items, read, 2));
    await ai.waitFor(2);
    await sleep(100); // both have begun to answer
    await stop(task.id);
    await assert.rejects(running);
    await ai.closed(2);
    assert.equal(ai.requests.length, 2);
  });

  test('a reader that goes away ends the request behind a stream', async () => {
    ai.holdMidway();
    await runForUser(person, async () => {
      const response = await new LLMClient(model).chatStreamAPI('x');
      const reader = response.body.getReader();
      await reader.read();
      await reader.cancel();
    });
    await ai.closed(1);
  });

  test('every kind of client can be stopped', async () => {
    for (const providerId of ['openai', 'ollama', 'zhipu', 'openrouter', 'alibailian', 'minimax', 'custom'])
      for (const method of ['chat', 'chatStreamAPI']) {
        const task = await makeTask();
        const release = ai.hold();
        const count = ai.requests.length;
        const running = runTask(task, () => new LLMClient({ ...model, providerId })[method]('x'));
        await ai.waitFor(count + 1);
        await stop(task.id);
        await assert.rejects(running, TaskStoppedError, `${providerId} ${method}`);
        await ai.closed(count + 1);
        release();
      }
  });

  test('a request needs a context, and a model that the person has', async () => {
    await assert.rejects(new LLMClient(model).getResponse('x'), /only be asked inside/);
    await assert.rejects(assertActive(), /only be asked inside/);
    const ask = config => runForUser(person, () => new LLMClient(config).getResponse('x'));
    assert.equal(await ask(model), 'mock answer');
    for (const id of ['of-a', 'gone', undefined, null]) await assert.rejects(ask({ ...model, id }), TaskStoppedError);
    await removeMember();
    await assert.rejects(ask(model), TaskStoppedError);
    assert.equal(ai.requests.length, 1);
  });

  test('a direct order is not answered when access ends on the way', async () => {
    const release = ai.hold();
    const running = runForUser(person, () => new LLMClient(model).getResponse('x'));
    await ai.waitFor(1);
    await removeMember();
    release();
    await assert.rejects(running, TaskStoppedError);
  });

  test('a stop is no failure of the AI in the statistics, and an answer that came keeps its tokens', async () => {
    const task = await makeTask();
    ai.hold();
    const rejected = assert.rejects(
      runTask(task, () => new LLMClient(model).getResponse('x')),
      TaskStoppedError
    );
    await ai.waitFor(1);
    await stop(task.id);
    await rejected;
    const release = ai.hold();
    const late = assert.rejects(
      runForUser(person, () => new LLMClient(model).getResponse('x')),
      TaskStoppedError
    );
    await ai.waitFor(2);
    await removeMember();
    release();
    await late;
    await sleep(200);
    const logs = await db.llmUsageLogs.findMany();
    assert.deepEqual(
      logs.map(({ status, totalTokens }) => [status, totalTokens]),
      [['SUCCESS', 2]]
    );
  });

  test('a stream ends quietly after a stop', async t => {
    for (const providerId of ['openai', 'ollama']) {
      const { id } = await makeTask();
      const release = ai.holdMidway();
      const count = ai.requests.length;
      const response = await runInTask(id, () => new LLMClient({ ...model, providerId }).chatStreamAPI('x'));
      const errors = [];
      const { mock } = t.mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
      const text = response.text();
      await ai.waitFor(count + 1);
      await stop(id);
      await text;
      mock.restore();
      release();
      assert.deepEqual(
        errors.filter(error => error.includes('处理数据流时出错')),
        [],
        providerId
      );
    }
  });

  test('a task without a model runs, one that lost its model does not', async () => {
    const without = await makeTask({ modelConfigId: null, modelInfo: '{}' });
    await runTask(without, () => assertActive());
    assert.equal(await statusOf(without.id), 0);
    const lost = await makeTask({ modelConfigId: null });
    await assert.rejects(
      runTask(lost, () => assertActive()),
      TaskStoppedError
    );
    assert.equal(await statusOf(lost.id), 3);
    // One that ended keeps its status
    const done = await makeTask({ status: 1 });
    await assert.rejects(
      runTask(done, () => assertActive()),
      TaskStoppedError
    );
    assert.equal(await statusOf(done.id), 1);
  });

  test('requests that belong to a task stop with it, also those that come before or after', async () => {
    const task = await makeTask();
    ai.hold();
    const ask = () => runInTask(task.id, () => new LLMClient(model).getResponse('x'));
    const both = [ask(), ask()];
    await ai.waitFor(2);
    await stop(task.id);
    for (const running of both) await assert.rejects(running, TaskStoppedError);
    await ai.closed(2);
    await assert.rejects(ask(), TaskStoppedError);
    assert.equal(ai.requests.length, 2);
    assert.equal(globalThis.__taskControllers.has(task.id), false, 'a refused request leaves nothing behind');
    // Inside runTask it is the same controller, which runTask takes away
    const other = await makeTask();
    await runTask(other, async () => {
      const signal = currentSignal();
      await runInTask(other.id, async () => assert.equal(currentSignal(), signal));
    });
    assert.equal(globalThis.__taskControllers.has(other.id), false);
  });

  test('stopTasks stops only running tasks, and refuses a condition that is missing', async () => {
    const [running, done, other] = [await makeTask(), await makeTask({ status: 1 }), await makeTask({ userId: 'a' })];
    for (const where of [{}, { id: undefined }, { projectId, userId: undefined }])
      await assert.rejects(stopTasks(db, where), /which tasks/);
    assert.deepEqual(await stopTasks(db, person), [running.id]);
    assert.deepEqual([await statusOf(done.id), await statusOf(other.id)], [1, 0]);
  });

  test('a late result does not change a task that has ended', async () => {
    const task = await makeTask();
    assert.equal((await updateTask(task.id, { completedCount: 1 })).completedCount, 1);
    await stop(task.id);
    for (const status of [0, 1, 2]) assert.equal(await updateTask(task.id, { status, note: 'late' }), null);
    const { status, note } = await row(task.id);
    assert.deepEqual([status, note], [3, '']);
    assert.equal(await updateTask('gone', { status: 1 }), null);
  });
});

/** What the AI answers to the requests for one item of each type of task, and what the task needs */
const TYPES = {
  'question-generation': { replies: ['["What?"]', '[{"question":"What?","label":"T"}]'] },
  'answer-generation': { replies: ['answer', 'thinking'] },
  'data-cleaning': { replies: ['clean'] },
  'dataset-evaluation': { replies: ['{"score":4,"evaluation":"fine"}'] },
  'multi-turn-generation': { replies: ['{"content":"c"}', '{"question":"q"}', '{"content":"c"}'] },
  'eval-generation': { replies: Array(2).fill('[{"question":"q","correctAnswer":"a"}]') },
  'image-question-generation': { replies: ['["What?"]'] },
  'image-dataset-generation': { replies: ['answer'] },
  'file-processing': {
    replies: ['[{"label":"1 New"}]'],
    data: { note: JSON.stringify({ fileList: [{ fileId: 'f' }], strategy: 'default', domainTreeAction: 'rebuild' }) },
    // The file is split before the first request
    ignore: ['chunks'],
    completed: 1
  },
  'model-evaluation': {
    replies: ['answer', '{"score":1}'],
    data: { detail: JSON.stringify({ evalDatasetIds: ['e1', 'e2'], judgeModelConfigId: 'm-2' }) }
  }
};
const TABLES = ['chunks', 'questions', 'datasets', 'datasetConversations', 'evalDatasets', 'evalResults'];
TABLES.push('imageDatasets', 'tags');

async function seed() {
  const file = { projectId, fileExt: '.md', path: 'x', size: 1, md5: 'x' };
  await db.uploadFiles.create({ data: { ...file, id: 'f', fileName: 'doc.md' } });
  const chunk = { projectId, fileId: 'f', fileName: 'doc.md', content: 'x'.repeat(40), summary: '', size: 40 };
  for (const id of ['c1', 'c2']) await db.chunks.create({ data: { ...chunk, id, name: id } });
  const image = { projectId, imageName: 'pic.png', path: 'x', size: 1 };
  await db.images.create({ data: { ...image, id: 'i' } });
  await db.images.create({ data: { ...image, id: 'i2', imageName: 'pic2.png' } });
  fs.copyFileSync(
    path.join(dir, 'local-db', projectId, 'images/pic.png'),
    path.join(dir, 'local-db', projectId, 'images/pic2.png')
  );
  const evaluation = { projectId, question: 'q', questionType: 'open_ended', correctAnswer: 'a' };
  for (const id of ['e1', 'e2']) await db.evalDatasets.create({ data: { ...evaluation, id } });
}
/** Two items of work for the type, and nothing that another type made */
async function seedFor(taskType) {
  await seed();
  const question = { projectId, label: 'l', question: 'q', chunkId: 'c1' };
  const add = data => db.questions.create({ data: { ...question, ...data } });
  if (['answer-generation', 'multi-turn-generation'].includes(taskType))
    for (const id of ['q1', 'q2']) await add({ id, question: id });
  if (taskType === 'image-dataset-generation')
    for (const id of ['q1', 'q2']) await add({ id, question: id, imageId: 'i', imageName: 'pic.png' });
  if (taskType === 'dataset-evaluation')
    for (const id of ['d1', 'd2'])
      await db.datasets.create({
        data: {
          id,
          projectId,
          question: 'q',
          answer: 'a',
          model: 'm',
          questionId: '',
          questionLabel: 'l',
          cot: '',
          chunkName: 'c1',
          chunkContent: 'x'
        }
      });
}
const snapshot = async (ignore = []) =>
  JSON.stringify(await Promise.all(TABLES.filter(name => !ignore.includes(name)).map(name => db[name].findMany())));

describe('every type of task', () => {
  for (const [taskType, { replies, data, ignore, completed = 0 }] of Object.entries(TYPES)) {
    const start = async () => {
      await seedFor(taskType);
      const task = await makeTask({ taskType, ...data });
      let i = 0;
      ai.reply = () => replies[i++ % replies.length];
      return task;
    };

    test(`${taskType} ends as done when nobody stops it`, async () => {
      const task = await start();
      const before = await snapshot(ignore);
      await processTask(task.id);
      const { status, note, detail } = await row(task.id);
      assert.equal(status, 1, `${note} ${detail}`);
      assert.notEqual(await snapshot(ignore), before);
      assert.ok(ai.requests.length >= replies.length);
      assert.ok(ai.requests.every(({ key }) => key === KEY));
    });

    for (const nth of replies.keys())
      for (const how of ['stopped', 'without access, in the database only'])
        test(`${taskType} ${how} during request ${nth + 1}: nothing is saved, and the status stays 3`, async () => {
          const task = await start();
          const reply = ai.reply;
          let release;
          if (nth === 0) release = ai.hold();
          else
            ai.reply = (...args) => {
              if (ai.requests.length === nth) release = ai.hold();
              return reply(...args);
            };
          const running = processTask(task.id);
          await ai.waitFor(nth + 1);
          const before = await snapshot(ignore);
          if (how === 'stopped') {
            await stop(task.id);
            await ai.closed(1);
          } else {
            await removeMember();
            release();
          }
          await running;
          await sleep(30);
          assert.equal(await snapshot(ignore), before);
          assert.equal(ai.requests.length, nth + 1);
          const { status, completedCount, note, detail } = await row(task.id);
          assert.deepEqual([status, completedCount], [3, completed]);
          assert.doesNotMatch(note + detail, /failed: [1-9]|Stopped/);
        });

    test(`${taskType} asks nothing when its row was made after access ended`, async () => {
      const task = await start();
      await removeMember();
      const before = await snapshot();
      await processTask(task.id);
      assert.deepEqual([await statusOf(task.id), ai.requests.length], [3, 0]);
      assert.equal(await snapshot(), before);
    });
  }

  test('what was saved before the stop stays', async () => {
    await seedFor('data-cleaning');
    const task = await makeTask({ taskType: 'data-cleaning' });
    ai.reply = () => {
      ai.hold(); // for the next one
      return 'clean';
    };
    const running = processTask(task.id);
    await ai.waitFor(2);
    await stop(task.id);
    await running;
    const contents = (await db.chunks.findMany()).map(({ content }) => content);
    assert.deepEqual(contents.filter(content => content === 'clean').length, 1);
    assert.deepEqual([await statusOf(task.id), (await row(task.id)).completedCount], [3, 1]);
  });

  test('a judge that is deleted in the database stops the evaluation at its next answer', async () => {
    await seedFor('model-evaluation');
    const task = await makeTask({ taskType: 'model-evaluation', ...TYPES['model-evaluation'].data });
    const release = ai.hold();
    const running = processTask(task.id);
    await ai.waitFor(1);
    await db.modelConfig.delete({ where: { id: 'm-2' } });
    release();
    await running;
    assert.deepEqual([await statusOf(task.id), ai.requests.length], [3, 1]);
    assert.equal(await db.evalResults.count(), 0);
  });

  test('a file task without a model splits its files', async () => {
    await seedFor('file-processing');
    const note = { fileList: [{ fileId: 'f' }], strategy: 'default', domainTreeAction: 'keep' };
    const data = { taskType: 'file-processing', modelConfigId: null, modelInfo: '{}', note: JSON.stringify(note) };
    const task = await makeTask(data);
    await processTask(task.id);
    assert.deepEqual([await statusOf(task.id), ai.requests.length], [1, 0]);
  });
});

test('a task waits until the thoughts of its last answer are improved, a direct order does not', async () => {
  await seedFor('answer-generation');
  await db.questions.delete({ where: { id: 'q2' } });
  const replies = ['<think>rough</think>answer', 'better'];
  const start = async () => {
    await db.datasets.deleteMany();
    await db.questions.updateMany({ data: { answered: false } });
    let i = 0;
    ai.reply = () => {
      if (i === 0) release = ai.hold();
      return replies[i++];
    };
    return makeTask({ taskType: 'answer-generation' });
  };
  let release;
  const thoughts = async () => (await db.datasets.findMany()).map(({ cot }) => cot);

  const first = await start();
  let running = processTask(first.id);
  await ai.waitFor(2);
  assert.equal(await statusOf(first.id), 0);
  release();
  await running;
  assert.deepEqual([await statusOf(first.id), await thoughts()], [1, ['better']]);

  // The answer was saved before the stop
  const second = await start();
  running = processTask(second.id);
  await ai.waitFor(4);
  await stop(second.id);
  await running;
  release();
  assert.deepEqual([await statusOf(second.id), await thoughts()], [3, ['rough']]);

  await start();
  await runForUser(person, () => generateDatasetForQuestion(projectId, 'q1', { model, language: 'en' }));
  assert.deepEqual(await thoughts(), ['rough']);
  release();
  for (let i = 0; i < 100 && (await thoughts())[0] === 'rough'; i++) await sleep(20);
  assert.deepEqual(await thoughts(), ['better']);
});

describe('deleting', () => {
  test('a model stops every running task that uses it, and no other', async () => {
    const uses = {
      main: {},
      judge: { modelConfigId: 'm-2', detail: JSON.stringify({ judgeModelConfigId: 'm' }) },
      blind: {
        modelConfigId: 'm-2',
        modelInfo: JSON.stringify({ modelA: { id: 'm-2', ...names }, modelB: { id: 'm', ...names } })
      },
      vision: { modelConfigId: null, modelInfo: '{}', note: JSON.stringify({ visionModelConfigId: 'm' }) },
      other: { modelConfigId: 'm-2', detail: JSON.stringify({ judgeModelConfigId: 'm-2' }) },
      done: { status: 1 }
    };
    for (const [id, data] of Object.entries(uses)) await makeTask({ id, ...data });
    ai.hold();
    const running = runTask({ id: 'main' }, () => new LLMClient(model).getResponse('x'));
    await ai.waitFor(1);
    await deleteModelConfigById('m');
    await assert.rejects(running, TaskStoppedError);
    await ai.closed(1);
    const statuses = {};
    for (const id of Object.keys(uses)) statuses[id] = await statusOf(id);
    assert.deepEqual(statuses, { main: 3, judge: 3, blind: 3, vision: 3, other: 0, done: 1 });
    assert.equal((await row('done')).modelConfigId, null);
    assert.equal(JSON.parse((await row('done')).modelInfo).modelName, 'mock');
    assert.equal(await statusOf('other'), 0);
  });

  test('a project cancels its requests', async () => {
    const task = await makeTask();
    ai.hold();
    const rejected = assert.rejects(runTask(task, askAll), TaskStoppedError);
    await ai.waitFor(2);
    assert.equal(await deleteProject(projectId), true);
    await rejected;
    await ai.closed(2);
    assert.equal(ai.requests.length, 2);
  });
});

test('a vote while a blind test is deleted leaves no result behind', async t => {
  process.env.INTERNAL_AUTH_SECRET = 'the secret';
  const { createSession } = await import('@/lib/auth/session');
  const { DELETE } = await import('@/app/api/projects/[projectId]/blind-test-tasks/[taskId]/route');
  const { POST } = await import('@/app/api/projects/[projectId]/blind-test-tasks/[taskId]/vote/route');
  const headers = { cookie: `easy_dataset_session=${await createSession('b')}` };
  await seed();
  const detail = JSON.stringify({ evalDatasetIds: ['e1', 'e2'], currentIndex: 0 });
  const task = await makeTask({ taskType: 'blind-test', totalCount: 2, detail });
  const params = { projectId, taskId: task.id };
  const vote = () => {
    const body = JSON.stringify({ vote: 'left', questionId: 'e1' });
    return POST(new Request('http://localhost/x', { method: 'POST', headers, body }), { params });
  };
  // The vote arrives right after the results are deleted
  let voted;
  const { deleteMany } = db.evalResults;
  t.after(() => (db.evalResults.deleteMany = deleteMany));
  db.evalResults.deleteMany = async args => {
    const deleted = await deleteMany(args);
    voted = await vote();
    return deleted;
  };
  const response = await DELETE(new Request('http://localhost/x', { method: 'DELETE', headers }), { params });
  assert.deepEqual([response.status, voted.status], [200, 404]);
  assert.equal(await db.evalResults.count(), 0);
});

test('a restart goes on only for people who may still use the project', async () => {
  await seedFor('answer-generation');
  await db.questions.delete({ where: { id: 'q2' } });
  await db.users.create({ data: { id: 'c', username: 'user-c', passwordHash: 'x', disabled: true } });
  await db.projectMembers.create({ data: { projectId, userId: 'c' } });
  const taskType = 'answer-generation';
  const makeOld = data => makeTask({ createAt: new Date(performance.timeOrigin - 1), ...data });
  await makeOld({ id: 'nobody', taskType, userId: null });
  await makeOld({ id: 'disabled', taskType, userId: 'c' });
  await makeOld({ id: 'stranger', taskType, userId: 'gone' });
  await makeOld({ id: 'lost', taskType, modelConfigId: null });
  await makeOld({ id: 'other', taskType: 'data-cleaning' });
  await makeOld({ id: 'stopped', taskType, status: 3 });
  await makeOld({ id: 'fine', taskType });
  // Nothing imports the recovery for a blind test, so somebody can go on with one before it runs
  await makeOld({ id: 'old test', taskType: 'blind-test' });
  await makeTask({ id: 'new test', taskType: 'blind-test' });
  ai.holdMidway();
  const read = async id => {
    const response = await runInTask(id, () => new LLMClient(model).chatStreamAPI('x'));
    return response.text();
  };
  const oldAnswer = read('old test');
  await ai.waitFor(1);
  const newAnswer = read('new test');
  await ai.waitFor(2);
  delete process.env.INITED;
  await recoverPendingTasks();
  for (let i = 0; i < 250 && (await db.task.count({ where: { status: 0 } })) > 1; i++) await sleep(20);
  const statuses = Object.fromEntries((await db.task.findMany()).map(({ id, status }) => [id, status]));
  const stopped = { nobody: 3, disabled: 3, stranger: 3, lost: 3, stopped: 3 };
  assert.deepEqual(statuses, { ...stopped, other: 2, fine: 1, 'old test': 2, 'new test': 0 });
  assert.equal(ai.requests.length, 4, 'an answer and its thoughts, for one task, and the tests');
  await ai.closed(1);
  assert.deepEqual([Boolean(ai.requests[0].closedAt), Boolean(ai.requests[1].closedAt)], [true, false]);
  await stop('new test');
  await Promise.allSettled([oldAnswer, newAnswer]);
});

describe('PDF files', () => {
  /** A PDF with one empty page */
  function pdf() {
    const objects = [
      '<</Type/Catalog/Pages 2 0 R>>',
      '<</Type/Pages/Kids[3 0 R]/Count 1>>',
      '<</Type/Page/Parent 2 0 R/MediaBox[0 0 90 90]>>'
    ];
    let text = '%PDF-1.4\n';
    const offsets = objects.map((object, i) => {
      const at = text.length;
      text += `${i + 1} 0 obj${object}endobj\n`;
      return `${String(at).padStart(10, '0')} 00000 n \n`;
    });
    const xref = `xref\n0 4\n0000000000 65535 f \n${offsets.join('')}`;
    return `${text}${xref}trailer<</Size 4/Root 1 0 R>>\nstartxref\n${text.length}\n%%EOF`;
  }
  const start = async (strategy, more) => {
    fs.writeFileSync(path.join(dir, 'local-db', projectId, 'files/doc.pdf'), pdf());
    const file = { projectId, fileExt: '.pdf', path: 'x', size: 1, md5: 'x' };
    await db.uploadFiles.create({ data: { ...file, id: 'pdf', fileName: 'doc.pdf' } });
    const note = { fileList: [{ fileId: 'pdf' }], strategy, domainTreeAction: 'keep', ...more };
    const data = { taskType: 'file-processing', modelConfigId: null, modelInfo: '{}', note: JSON.stringify(note) };
    return makeTask(data);
  };

  test('are converted with the model that the note names', async () => {
    const task = await start('vision', { visionModelConfigId: 'm-2' });
    ai.reply = () => '# Converted\n\ntext';
    await processTask(task.id);
    const { status, detail } = await row(task.id);
    assert.equal(status, 1, detail);
    assert.deepEqual([ai.requests[0].body.model, ai.requests[0].key], ['judge', KEY]);
    assert.match((await db.chunks.findFirst()).content, /Converted/);
  });

  test('are not split when their model is deleted during the conversion', async () => {
    const task = await start('vision', { visionModelConfigId: 'm-2' });
    const release = ai.hold();
    const running = processTask(task.id);
    await ai.waitFor(1);
    await deleteModelConfigById('m-2');
    release();
    await running;
    assert.deepEqual([await statusOf(task.id), await db.chunks.count()], [3, 0]);
  });

  test('that MinerU refuses do not show its token', async t => {
    await db.projectMembers.updateMany({ data: { minerUToken: 'mineru-secret' } });
    const logged = [];
    for (const level of ['log', 'error']) t.mock.method(console, level, (...args) => logged.push(args.join(' ')));
    t.mock.method(https, 'request', ({ headers }) => {
      throw new Error(`refused ${headers.Authorization}`);
    });
    const task = await start('mineru');
    await processTask(task.id);
    const { status, detail, note } = await row(task.id);
    assert.equal(status, 2);
    for (const text of [detail, logged.join()]) assert.match(text, /refused Bearer \*\*\*/);
    assert.doesNotMatch(detail + note + logged.join(), /mineru-secret/);
  });
});

test('no error, log or statistic has the key that an AI repeats', async t => {
  const logged = [];
  for (const level of ['log', 'info', 'warn', 'error'])
    t.mock.method(console, level, (...args) =>
      logged.push(args.map(arg => arg?.stack ?? JSON.stringify(arg)).join(' '))
    );
  const seen = [];
  const attempt = async (config, method) => {
    try {
      const answer = await runForUser(person, () => new LLMClient({ ...model, ...config })[method]('x'));
      if (method === 'chatStreamAPI') seen.push(await answer.text());
    } catch (error) {
      seen.push(`${error.stack} ${JSON.stringify(error)} ${JSON.stringify(Object.entries(error))} ${error.cause}`);
    }
  };
  const said = JSON.stringify({ error: { message: `Bad key ${KEY} or ${encodeURIComponent(KEY)}` } });
  const providers = ['openai', 'ollama', 'zhipu', 'openrouter', 'alibailian', 'minimax'];
  for (const providerId of providers)
    for (const method of ['getResponse', 'chatStreamAPI']) {
      // Before the answer, in place of the answer, and in the middle of it
      for (const reply of [
        { status: 401, text: said },
        { status: 200, text: `${KEY} is not JSON` },
        { parts: ['one'], breakOff: `data: ${said}\n\n${KEY}\n` }
      ]) {
        ai.reply = () => reply;
        await attempt({ providerId }, method);
      }
    }
  assert.ok(seen.some(text => text.includes('***')));

  // A stream that fails with an error that names the key
  t.mock.method(globalThis, 'fetch', async () => {
    const body = new ReadableStream({ pull: controller => controller.error(new Error(`lost ${KEY}`)) });
    return new Response(body);
  });
  for (const providerId of ['openai', 'ollama']) await attempt({ providerId }, 'chatStreamAPI');
  assert.match(seen.at(-1), /lost \*\*\*/);

  await sleep(200);
  const logs = JSON.stringify(await db.llmUsageLogs.findMany());
  assert.match(logs, /\*\*\*/);
  assert.ok(logged.some(text => text.includes('***')));
  for (const text of [...seen, ...logged, logs])
    for (const part of ['secret', encodeURIComponent(KEY)]) assert.ok(!text.includes(part), text);
});
