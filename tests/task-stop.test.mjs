import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { makePdf, startAi } from './e2e/harness.mjs';

const AdmZip = createRequire(import.meta.url)('adm-zip');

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
      const answer = runInTask(id, () => new LLMClient({ ...model, providerId }).chatStreamAPI('x'));
      const errors = [];
      const { mock } = t.mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
      await ai.waitFor(count + 1);
      // Ollama has another format than this AI, so its answer is stopped before any text of it came
      if (providerId === 'openai') await answer;
      await stop(id);
      await answer.then(
        response => response.text(),
        error => assert.ok(error instanceof TaskStoppedError, String(error))
      );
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
  autopilot: {
    replies: ['{"questionOk":true,"correct":true,"supported":true,"complete":true,"reason":""}'],
    data: { note: JSON.stringify({ judgeIds: ['m-2'], maxCalls: 100 }) }
  },
  'multi-turn-generation': { replies: ['{"content":"c"}', '{"question":"q"}', '{"content":"c"}'] },
  // The type is chosen at random, and one of these fits every type
  'eval-generation': {
    replies: Array(2).fill(
      '[{"question":"q","options":["x","y"],"correctAnswer":"A"},{"question":"q","correctAnswer":"✅"}]'
    )
  },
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
  if (['dataset-evaluation', 'autopilot'].includes(taskType))
    for (const id of ['d1', 'd2'])
      await db.datasets.create({
        data: {
          id,
          projectId,
          // Not copies of each other: the autopilot rejects a copy without a request
          question: id,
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

  test('a project cancels what people ask for directly, and only there', async () => {
    const signals = [{ userId: 'a', projectId }, person, { ...person, projectId: 'other' }].map(who =>
      runForUser(who, currentSignal)
    );
    ai.hold();
    const rejected = assert.rejects(
      runForUser(person, () => new LLMClient(model).getResponse('x')),
      TaskStoppedError
    );
    await ai.waitFor(1);
    assert.equal(await deleteProject(projectId), true);
    assert.deepEqual(
      signals.map(({ aborted }) => aborted),
      [true, true, false]
    );
    await rejected;
    await ai.closed(1);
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
  assert.match((await db.task.findUnique({ where: { id: 'other' } })).note, /restarted/);
  assert.equal(ai.requests.length, 4, 'an answer and its thoughts, for one task, and the tests');
  await ai.closed(1);
  assert.deepEqual([Boolean(ai.requests[0].closedAt), Boolean(ai.requests[1].closedAt)], [true, false]);
  await stop('new test');
  await Promise.allSettled([oldAnswer, newAnswer]);
});

describe('PDF files', () => {
  const start = async (strategy, more) => {
    fs.writeFileSync(path.join(dir, 'local-db', projectId, 'files/doc.pdf'), makePdf());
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

  /**
   * MinerU as far as the app uses it. Requests for the step in `held` get the first half of an answer only,
   * those for `silent` none at all, and `broken` hangs up in place of an answer.
   * With `states`, the service names these one after the other, the last one again and again
   */
  async function startMinerU(t, { held, silent, broken, states = ['done'] } = {}) {
    const zip = new AdmZip();
    zip.addFile('full.md', Buffer.from('# From MinerU\n\ntext'));
    const service = { asked: [], tokens: [], closed: 0, uploaded: '' };
    const server = http
      .createServer(async (req, res) => {
        const step = req.url.match(/file-urls|upload|results|zip|file_parse/)[0];
        service.asked.push(step);
        service.tokens.push(req.headers.authorization);
        res.on('close', () => (service.closed += res.writableFinished ? 0 : 1));
        const body = Buffer.concat(await req.toArray().catch(() => [])).toString();
        if (step === 'upload' || step === 'file_parse') service.uploaded = body;
        if (step === silent) return;
        if (step === broken) return req.socket.destroy();
        const state = step === 'results' && states.length > 1 ? states.shift() : states[0];
        const url = `http://127.0.0.1:${server.address().port}`;
        const answers = {
          'file-urls': { code: 0, data: { batch_id: 'batch', file_urls: [`${url}/upload`] } },
          upload: {},
          results: { code: 0, data: { extract_result: [{ state, full_zip_url: `${url}/zip` }] } },
          file_parse: { results: { doc: { md_content: '# From MinerU\n\ntext' } } }
        };
        const answer = step === 'zip' ? zip.toBuffer() : Buffer.from(JSON.stringify(answers[step]));
        res.writeHead(200, { 'content-length': answer.length });
        if (step === held) res.write(answer.subarray(0, answer.length / 2));
        else res.end(answer);
      })
      .listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    const { port } = server.address();
    // The address of the real service is fixed in the code. Nothing of this test may reach it
    t.mock.method(https, 'request', ({ hostname, ...options }, onAnswer) => {
      assert.equal(hostname, 'mineru.net');
      return http.request({ ...options, hostname: '127.0.0.1', port }, onAnswer);
    });
    await db.projectMembers.update({
      where: { projectId_userId: { projectId, userId: 'b' } },
      data: { minerUToken: 'token-of-b' }
    });
    const file = path.join(dir, 'local-db', projectId, 'task-config.json');
    const config = { ...JSON.parse(fs.readFileSync(file)), minerULocalUrl: `http://127.0.0.1:${port}` };
    fs.writeFileSync(file, JSON.stringify(config));
    return service;
  }
  const isAsked = async (service, step) => {
    for (let i = 0; i < 200 && !service.asked.includes(step); i++) await sleep(10);
    assert.ok(service.asked.includes(step), step);
    await sleep(50); // the first half of the answer arrives
  };
  const convertedFile = () => path.join(dir, 'local-db', projectId, 'files/doc.md');

  test('are converted by MinerU with the token of the person who started the task', async t => {
    const service = await startMinerU(t, { states: ['running', 'done'] });
    const task = await start('mineru');
    await processTask(task.id);
    const { status, detail } = await row(task.id);
    assert.equal(status, 1, detail);
    assert.deepEqual(service.asked, ['file-urls', 'upload', 'results', 'results', 'zip']);
    assert.deepEqual(service.tokens, [
      ...['Bearer token-of-b', undefined],
      ...Array(2).fill('Bearer token-of-b'),
      undefined
    ]);
    assert.equal(service.uploaded, makePdf());
    assert.match((await db.chunks.findFirst()).content, /From MinerU/);
  });

  test('are converted by a MinerU on this computer', async t => {
    const service = await startMinerU(t);
    const task = await start('mineru-local');
    await processTask(task.id);
    assert.equal(await statusOf(task.id), 1);
    assert.deepEqual(service.asked, ['file_parse']);
    assert.ok(service.uploaded.includes(makePdf()));
    assert.match((await db.chunks.findFirst()).content, /From MinerU/);
  });

  for (const [strategy, step] of [
    ['mineru', 'file-urls'],
    ['mineru', 'upload'],
    ['mineru', 'results'],
    ['mineru', 'zip'],
    ['mineru-local', 'file_parse']
  ])
    for (const [moment, mode] of [
      ['in the middle of', 'held'],
      ['before the answer to', 'silent']
    ])
      test(`${strategy} stops ${moment} "${step}", and leaves what was there`, { timeout: 10_000 }, async t => {
        const service = await startMinerU(t, { [mode]: step });
        const task = await start(strategy);
        fs.writeFileSync(convertedFile(), 'converted before');
        const running = processTask(task.id);
        await isAsked(service, step);
        const { length } = service.asked;
        const from = Date.now();
        await stop(task.id);
        await running;
        assert.ok(Date.now() - from < 1000);
        for (let i = 0; i < 100 && service.closed === 0; i++) await sleep(10);
        assert.deepEqual([service.closed, service.asked.length], [1, length]);
        assert.deepEqual([await statusOf(task.id), await db.chunks.count()], [3, 0]);
        assert.equal(fs.readFileSync(convertedFile(), 'utf8'), 'converted before');
        // Windows refuses this while the upload still reads it
        fs.rmSync(path.join(dir, 'local-db', projectId, 'files/doc.pdf'));
      });

  for (const [strategy, broken] of [
    ['mineru', 'upload'],
    ['mineru-local', 'file_parse']
  ])
    test(`${strategy} fails when the service hangs up after "${broken}"`, { timeout: 10_000 }, async t => {
      await startMinerU(t, { broken });
      const task = await start(strategy);
      await processTask(task.id);
      assert.equal(await statusOf(task.id), 2);
    });

  test('MinerU has an hour to go on, and then the task fails', { timeout: 20_000 }, async t => {
    const service = await startMinerU(t, { states: ['running'] });
    const task = await start('mineru');
    const running = processTask(task.id);
    await isAsked(service, 'results');
    const { now } = Date;
    t.mock.method(Date, 'now', () => now() + 61 * 60 * 1000);
    await running;
    const { status, detail } = await row(task.id);
    assert.equal(status, 2);
    assert.match(detail, /no progress for an hour/);
    assert.equal(service.asked.filter(step => step === 'results').length, 2);
  });

  test('MinerU is not asked again after a stop between two questions, or after access ended', async t => {
    const service = await startMinerU(t, { states: ['running'] });
    let task = await start('mineru');
    let running = processTask(task.id);
    await isAsked(service, 'results');
    const from = Date.now();
    await stop(task.id);
    await running;
    assert.ok(Date.now() - from < 1000, 'the pause ends too');

    await db.uploadFiles.deleteMany();
    service.asked.length = 0;
    task = await start('mineru');
    running = processTask(task.id);
    await isAsked(service, 'results');
    await removeMember();
    await running;
    assert.deepEqual(service.asked, ['file-urls', 'upload', 'results']);
    assert.deepEqual([await statusOf(task.id), await db.chunks.count()], [3, 0]);
  });
});

describe('distillation', () => {
  /** Answers in place of the app. The request with the number `refused` gets 409, and nothing else says "stop" */
  async function startApp(t, refused) {
    const asked = [];
    const tags = ['one', 'two'].map(id => ({ id, label: id, parentId: null }));
    const questions = ['q1', 'q2'].map(id => ({ id, label: 'other', answered: false }));
    const answers = {
      'GET /distill/tags/all': () => (asked.length < 3 ? [] : tags),
      'POST /distill/tags': () => tags,
      'GET /questions/tree': () => questions,
      'POST /distill/questions': () => [{}]
    };
    const server = http
      .createServer(async (req, res) => {
        const part = `${req.method} ${req.url.replace(`/api/projects/${projectId}`, '').replace(/\?.*/, '')}`;
        const { 'x-internal-secret': secret, 'x-internal-task': id } = req.headers;
        asked.push({ part, secret, id, body: (await req.toArray()).join('') });
        const status = asked.length === refused ? 409 : 200;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(status === 200 ? (answers[part]?.() ?? {}) : { error: 'x' }));
      })
      .listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    const before = { ...process.env };
    process.env.PORT = server.address().port;
    process.env.INTERNAL_AUTH_SECRET = 'the internal secret';
    // Nobody listens there
    process.env.HTTP_PROXY = process.env.http_proxy = 'http://127.0.0.1:1';
    t.after(() => {
      for (const name of ['PORT', 'INTERNAL_AUTH_SECRET', 'HTTP_PROXY', 'http_proxy'])
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
    });
    return asked;
  }
  const note = {
    topic: 't',
    levels: 1,
    tagsPerLevel: 2,
    questionsPerTag: 1,
    datasetType: 'both',
    estimatedQuestions: 2
  };
  const start = () => {
    const file = path.join(dir, 'local-db', projectId, 'task-config.json');
    const config = { multiTurnScenario: 's', multiTurnRoleA: 'a', multiTurnRoleB: 'b', multiTurnRounds: 1 };
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...config }));
    return makeTask({ taskType: 'data-distillation', note: JSON.stringify(note) });
  };

  test('names the task to the app and the model by its id, and does not use a proxy', async t => {
    const asked = await startApp(t);
    const task = await start();
    await processTask(task.id);
    const { status, detail } = await row(task.id);
    assert.equal(status, 1, detail);
    assert.equal(asked.length, 14);
    assert.equal(new Set(asked.map(({ part }) => part)).size, 7);
    for (const { part, secret, id, body } of asked) {
      assert.deepEqual([secret, id], ['the internal secret', task.id]);
      if (part.startsWith('POST')) assert.equal(JSON.parse(body).modelConfigId, 'm');
      assert.ok(!body.includes('secret') && !body.includes(ai.url));
    }
  });

  test('ends at the first request that the app refuses with 409, and asks nothing more', async t => {
    for (let refused = 1; refused <= 14; refused++) {
      const asked = await startApp(t, refused);
      const task = await start();
      await processTask(task.id);
      assert.equal(asked.length, refused, asked.at(-1).part);
      const { status, note, detail } = await row(task.id);
      // Whoever refused has set the status. Here nobody did
      assert.equal(status, 0);
      assert.doesNotMatch(note + detail, /[Ff]ailed|Stopped/);
    }
  });

  test('does not show the secret when the app cannot be reached', async t => {
    const logged = [];
    for (const level of ['log', 'warn', 'error'])
      t.mock.method(console, level, (...args) => logged.push(args.map(arg => arg?.stack ?? String(arg)).join(' ')));
    await startApp(t);
    process.env.PORT = 1;
    const task = await start();
    await processTask(task.id);
    const { status, note, detail } = await row(task.id);
    assert.equal(status, 2);
    assert.match(logged.join(), /ECONNREFUSED/);
    assert.doesNotMatch(logged.join() + note + detail, /internal secret/);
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
