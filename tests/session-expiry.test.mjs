import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import axios from 'axios';
import { loginTarget, watchSession } from '@/lib/auth/client';
import { removeStoredModels } from '@/lib/store';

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
    async fetch() {
      return this.answer ?? response;
    },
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

test('models that an earlier version left in the browser are removed with their keys, and nothing else', () => {
  const stored = new Map([
    ['modelConfigList', '[{"id":"a","apiKey":"KEY-1"}]'],
    ['selectedModelInfo', '{"id":"a","apiKey":"KEY-1'],
    ['theme', 'dark']
  ]);
  removeStoredModels({ removeItem: name => stored.delete(name) });
  assert.deepEqual([...stored], [['theme', 'dark']]);
});

test('an error that the app explains reaches the screens in the language of the person', async () => {
  const window = fakeWindow();
  const client = axios.create();
  const stop = watchSession(window, client, error => (error === 'known' ? 'explained' : undefined));
  const viaFetch = async (status, body) => {
    window.answer = new Response(body, { status });
    const response = await window.fetch('/api/x');
    return [response.status, await response.text()];
  };
  const told = JSON.stringify({ code: 400, error: 'explained', message: 'explained' });
  assert.deepEqual(await viaFetch(400, '{"code":400,"error":"known"}'), [400, told]);
  for (const [status, body] of [
    [400, '{"error":"other"}'],
    [400, 'no json'],
    [400, 'null'],
    [200, '{"error":"known"}']
  ])
    assert.deepEqual(await viaFetch(status, body), [status, body]);

  const refuse = data => ({
    adapter: async config => {
      throw new axios.AxiosError('400', 'ERR_BAD_REQUEST', config, {}, { status: 400, data });
    }
  });
  const explained = ({ message, response }) => message === 'explained' && response.data.error === 'explained';
  await assert.rejects(client.get('/api/x', refuse({ error: 'known' })), explained);
  await assert.rejects(client.get('/api/x', refuse({ error: 'other' })), { message: '400' });
  assert.deepEqual(window.visited, []);
  stop();
});

/** What happens when a request on a page of project p1 gets an answer, and the project itself then answers projectStatus */
async function whenRefused({ status = 404, url = '/api/projects/p1/tasks/list', projectStatus = 404, page, via } = {}) {
  const window = fakeWindow();
  if (page) window.location.pathname = page;
  const asked = [];
  window.fetch = async address => {
    asked.push(address);
    const isProject = address === '/api/projects/p1';
    return { status: asked.length > 1 && isProject ? projectStatus : status, url: `${origin}${address}` };
  };
  const lost = [];
  const client = axios.create();
  const stop = watchSession(window, client, undefined, () => lost.push('lost'));
  if (via === 'axios') {
    const request = { responseURL: `${origin}${url}` };
    const adapter = async config => {
      asked.push(url);
      throw new axios.AxiosError('404', 'ERR_BAD_REQUEST', config, request, { status, config, request });
    };
    await assert.rejects(client.get(url, { adapter }));
  } else await Promise.all([window.fetch(url), window.fetch(url)]);
  await new Promise(resolve => setImmediate(resolve));
  stop();
  return { lost: lost.length, asked: asked.filter(address => address === '/api/projects/p1').length };
}

test('people whose open project is gone are told so once, and a missing item is not a missing project', async () => {
  assert.deepEqual(await whenRefused(), { lost: 1, asked: 1 });
  assert.deepEqual(await whenRefused({ via: 'axios' }), { lost: 1, asked: 1 });
  assert.deepEqual(await whenRefused({ projectStatus: 200 }), { lost: 0, asked: 1 });
  assert.deepEqual(await whenRefused({ projectStatus: 503 }), { lost: 0, asked: 1 });
  for (const options of [
    { status: 403 },
    { status: 500 },
    { page: '/' },
    { page: '/projects/p10/tasks' },
    { url: '/api/projects/p2/model-config' },
    { url: '/api/users' }
  ])
    assert.deepEqual(await whenRefused(options), { lost: 0, asked: 0 }, JSON.stringify(options));
});
