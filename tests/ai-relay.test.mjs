import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { makePdf, startAi } from './e2e/harness.mjs';

// A throwaway database and folder, never the real ones in prisma/ and local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-relay-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });
process.chdir(dir);
process.env.INITED = 'true';

const { db } = await import('@/lib/db/index');
const { withAiRelay } = await import('@/lib/services/ai-relay');
const { processTask } = await import('@/lib/services/tasks/index');
const { abortTasks, stopTasks, TaskStoppedError } = await import('@/lib/services/task-context');

const KEY = "sk-secret$&+key/1='";
const files = path.join(dir, 'local-db/p/files');
let ai;

beforeEach(async () => {
  ai?.stop();
  ai = await startAi();
  ai.reply = () => '# Page\n\ntext';
  await db.projects.deleteMany();
  await db.users.deleteMany();
  for (const id of ['a', 'b']) await db.users.create({ data: { id, username: `user-${id}`, passwordHash: 'x' } });
  await db.projects.create({ data: { id: 'p', name: 'p', description: '', ownerId: 'a' } });
  await db.projectMembers.create({ data: { projectId: 'p', userId: 'b' } });
  fs.rmSync(files, { recursive: true, force: true });
  fs.mkdirSync(files, { recursive: true });
  fs.mkdirSync(path.join(files, '../toc'), { recursive: true });
  fs.writeFileSync(path.join(files, 'doc.pdf'), makePdf(6));
  fs.writeFileSync(path.join(files, '../task-config.json'), JSON.stringify({ visionConcurrencyLimit: 1 }));
  const file = { projectId: 'p', fileExt: '.pdf', path: 'x', size: 1, md5: 'x' };
  await db.uploadFiles.create({ data: { ...file, id: 'pdf', fileName: 'doc.pdf' } });
});
after(async () => {
  ai.stop();
  await db.$disconnect();
  process.chdir(os.tmpdir());
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Sends a request without a client that would clean the path. Every one is a POST */
async function send(baseUrl, { path: target, headers = {}, body = '{}' } = {}) {
  const { hostname, port, pathname, search } = new URL(baseUrl);
  const options = { hostname, port, path: target ?? pathname + search, method: 'POST', headers, agent: false };
  const req = http.request(options);
  req.end(body);
  const [res] = await once(req, 'response');
  return { status: res.statusCode, text: Buffer.concat(await res.toArray()).toString(), headers: res.headers };
}
const bearer = token => ({ authorization: `Bearer ${token}` });
/** Runs fn with a relay to the pretend AI that is always allowed, unless `more` says otherwise */
const relay = (fn, more) =>
  withAiRelay(
    { endpoint: ai.url, apiKey: KEY, check: async () => {}, signal: new AbortController().signal, ...more },
    fn
  );
/** Another AI, whose every answer the test writes itself */
async function startProvider(t, handler) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

describe('the relay', () => {
  test('needs its token, whichever way it comes, and puts the key in its place', async () => {
    await relay(async ({ baseUrl, token }) => {
      assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
      for (const headers of [{}, bearer('x'), bearer(KEY), { 'x-api-key': 'x' }, { authorization: token }])
        assert.equal((await send(baseUrl, { headers })).status, 403);
      assert.equal((await send(`${baseUrl}?key=x`)).status, 403);
      assert.equal(ai.requests.length, 0);

      await send(baseUrl, { headers: bearer(token) });
      await send(baseUrl, { headers: { 'x-api-key': token } });
      await send(`${baseUrl}?alt=json&key=${token}`);
    });
    assert.deepEqual(
      ai.requests.map(({ key }) => key),
      [KEY, KEY, KEY]
    );
    assert.match(ai.requests[2].path, /^\/v1\?alt=json&key=sk-secret%24%26/);
  });

  test('reaches nothing but its endpoint', async t => {
    const other = await startAi();
    t.after(other.stop);
    await relay(
      async ({ baseUrl, token }) => {
        const host = new URL(other.url).host;
        for (const target of [
          `http://${host}/v1`,
          `//${host}/v1`,
          '/',
          '/v2',
          '/v10',
          '/v1/../admin',
          '/v1/%2e%2e/admin',
          '/v1/..\\admin',
          '/v1/..%2fadmin',
          '/v1/..%5cadmin',
          '/v1/%2e%2e%2Fadmin',
          '/\\v1'
        ])
          assert.equal((await send(baseUrl, { path: target, headers: bearer(token) })).status, 403, target);
        assert.deepEqual([ai.requests.length, other.requests.length], [0, 0]);
        for (const target of ['/v1?version=2', '/v1/', '/v1/chat/completions'])
          assert.equal((await send(baseUrl, { path: target, headers: bearer(token) })).status, 200, target);
        assert.deepEqual(
          ai.requests.map(({ path }) => path),
          ['/v1?version=2', '/v1/', '/v1/chat/completions']
        );
      },
      { endpoint: `${ai.url}?version=2` }
    );
  });

  test('sends large pictures on, reads answers in pieces, and follows no redirect', async t => {
    const seen = [];
    const endpoint = await startProvider(t, async (req, res) => {
      seen.push({ size: Buffer.concat(await req.toArray()).length, headers: req.headers });
      if (req.url === '/away') return res.writeHead(307, { location: ai.url }).end();
      res.writeHead(200, { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' });
      const said = gzipSync(`data: one\n\ndata: ${KEY}\n\n`);
      res.write(said.subarray(0, 15));
      setTimeout(() => res.end(said.subarray(15)), 50);
    });
    await relay(
      async ({ baseUrl, token }) => {
        const body = Buffer.alloc(30 * 1024 * 1024, 'a');
        const answer = await send(baseUrl, { headers: { ...bearer(token), 'x-more': 'yes' }, body });
        assert.deepEqual([answer.status, answer.text], [200, 'data: one\n\ndata: ***\n\n']);
        assert.equal(answer.headers['content-type'], 'text/event-stream');
        assert.equal((await send(baseUrl, { path: '/away', headers: bearer(token) })).status, 307);
      },
      { endpoint }
    );
    const [{ size, headers }] = seen;
    assert.deepEqual([size, headers['x-more'], headers.host], [30 * 1024 * 1024, 'yes', new URL(endpoint).host]);
    assert.deepEqual([seen.length, ai.requests.length], [2, 0]);
  });

  test('leaves an answer as it is when the key is a dummy, and never an error', async () => {
    const said = JSON.stringify({ text: 'Run the test server 10 times', key: KEY });
    const ask = (apiKey, status) => {
      ai.reply = () => ({ status, text: said });
      return relay(async ({ baseUrl, token }) => (await send(baseUrl, { headers: bearer(token) })).text, { apiKey });
    };
    for (const key of ['test', '1', '0', '1234567']) assert.equal(await ask(key, 200), said, key);
    for (const status of [302, 401, 500]) assert.match(await ask('test', status), /Run the \*\*\* server/);
    for (const status of [200, 401]) assert.match(await ask(KEY, status), /"key":"\*\*\*"/);
    assert.match(await ask('server 1', 200), /Run the test \*\*\*0 times/, 'eight characters are enough');
  });

  test('fails when it could not check a request, and sends no other', async () => {
    let broken = true;
    const check = async () => {
      if (!broken) return;
      broken = false;
      throw new Error('the database is busy');
    };
    const asking = relay(
      async ({ baseUrl, token }) => {
        for (let i = 0; i < 2; i++) assert.equal((await send(baseUrl, { headers: bearer(token) })).status, 502);
        return 'as if nothing happened';
      },
      { check }
    );
    await assert.rejects(asking, /the database is busy/);
    assert.equal(ai.requests.length, 0);
  });

  test('is gone after success and after an error', async () => {
    const seen = [];
    const answer = await relay(async ({ baseUrl }) => {
      seen.push(baseUrl);
      return 'done';
    });
    assert.equal(answer, 'done');
    const failing = relay(async ({ baseUrl }) => {
      seen.push(baseUrl);
      throw new Error('broken');
    });
    await assert.rejects(failing, /broken/);
    assert.equal(seen.length, 2);
    for (const baseUrl of seen) await assert.rejects(send(baseUrl), { code: 'ECONNREFUSED' });
  });

  test('checks before and after a request, and a stop cancels the one on its way', async () => {
    const stopped = async () => {
      throw new TaskStoppedError();
    };
    let allowed = 0;
    const once = async () => {
      if (allowed-- <= 0) await stopped();
    };
    const controller = new AbortController();
    const ask = more =>
      relay(async ({ baseUrl, token }) => {
        const { status, text } = await send(baseUrl, { headers: bearer(token) });
        assert.doesNotMatch(text, /Page/);
        throw new Error(`answered ${status}`);
      }, more);
    await assert.rejects(ask({ check: stopped }), TaskStoppedError);
    assert.equal(ai.requests.length, 0);
    allowed = 1;
    await assert.rejects(ask({ check: once }), TaskStoppedError);
    assert.equal(ai.requests.length, 1);

    ai.hold();
    const running = assert.rejects(ask({ signal: controller.signal }), TaskStoppedError);
    await ai.waitFor(2);
    controller.abort();
    await running;
    await ai.closed(1);
  });
});

describe('a PDF file that is converted by a model', () => {
  const start = async (modelId = 'mock', data = {}) => {
    const names = { modelId, modelName: modelId, providerId: 'openai', providerName: 'p' };
    const settings = { type: 'vision', temperature: 0.5, maxTokens: 9, topP: 0.4, topK: 0, status: 1 };
    await db.modelConfig.create({
      data: { ...names, ...settings, id: 'm', projectId: 'p', userId: 'b', endpoint: ai.url, apiKey: KEY, ...data }
    });
    const note = {
      fileList: [{ fileId: 'pdf' }],
      strategy: 'vision',
      visionModelConfigId: 'm',
      domainTreeAction: 'keep'
    };
    const more = { taskType: 'file-processing', modelInfo: '{}', language: 'en', note: JSON.stringify(note) };
    return db.task.create({ data: { projectId: 'p', userId: 'b', status: 0, ...more } });
  };
  const statusOf = async ({ id }) => (await db.task.findUnique({ where: { id } })).status;
  const converted = () => fs.existsSync(path.join(files, 'doc.md'));

  for (const modelId of ['mock', 'claude-x', 'gemini-x', 'doubao-x'])
    test(`asks for six pages and the headings with the real key (${modelId})`, async () => {
      const task = await start(modelId);
      // Each kind of client reads its own form of answer
      const text = '# Page\n\ntext';
      const said = { content: [{ text }], candidates: [{ content: { parts: [{ text }] } }] };
      if (/claude|gemini/.test(modelId)) ai.reply = () => ({ status: 200, text: JSON.stringify(said) });
      await processTask(task.id);
      assert.equal(await statusOf(task), 1);
      assert.equal(ai.requests.length, 7);
      assert.ok(ai.requests.every(({ key }) => key === KEY));
      assert.equal(fs.readFileSync(path.join(files, 'doc.md'), 'utf8').match(/# Page/g).length, 6);
    });

  test('is not done when a page could not be checked', async t => {
    const task = await start();
    const { findUnique } = db.projects;
    t.after(() => (db.projects.findUnique = findUnique));
    ai.reply = () => {
      // The check after the answer to the second page
      if (ai.requests.length === 2)
        db.projects.findUnique = async () => {
          db.projects.findUnique = findUnique;
          throw new Error('the database is busy');
        };
      return '# Page';
    };
    await processTask(task.id);
    const { status, detail } = await db.task.findUnique({ where: { id: task.id } });
    assert.deepEqual([status, ai.requests.length, converted()], [2, 2, false]);
    assert.match(detail, /the database is busy/);
  });

  test('keeps what a page says about the dummy key of a local AI', async () => {
    const task = await start('mock', { apiKey: 'test' });
    ai.reply = () => 'Run the test server';
    await processTask(task.id);
    assert.match(fs.readFileSync(path.join(files, 'doc.md'), 'utf8'), /Run the test server/);
  });

  const stops = {
    'the stop button': async ({ id }) => abortTasks(await db.$transaction(tx => stopTasks(tx, { id }))),
    'the end of access in the database only': () => db.projectMembers.deleteMany()
  };
  for (const [how, stop] of Object.entries(stops))
    for (const [when, count] of [
      ['at the second page', 2],
      ['at the headings', 7]
    ])
      test(`${how} ${when}: no further request, and no file`, async () => {
        const task = await start();
        let release;
        ai.reply = async () => {
          if (ai.requests.length === count) await new Promise(resolve => (release = resolve));
          return '# Page';
        };
        const running = processTask(task.id);
        await ai.waitFor(count);
        await stop(task);
        if (how === 'the stop button') await ai.closed(1);
        release();
        await running;
        assert.deepEqual([await statusOf(task), ai.requests.length], [3, count]);
        assert.deepEqual([converted(), await db.chunks.count()], [false, 0]);
      });

  test('does not get the key into the log or the task, whatever the AI says', async t => {
    const logged = [];
    for (const level of ['log', 'warn', 'error'])
      t.mock.method(console, level, (...args) => logged.push(args.map(arg => arg?.stack ?? String(arg)).join(' ')));
    const message = `Bad key ${KEY} ${encodeURIComponent(KEY)}`;
    const answers = [
      { status: 401, text: JSON.stringify({ error: { message } }) },
      { status: 200, text: JSON.stringify({ error: { message } }) },
      { status: 200, text: `not JSON: ${message}` },
      message
    ];
    let details = '';
    for (const answer of answers) {
      ai.reply = () => answer;
      const task = await start();
      await processTask(task.id);
      details += JSON.stringify(await db.task.findUnique({ where: { id: task.id } }));
      await db.modelConfig.deleteMany();
    }
    // Nobody listens there
    const refused = await start('gemini-x', { endpoint: 'http://127.0.0.1:1/v1' });
    await processTask(refused.id);
    assert.match(logged.join('\n'), /ECONNREFUSED/);
    assert.ok(logged.filter(text => text.includes('Bad key ***')).length >= answers.length);
    for (const text of [...logged, details]) assert.doesNotMatch(text, /sk-secret/);
  });
});
