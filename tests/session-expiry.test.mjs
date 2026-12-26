import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import axios from 'axios';
import { loginTarget, watchSession } from '@/lib/auth/client';
import { removeStoredKeys } from '@/lib/store';

const origin = 'http://192.168.1.10:1717';
const at = address => new URL(address, origin);
const editing = at('/projects/p1/datasets?page=2&q=ก');
const expected = `/login?redirect=${encodeURIComponent(editing.pathname + editing.search)}`;

test('a 401 from the app leads to the login and remembers the page', () => {
  assert.equal(loginTarget({ status: 401, url: `${origin}/api/projects/p1` }, editing), expected);
  assert.equal(at(expected).searchParams.get('redirect'), '/projects/p1/datasets?page=2&q=%E0%B8%81');
  assert.equal(loginTarget({ status: 401, url: '/api/projects/p1' }, at('/')), '/login?redirect=%2F');
});

test('any other answer leaves the person on the page', () => {
  for (const status of [0, 200, 307, 400, 403, 404, 429, 500, 503])
    assert.equal(loginTarget({ status, url: `${origin}/api/projects` }, editing), null, String(status));
  for (const url of [
    `${origin}/api/auth/login`,
    'https://other.test/api/projects',
    `${origin}/imgs/x.png`,
    '',
    undefined
  ])
    assert.equal(loginTarget({ status: 401, url }, editing), null, url);
  for (const page of ['/login?redirect=%2F', '/setup'])
    assert.equal(loginTarget({ status: 401, url: `${origin}/api/projects` }, at(page)), null, page);
});

/** A browser window as far as watchSession knows it; every request gets a 401 */
function fakeWindow() {
  const visited = [];
  const listeners = new Set();
  const response = { status: 401, url: `${origin}/api/projects/p1`, ok: false };
  const location = { ...Object.fromEntries(['href', 'origin', 'pathname', 'search'].map(k => [k, editing[k]])) };
  location.replace = target => visited.push(target);
  location.reload = () => visited.push('reload');
  return {
    visited,
    listeners,
    response,
    location,
    fetch: async () => response,
    addEventListener: (name, listener) => listeners.add(listener),
    removeEventListener: (name, listener) => listeners.delete(listener)
  };
}

const viaAxios = client =>
  client.get('/api/projects/p1', {
    adapter: async config => {
      const request = { responseURL: `${origin}/api/projects/p1` };
      throw new axios.AxiosError('401', 'ERR_BAD_REQUEST', config, request, { status: 401, config, request });
    }
  });

test('callers still get their 401, and many failures lead to one redirect', async () => {
  const window = fakeWindow();
  const client = axios.create();
  const stop = watchSession(window, client);
  assert.equal(await window.fetch('/api/projects/p1', { method: 'PUT' }), window.response);
  await assert.rejects(viaAxios(client), error => error.response.status === 401);
  await Promise.all([window.fetch('/api/x'), window.fetch('/api/y'), viaAxios(client).catch(() => {})]);
  assert.deepEqual(window.visited, [expected]);
  stop();
});

test('axios alone leads to the login as well, and network errors do not', async () => {
  const window = fakeWindow();
  const client = axios.create();
  const stop = watchSession(window, client);
  await assert.rejects(
    client.get('/api/x', {
      adapter: async config => Promise.reject(new axios.AxiosError('Network Error', '', config))
    }),
    /Network Error/
  );
  assert.deepEqual(window.visited, []);
  await assert.rejects(viaAxios(client));
  assert.deepEqual(window.visited, [expected]);
  stop();
});

test('stopping restores everything, and starting twice as strict mode does leaves one watcher', async () => {
  const window = fakeWindow();
  const original = window.fetch;
  const client = axios.create();
  watchSession(window, client)();
  assert.equal(window.fetch, original);
  assert.equal(window.listeners.size, 0);
  await assert.rejects(viaAxios(client));
  assert.deepEqual(window.visited, []);

  const stop = watchSession(window, client);
  await window.fetch('/api/x');
  assert.deepEqual(window.visited, [expected]);
  stop();
  assert.equal(window.fetch, original);
});

test('a page that the browser kept from before a login or logout is loaded again', () => {
  const window = fakeWindow();
  const stop = watchSession(window, axios.create());
  const [show] = window.listeners;
  show({ persisted: false });
  assert.deepEqual(window.visited, []);
  show({ persisted: true });
  assert.deepEqual(window.visited, ['reload']);
  stop();
});

test('no route answers 401 by itself, which would log people out', () => {
  const folder = path.resolve('app/api');
  const routes = fs.readdirSync(folder, { recursive: true }).filter(file => /\.js$/.test(file));
  assert.ok(routes.length > 90);
  const own = routes.filter(file =>
    /status: *401|HttpError\(\s*401/.test(fs.readFileSync(path.join(folder, file), 'utf8'))
  );
  // The session watcher leaves the login route alone
  assert.deepEqual(own, [path.join('auth', 'login', 'route.js')]);
});

test('a provider that refuses the key does not look like an ended session', async t => {
  t.mock.method(console, 'error', () => {});
  const provider = http.createServer((req, res) => res.writeHead(401).end('{}')).listen(0, '127.0.0.1');
  t.after(() => provider.close());
  await once(provider, 'listening');
  const { POST } = await import('@/app/api/llm/fetch-models/route');
  const body = { endpoint: `http://127.0.0.1:${provider.address().port}/v1`, providerId: 'openai', apiKey: 'wrong' };
  const answer = await POST(new Request('http://127.0.0.1/', { method: 'POST', body: JSON.stringify(body) }));
  assert.deepEqual([answer.status, await answer.json()], [403, { error: 'Invalid API key' }]);
});

test('API keys that an earlier version left in the browser are removed, and nothing else', () => {
  const stored = new Map([
    ['modelConfigList', JSON.stringify([{ id: 'a', apiKey: 'KEY-1' }, { id: 'b' }])],
    ['selectedModelInfo', JSON.stringify({ id: 'a', modelName: 'm', apiKey: 'KEY-1' })],
    ['theme', 'dark']
  ]);
  const storage = {
    getItem: name => stored.get(name) ?? null,
    setItem: (name, value) => stored.set(name, value),
    removeItem: name => stored.delete(name)
  };
  removeStoredKeys(storage);
  assert.deepEqual(JSON.parse(stored.get('modelConfigList')), [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(JSON.parse(stored.get('selectedModelInfo')), { id: 'a', modelName: 'm' });
  assert.equal(stored.get('theme'), 'dark');

  stored.set('modelConfigList', '[{"apiKey":"KEY-1"');
  stored.delete('selectedModelInfo');
  removeStoredKeys(storage);
  assert.deepEqual([...stored.keys()], ['theme']);
});
