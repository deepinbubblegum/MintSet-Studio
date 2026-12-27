// Runs the real app on a throwaway database and folder, with an AI that only pretends.
// As a script (`npm run test:e2e [-- files]`) it builds the app once and then runs the e2e tests.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
const { hashPassword } = require('../../server/password.cjs');

export const root = path.resolve(import.meta.dirname, '../..');
export const PASSWORD = 'e2e test password';
const NEXT = path.join(root, 'node_modules/next/dist/bin/next');

const databaseUrl = dir => `file:${path.join(dir, 'e2e.sqlite').replaceAll('\\', '/')}`;
// The app runs in this folder, and on Windows Next finds its files only from the same drive
const sameDrive = path.parse(os.tmpdir()).root.toLowerCase() === path.parse(root).root.toLowerCase();
const tmp = sameDrive ? os.tmpdir() : path.join(root, 'node_modules/.cache');
const makeDir = () => {
  fs.mkdirSync(tmp, { recursive: true });
  return fs.mkdtempSync(path.join(tmp, 'easy-dataset-e2e-'));
};
const removeDir = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });

/** The environment of a child process: this one's, less whatever would change how the app behaves */
function cleanEnv(dir, extra) {
  const env = { ...process.env, DATABASE_URL: databaseUrl(dir), NEXT_TELEMETRY_DISABLED: '1' };
  for (const name of ['ADMIN_USERNAME', 'ADMIN_PASSWORD', 'TRUST_PROXY', 'COOKIE_SECURE', 'NODE_ENV', 'NODE_OPTIONS'])
    delete env[name];
  return { ...env, ...extra };
}

function run(args, options) {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', ...options });
  if (status !== 0) throw new Error(`${args.join(' ')} failed\n${stdout ?? ''}${stderr ?? ''}`);
}

function createDatabase(dir) {
  run([require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate'], { env: cleanEnv(dir) });
}

/** A PDF with empty pages, or with these words on the last one */
export function makePdf(pages = 1, words = '') {
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Kids[${Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ')}]/Count ${pages}>>`,
    ...Array(pages).fill('<</Type/Page/Parent 2 0 R/MediaBox[0 0 90 90]>>')
  ];
  if (words) {
    const draw = `BT /F1 2 Tf 9 50 Td (${words}) Tj ET`;
    const last = objects.length;
    objects[last - 1] = objects[last - 1].replace(
      /..$/,
      `/Contents ${last + 1} 0 R/Resources<</Font<</F1 ${last + 2} 0 R>>>>>>`
    );
    objects.push(`<</Length ${draw.length}>>stream\n${draw}\nendstream`);
    objects.push('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
  }
  let text = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const at = text.length;
    text += `${i + 1} 0 obj${object}endobj\n`;
    return `${String(at).padStart(10, '0')} 00000 n \n`;
  });
  const size = objects.length + 1;
  const xref = `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join('')}`;
  return `${text}${xref}trailer<</Size ${size}/Root 1 0 R>>\nstartxref\n${text.length}\n%%EOF`;
}

async function until(condition, what) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/**
 * An OpenAI-compatible chat server.
 * requests: one entry per call, { key, endpoint, path, body, at, closedAt }; closedAt is set only when the
 * caller hung up before the answer was complete.
 */
export async function startAi() {
  const requests = [];
  let gate = Promise.resolve();
  let midway = Promise.resolve();
  const ai = {
    requests,
    /**
     * What the AI says to a request; may be replaced, also by an async function. Instead of text it can give { status, text } to refuse the
     * request, { cutOff } for a text that ends at the maximum number of tokens, or { parts, breakOff } to stream the parts, then breakOff as it is, and then hang up
     */
    reply: () => 'mock answer',
    /** Keeps every answer back until the returned function is called */
    hold() {
      let release;
      gate = new Promise(resolve => (release = resolve));
      return release;
    },
    /** The same, for the part of a streamed answer that follows its first characters */
    holdMidway() {
      let release;
      midway = new Promise(resolve => (release = resolve));
      return release;
    },
    waitFor: count => until(() => requests.length >= count, `${count} AI requests`),
    closed: count => until(() => requests.filter(r => r.closedAt).length >= count, `${count} closed AI requests`)
  };

  const server = http.createServer(async (req, res) => {
    const body = JSON.parse((await req.toArray()).join('') || '{}');
    const key =
      req.headers.authorization?.replace(/^Bearer /, '') ??
      req.headers['x-api-key'] ??
      new URL(req.url, 'http://ai').searchParams.get('key') ??
      undefined;
    const entry = { key, endpoint: `http://${req.headers.host}`, path: req.url, body, at: Date.now() };
    requests.push(entry);
    res.on('close', () => {
      if (!res.writableFinished) entry.closedAt = Date.now();
    });
    await gate;
    if (res.destroyed) return;

    const content = await ai.reply(body, key);
    if (res.destroyed) return;
    if (content.status) return res.writeHead(content.status, { 'content-type': 'application/json' }).end(content.text);
    const base = { id: 'mock', created: 0, model: body.model };
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = data =>
        res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', ...data })}\n\n`);
      for (const part of content.parts ?? content.match(/.{1,5}/gs) ?? []) {
        send({ choices: [{ index: 0, delta: { role: 'assistant', content: part }, finish_reason: null }] });
        await midway;
      }
      if (content.breakOff) return res.write(content.breakOff, () => res.destroy());
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage });
      return res.end('data: [DONE]\n\n');
    }
    const message = { role: 'assistant', content: content.cutOff ?? content };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ...base,
        object: 'chat.completion',
        choices: [{ index: 0, message, finish_reason: 'cutOff' in Object(content) ? 'length' : 'stop' }],
        usage
      })
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  ai.url = `http://127.0.0.1:${server.address().port}/v1`;
  ai.stop = () => {
    server.close();
    server.closeAllConnections();
  };
  return ai;
}

