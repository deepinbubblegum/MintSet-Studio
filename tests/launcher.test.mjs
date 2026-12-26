import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

const require = createRequire(import.meta.url);
const { prepareEnv, stampRequest, startServer } = require('../server/launcher.cjs');

const nextPath = require.resolve('next');
const open = [];

beforeEach(() => {
  for (const name of ['TRUST_PROXY', 'ADMIN_USERNAME', 'ADMIN_PASSWORD']) delete process.env[name];
});

afterEach(() => {
  delete require.cache[nextPath];
  for (const item of open.splice(0)) {
    item.closeAllConnections?.();
    (item.close ?? item.destroy).call(item);
  }
});

async function checkPort(port) {
  return new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

const track = item => {
  open.push(item);
  return item;
};

const UPGRADE = ['Connection: Upgrade', 'Upgrade: websocket'];
const HOT_RELOAD = '/_next/webpack-hmr?page=/';

/** Sends raw header lines, so letter case and repetition reach the server as written */
function send(port, lines, url = '/page') {
  const socket = track(net.connect(port, '127.0.0.1'));
  socket.on('error', () => {});
  socket.write([`GET ${url} HTTP/1.1`, 'Host: x', ...lines, '', ''].join('\r\n'));
  return socket;
}

async function stampedHeaders(lines, trustProxy) {
  if (trustProxy) process.env.TRUST_PROXY = trustProxy;
  const server = track(http.createServer());
  server.listen(0);
  await once(server, 'listening');
  const request = once(server, 'request');
  send(server.address().port, lines);
  const [req] = await request;
  stampRequest(req);
  return [req.headers['x-client-ip'], req.headers['x-client-proto']];
}

/**
 * Puts a stand-in for Next where the launcher loads it. `answers` holds what the app's own routes
 * reply to the launcher, as [status, body]; by default an account exists.
 */
function fakeNext(app, answers = {}) {
  const seen = { calls: [] };
  const routes = { '/api/internal/auth-check': [200, { status: 'login' }], ...answers };
  const { getRequestHandler } = app;
  if (getRequestHandler)
    app.getRequestHandler = () => {
      const handle = getRequestHandler();
      return async (req, res) => {
        if (!routes[req.url]) return handle(req, res);
        const [status, answer] = routes[req.url];
        const body = JSON.parse((await req.toArray()).join(''));
        seen.calls.push({ url: req.url, method: req.method, secret: req.headers['x-internal-secret'], body });
        res.writeHead(status).end(JSON.stringify(answer));
      };
    };
  const next = options => {
    const { NODE_ENV, PORT, INTERNAL_AUTH_SECRET, SETUP_TOKEN } = process.env;
    Object.assign(seen, { options, env: { NODE_ENV, PORT, INTERNAL_AUTH_SECRET, SETUP_TOKEN } });
    return app;
  };
  require.cache[nextPath] = { id: nextPath, filename: nextPath, loaded: true, exports: next };
  return seen;
}

async function freePort() {
  const server = net.createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

test('prepareEnv replaces values from outside with fresh secrets', () => {
  Object.assign(process.env, { PORT: '1', INTERNAL_AUTH_SECRET: 'known', SETUP_TOKEN: 'known' });
  prepareEnv({ port: 4321 });
  const { PORT, INTERNAL_AUTH_SECRET: secret, SETUP_TOKEN: token } = process.env;
  assert.equal(PORT, '4321');
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.notEqual(secret, token);

  prepareEnv({ port: 4321 });
  assert.notEqual(process.env.INTERNAL_AUTH_SECRET, secret);
  assert.notEqual(process.env.SETUP_TOKEN, token);
});

test('client address headers from outside are overwritten', async () => {
  const forged = [
    'X-Client-IP: 6.6.6.6',
    'x-client-ip: 7.7.7.7',
    'X-CLIENT-PROTO: https',
    'x-client-proto: https',
    'X-Forwarded-For: 9.9.9.9, 10.0.0.5',
    'X-Forwarded-Proto: https'
  ];
  assert.deepEqual(await stampedHeaders(forged), ['127.0.0.1', 'http']);
  assert.deepEqual(await stampedHeaders(forged, 'true'), ['127.0.0.1', 'http'], 'only TRUST_PROXY=1 counts');
  assert.deepEqual(await stampedHeaders(forged, '1'), ['10.0.0.5', 'https']);
});

test('TRUST_PROXY=1 uses the rightmost valid values', async () => {
  const cases = [
    [['X-Forwarded-For: 9.9.9.9', 'x-forwarded-for: 10.0.0.5'], '10.0.0.5', 'http'],
    [['X-Forwarded-For: ::FFFF:1.2.3.4', 'X-Forwarded-Proto: http, HTTPS'], '1.2.3.4', 'https'],
    [['X-Forwarded-For: 2001:db8::1', 'X-Forwarded-Proto: https, http'], '2001:db8::1', 'http'],
    [['X-Forwarded-For: 9.9.9.9, unknown', 'X-Forwarded-Proto: https, ftp'], '127.0.0.1', 'http'],
    [['X-Forwarded-For: 9.9.9.9,', 'X-Forwarded-Proto: https,'], '127.0.0.1', 'http'],
    [[], '127.0.0.1', 'http']
  ];
  for (const [lines, ip, proto] of cases) assert.deepEqual(await stampedHeaders(lines, '1'), [ip, proto], lines.join());
});

test('a request whose client already left does not keep the forged address', () => {
  const req = { headers: { 'x-client-ip': '6.6.6.6', 'x-client-proto': 'https' }, socket: {} };
  stampRequest(req);
  assert.deepEqual(req.headers, { 'x-client-ip': '', 'x-client-proto': 'http' });
});

test('the header that makes Next skip middleware never gets through', () => {
  const req = { headers: { 'x-prerender-revalidate': 'the id in .next/prerender-manifest.json' }, socket: {} };
  stampRequest(req);
  assert.equal('x-prerender-revalidate' in req.headers, false);
});

test('startServer holds and stamps requests and upgrades until Next is ready', async () => {
  let finishPrepare;
  const upgrades = [];
  const app = {
    prepare: () => new Promise(resolve => (finishPrepare = resolve)),
    getRequestHandler: () => (req, res) => res.end(req.headers['x-client-ip']),
    upgradeHandler: (req, socket) => {
      upgrades.push(req.headers['x-client-ip']);
      socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n');
    }
  };
  const seen = fakeNext(app);
  process.env.NODE_ENV = 'test';
  process.env.INTERNAL_AUTH_SECRET = 'known';
  const port = await freePort();
  let started = false;
  const starting = startServer({ dev: true, port }).then(server => {
    started = true;
    return track(server);
  });
  while (!finishPrepare) await new Promise(resolve => setTimeout(resolve, 5));

  const page = fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-client-ip': '6.6.6.6' } });
  const socket = send(port, [...UPGRADE, 'X-Client-IP: 6.6.6.6'], HOT_RELOAD);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(started, false);
  assert.deepEqual(upgrades, []);
  finishPrepare();

  assert.ok((await starting).listening);
  assert.equal(await (await page).text(), '127.0.0.1');
  assert.match(String((await once(socket, 'data'))[0]), /^HTTP\/1\.1 101/);
  assert.deepEqual(upgrades, ['127.0.0.1']);
  assert.equal(app.didWebSocketSetup, true, 'Next would add a second upgrade listener');

  assert.equal(seen.env.NODE_ENV, 'development');
  assert.equal(seen.env.PORT, String(port));
  assert.match(seen.env.INTERNAL_AUTH_SECRET, /^[0-9a-f]{64}$/);
  assert.match(seen.env.SETUP_TOKEN, /^[0-9a-f]{64}$/);
  assert.equal(seen.options.dev, true);
  assert.equal('conf' in seen.options, false);
});

test('startServer tells Next which port was picked for port 0', async () => {
  const seen = fakeNext({ prepare: async () => {}, getRequestHandler: () => () => {}, upgradeHandler: () => {} });
  const { port } = track(await startServer({ dev: false, port: 0 })).address();
  assert.notEqual(port, 0);
  assert.equal(seen.env.PORT, String(port));
  assert.equal(seen.options.port, port);
});

test('startServer rejects on a busy or invalid port without loading Next', async () => {
  const seen = fakeNext({});
  const busy = track(http.createServer());
  busy.listen(0);
  await once(busy, 'listening');
  await assert.rejects(startServer({ dev: false, port: busy.address().port }), { code: 'EADDRINUSE' });
  await assert.rejects(startServer({ dev: false, port: NaN }), { code: 'ERR_SOCKET_BAD_PORT' });
  assert.deepEqual(seen, { calls: [] });
});

for (const address of ['127.0.0.1', '0.0.0.0'])
  test(`startServer refuses a port that another program holds on ${address}`, async () => {
    const seen = fakeNext({});
    const holder = track(http.createServer((req, res) => res.end('holder')));
    holder.listen(0, address);
    await once(holder, 'listening');
    const { port } = holder.address();
    await assert.rejects(startServer({ dev: false, port }), { code: 'EADDRINUSE' });
    assert.equal(await checkPort(port), true);
    assert.deepEqual(seen, { calls: [] });
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'holder');
  });

test('checkPort leaves a free port free', async () => {
  const port = await freePort();
  assert.equal(await checkPort(port), false);
  assert.equal(await checkPort(port), false);
});

test('startServer needs the upgrade handler of Next in development only', async () => {
  const app = { prepare: async () => {}, getRequestHandler: () => () => {} };
  fakeNext({ ...app });
  await assert.rejects(startServer({ dev: true, port: 0 }), /upgradeHandler/);
  fakeNext({ ...app });
  track(await startServer({ dev: false, port: 0 }));
});

for (const dev of [true, false])
  test(`an upgrade request cannot make the server connect elsewhere, ${dev ? 'in development' : 'in production'}`, async () => {
    let connections = 0;
    const target = track(net.createServer(() => connections++));
    target.listen(0, '127.0.0.1');
    await once(target, 'listening');
    const app = {
      prepare: async () => {},
      getRequestHandler: () => (req, res) => res.end('like any other request'),
      // As Next does (CVE-2026-44578)
      upgradeHandler: (req, socket) => socket.pipe(net.connect(target.address().port, '127.0.0.1')).pipe(socket)
    };
    fakeNext(app);
    const { port } = track(await startServer({ dev, port: 0 })).address();
    const elsewhere = `http://127.0.0.1:${target.address().port}`;
    for (const url of [`${elsewhere}/x`, `${elsewhere}${HOT_RELOAD}`, '/page', '/_next/other']) {
      const socket = send(port, [...UPGRADE, 'Connection: close'], url);
      const text = Buffer.concat(await socket.toArray()).toString();
      if (dev) assert.equal(text, '', url);
      else assert.match(text, /^HTTP\/1\.1 200[^]*like any other request/, url);
    }
    assert.equal(connections, 0);
    assert.equal(app.didWebSocketSetup, true, 'Next would add its own upgrade listener');
  });

test('a failing handler ends the request and is logged without headers', async t => {
  const log = t.mock.method(console, 'error', () => {});
  fakeNext({
    prepare: async () => {},
    getRequestHandler: () => async (req, res) => {
      if (req.url === '/started') {
        res.write('part');
        // Let the first part reach the client
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw Object.assign(new Error('boom'), { headers: req.headers });
    },
    upgradeHandler: async () => {
      throw new Error('boom');
    }
  });
  const { port } = track(await startServer({ dev: true, port: 0 })).address();
  const url = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(url, { headers: { cookie: 'private' } })).status, 500);
  await assert.rejects(fetch(`${url}/started`).then(res => res.text()));
  const socket = send(port, [...UPGRADE, 'Cookie: private'], HOT_RELOAD);
  await once(socket, 'close');
  const output = log.mock.calls.map(call => call.arguments.join(' ')).join();
  assert.equal(output.match(/Error: boom/g).length, 3);
  assert.doesNotMatch(output, /private/);
});

test('startServer frees the port when Next cannot start', async () => {
  fakeNext({ prepare: () => Promise.reject(new Error('no build')), getRequestHandler: () => () => {} });
  const port = await freePort();
  await assert.rejects(startServer({ dev: false, port }), /no build/);
  const again = track(http.createServer());
  again.listen(port);
  await once(again, 'listening');
});

/** An app that is ready at once and has nothing else to say */
const readyApp = () => ({
  prepare: async () => {},
  getRequestHandler: () => (req, res) => res.end(),
  upgradeHandler() {}
});
const setup = [200, { status: 'setup' }];
const output = log => log.mock.calls.map(call => call.arguments.join(' ')).join('\n');

test('the setup token is printed only while there is no account', async t => {
  const log = t.mock.method(console, 'log', () => {});
  let seen = fakeNext(readyApp());
  track(await startServer({ dev: false, port: 0 }));
  assert.equal(output(log), '');
  assert.deepEqual(seen.calls, [
    {
      url: '/api/internal/auth-check',
      method: 'POST',
      secret: process.env.INTERNAL_AUTH_SECRET,
      body: { path: '/', starting: true }
    }
  ]);

  seen = fakeNext(readyApp(), { '/api/internal/auth-check': setup });
  track(await startServer({ dev: false, port: 0 }));
  assert.match(output(log), new RegExp(process.env.SETUP_TOKEN));
  assert.ok(!output(log).includes(process.env.INTERNAL_AUTH_SECRET));
  assert.equal(seen.calls.length, 1);
});