/**
 * Sends a request exactly as written: unlike fetch, it leaves the path alone and allows any header.
 * @returns {Promise<{ status: number, headers: object, text: string, json: any }>} json is undefined for other content
 */
export async function send(baseUrl, method, requestPath, { headers = {}, json, body } = {}) {
  const { hostname, port } = new URL(baseUrl);
  const content = json === undefined ? body : JSON.stringify(json);
  const all = { ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...headers };
  // Node does not send the length of a DELETE request by itself
  if (content) all['content-length'] = Buffer.byteLength(content);
  const req = http.request({ hostname, port, method, path: requestPath, headers: all, agent: false });
  req.end(content);
  const [res] = await once(req, 'response');
  const text = Buffer.concat(await res.toArray()).toString();
  const isJson = res.headers['content-type']?.includes('application/json');
  return { status: res.statusCode, headers: res.headers, text, json: isJson && text ? JSON.parse(text) : undefined };
}

/** Waits until the app is ready; rejects with its output when it exits first */
async function untilReady(child, output) {
  await until(() => /is ready on|Ready in/.test(output()) || child.exitCode !== null, 'the app to start');
  if (child.exitCode !== null)
    throw Object.assign(new Error(`The app exited\n${output()}`), { exitCode: child.exitCode, output: output() });
}

function start(args, options) {
  const child = spawn(process.execPath, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', part => (text += part));
  const kill = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    await once(child, 'exit');
  };
  return { child, output: () => text, kill };
}

/**
 * Starts the app the way `npm start` does. Needs a build.
 * @param {{ dataDir?: string, admin?: boolean, env?: object }} options dataDir of an app that was stopped with
 *   { keep: true }; admin: false leaves the app without any account
 * @returns {Promise<{ baseUrl: string, dataDir: string, db: PrismaClient, ai: object, output: () => string,
 *   send: Function, login: Function, stop: Function }>}
 */
export async function startApp({ dataDir, admin = true, env = {} } = {}) {
  const dir = dataDir ?? makeDir();
  if (!dataDir) createDatabase(dir);
  const adminEnv = admin ? { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: PASSWORD } : {};
  const { child, output, kill } = start([path.join(root, 'scripts/start.cjs')], {
    cwd: dir,
    env: cleanEnv(dir, { PORT: '0', ...adminEnv, ...env })
  });
  try {
    await untilReady(child, output);
  } catch (error) {
    await kill();
    if (!dataDir) removeDir(dir);
    throw error;
  }

  const baseUrl = `http://127.0.0.1:${output().match(/is ready on http:\/\/localhost:(\d+)/)[1]}`;
  const db = new PrismaClient({ datasourceUrl: databaseUrl(dir) });
  const ai = await startAi();
  return {
    baseUrl,
    dataDir: dir,
    db,
    ai,
    output,
    send: (...args) => send(baseUrl, ...args),

    /**
     * Logs in, after creating the account when there is none with that name.
     * @returns {Promise<{ user: object, cookie: string, send: Function }>}
     */
    async login(name, { role = 'user' } = {}) {
      if (!(await db.users.findUnique({ where: { username: name } })))
        await db.users.create({ data: { username: name, passwordHash: await hashPassword(PASSWORD), role } });
      const answer = await send(baseUrl, 'POST', '/api/auth/login', { json: { username: name, password: PASSWORD } });
      if (answer.status !== 200) throw new Error(`Login as ${name} answered ${answer.status}: ${answer.text}`);
      const cookie = answer.headers['set-cookie'][0].split(';')[0];
      return {
        user: answer.json,
        cookie,
        send: (method, requestPath, options = {}) =>
          send(baseUrl, method, requestPath, { ...options, headers: { cookie, ...options.headers } })
      };
    },

    async stop({ keep = false } = {}) {
      await kill();
      ai.stop();
      await db.$disconnect();
      if (!keep) removeDir(dir);
    }
  };
}

/** Starts Next without the launcher, which nobody should do */
export async function startBareNext(port) {
  const dir = makeDir();
  const { child, output, kill } = start([NEXT, 'start', root, '-p', String(port)], { cwd: dir, env: cleanEnv(dir) });
  const stop = async () => {
    await kill();
    removeDir(dir);
  };
  try {
    await untilReady(child, output);
  } catch (error) {
    await stop();
    throw error;
  }
  return { baseUrl: `http://127.0.0.1:${port}`, output, stop };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = makeDir();
  try {
    createDatabase(dir);
    run([NEXT, 'build', root], { env: cleanEnv(dir), stdio: 'inherit' });
  } finally {
    removeDir(dir);
  }
  const files = process.argv.slice(2);
  if (files.length === 0) files.push('tests/e2e/*.e2e.mjs');
  const { status } = spawnSync(process.execPath, ['--import', './tests/hook.mjs', '--test', ...files], {
    cwd: root,
    stdio: 'inherit'
  });
  process.exitCode = status ?? 1;
}