test('ADMIN_USERNAME and ADMIN_PASSWORD create the first admin, and are ignored once an account exists', async t => {
  const log = t.mock.method(console, 'log', () => {});
  const answers = { '/api/internal/auth-check': setup, '/api/auth/setup': [201, {}] };
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'private password';
  let seen = fakeNext(readyApp(), answers);
  track(await startServer({ dev: false, port: 0 }));
  assert.equal(seen.calls[1].url, '/api/auth/setup');
  assert.deepEqual(seen.calls[1].body, {
    token: process.env.SETUP_TOKEN,
    username: 'admin',
    password: 'private password'
  });
  assert.doesNotMatch(output(log), /private/);
  assert.ok(!output(log).includes(process.env.SETUP_TOKEN));

  seen = fakeNext(readyApp(), { '/api/auth/setup': [500, {}] });
  track(await startServer({ dev: false, port: 0 }));
  assert.equal(seen.calls.length, 1);
});

test('a refused admin stops the start and frees the port', async () => {
  const port = await freePort();
  const answers = { '/api/internal/auth-check': setup, '/api/auth/setup': [400, { error: 'Too short' }] };
  for (const env of [{ ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'secret' }, { ADMIN_PASSWORD: 'secret' }]) {
    delete process.env.ADMIN_USERNAME;
    Object.assign(process.env, env);
    fakeNext(readyApp(), answers);
    await assert.rejects(startServer({ dev: false, port }), error => {
      assert.match(error.message, /ADMIN_USERNAME.*Too short/);
      assert.doesNotMatch(error.stack, /secret/);
      return true;
    });
  }
  assert.equal(await checkPort(port), false);
});

test('an app that cannot read its accounts does not start', async () => {
  fakeNext(readyApp(), { '/api/internal/auth-check': [500, {}] });
  await assert.rejects(startServer({ dev: false, port: 0 }), /accounts/);
});
