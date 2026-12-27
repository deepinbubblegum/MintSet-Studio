import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { loginTarget } from '@/lib/auth/client';
import { safeRedirect } from '@/lib/auth/validation';
import { PASSWORD, root, send, startApp, startBareNext } from './harness.mjs';

const apiRoot = path.join(root, 'app/api');
/** Every handler in app/api as [method, path], with `ids` in place of the dynamic segments */
const handlers = ids =>
  fs
    .readdirSync(apiRoot, { recursive: true })
    .filter(file => path.basename(file) === 'route.js')
    .flatMap(file => {
      const source = fs.readFileSync(path.join(apiRoot, file), 'utf8');
      const route = path.dirname(file).replaceAll('\\', '/');
      const url = `/api/${route.replace(/\[(\w+)\]/g, (_, name) => ids[name] ?? 'any')}`;
      return [...source.matchAll(/^export (?:async function|const) (GET|POST|PUT|PATCH|DELETE)\b/gm)].map(match => [
        match[1],
        url
      ]);
    });

const previewId = JSON.parse(fs.readFileSync(path.join(root, '.next/prerender-manifest.json'), 'utf8')).preview
  .previewModeId;
const sessionOf = answer => answer.headers['set-cookie']?.[0].match(/^easy_dataset_session=([^;]+)/)?.[1];

describe('an app with accounts', () => {
  let app, a, b, c, admin;
  const project = 'Pa_1-x';
  // TRUST_PROXY lets each test come from an address of its own
  const from = ip => ({ 'x-forwarded-for': ip });
  const logIn = (username, password, headers) =>
    app.send('POST', '/api/auth/login', { json: { username, password }, headers });

  before(async () => {
    app = await startApp({ env: { TRUST_PROXY: '1' } });
    [a, b, c, admin] = await Promise.all(['user-a', 'user-b', 'user-c', 'admin'].map(name => app.login(name)));
    const data = { id: project, name: 'Private name', description: '', ownerId: a.user.id };
    await app.db.projects.create({ data });
    for (const { user } of [a, b])
      await app.db.projectMembers.create({ data: { projectId: project, userId: user.id } });
  });
  after(() => app?.stop());

  test('the admin from the environment works, and nothing secret was printed', async () => {
    assert.equal(admin.user.role, 'admin');
    assert.doesNotMatch(app.output(), /setup token/i);
    assert.ok(!app.output().includes(PASSWORD));
  });

  test('without a session, every API handler answers 401', async () => {
    const all = handlers({ projectId: project });
    assert.ok(all.length > 95, `found ${all.length}`);
    const open = ['/api/auth/login', '/api/auth/setup', '/api/internal/auth-check'];
    for (const [method, url] of all.filter(([, url]) => !open.includes(url))) {
      const { status, json } = await app.send(method, url);
      assert.deepEqual([status, json], [401, { error: 'Not logged in' }], `${method} ${url}`);
    }
  });

  test('without a session, pages lead to the login and back', async () => {
    for (const [url, back] of [
      ['/', '/'],
      ['/monitoring', '/monitoring'],
      [`/projects/${project}/datasets?page=2&q=ก`, `/projects/${project}/datasets?page=2&q=%E0%B8%81`],
      ['/no/such.png', '/no/such.png'],
      ['/imgs', '/imgs']
    ]) {
      const { status, headers } = await app.send('GET', encodeURI(url));
      assert.equal(status, 307, url);
      assert.equal(headers.location, `/login?redirect=${encodeURIComponent(back)}`);
    }
  });

  test('redirects stay on the address the visitor used', async () => {
    for (const headers of [
      { host: '192.168.1.10:1717' },
      { host: '192.168.1.10:1717', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.test' }
    ])
      assert.equal((await app.send('GET', '/', { headers })).headers.location, '/login?redirect=%2F');
  });

  test('only the listed files are public', async () => {
    const [chunk] = fs.readdirSync(path.join(root, '.next/static/chunks')).filter(file => file.endsWith('.js'));
    for (const url of ['/imgs/logo.ico', `/_next/static/chunks/${chunk}`])
      assert.equal((await app.send('GET', url)).status, 200, url);
    assert.equal((await app.send('GET', '/login')).status, 200);
    // Nothing to show there, but no login either
    assert.notEqual((await app.send('GET', '/favicon.ico')).status, 307);
  });

  test('the image optimizer is off, also for public images', async () => {
    const url = `/_next/image?url=${encodeURIComponent('/imgs/logo.png')}&w=640&q=75`;
    for (const [headers, expected] of [
      [{}, 307],
      [{ 'next-action': 'a'.repeat(40) }, 403],
      [{ cookie: a.cookie }, 404]
    ]) {
      const { status, headers: answer } = await app.send('GET', url, { headers });
      assert.equal(status, expected);
      assert.doesNotMatch(answer['content-type'] ?? '', /image/);
    }
  });

  test('an upgrade request is handled like any other, and the server connects nowhere', async () => {
    let connections = 0;
    const target = net.createServer(() => connections++).listen(0, '127.0.0.1');
    await once(target, 'listening');
    try {
      for (const url of [
        `http://127.0.0.1:${target.address().port}/x`,
        'http://localhost/x',
        '/',
        '/_next/webpack-hmr'
      ])
        for (const upgrade of ['websocket', 'h2c']) {
          const { status } = await app.send('GET', url, { headers: { connection: 'Upgrade', upgrade } });
          assert.ok([307, 308, 404].includes(status), `${url}: ${status}`);
        }
    } finally {
      target.close();
    }
    assert.equal(connections, 0);
    assert.doesNotMatch(app.output(), /Failed to proxy/);
  });

  test('a project opens for its owner and members only, and others cannot tell that it exists', async () => {
    for (const person of [a, b]) {
      assert.equal((await person.send('GET', `/api/projects/${project}`)).json.name, 'Private name');
      assert.equal((await person.send('GET', `/projects/${project}/tasks`)).status, 200);
    }
    const all = handlers({ projectId: project }).filter(([, url]) => url.startsWith(`/api/projects/${project}`));
    assert.ok(all.length > 80, `found ${all.length}`);
    for (const person of [c, admin]) {
      for (const [method, url] of all) {
        const { status, json } = await person.send(method, url);
        assert.deepEqual([status, json], [404, { error: 'Not found' }], `${method} ${url}`);
      }
      const pages = [];
      // An address that Next takes for another server's would be fetched instead of shown
      const headers = { host: '192.168.1.10:1717', 'x-forwarded-proto': 'https' };
      for (const id of [project, 'x'.repeat(project.length)]) {
        const proxied = await person.send('GET', `/projects/${id}/tasks`, { headers });
        assert.equal(proxied.status, 404);
        assert.match(proxied.headers['content-type'], /html/);
        const page = await person.send('GET', `/projects/${id}/tasks`);
        assert.equal(page.status, 404);
        assert.equal(page.headers.location, undefined);
        assert.match(page.headers['content-type'], /html/);
        assert.doesNotMatch(page.text, /Private name/);
        pages.push(page.text.replaceAll(id, 'ID'));
      }
      assert.equal(pages[0], pages[1]);
    }
    assert.ok(await app.db.projects.findUnique({ where: { id: project } }));
  });

  test('unusual spellings of a path do not get around the check', async () => {
    const id = project;
    for (const url of [
      `/api/projects/%50a_1-x`,
      `/%61pi/projects/${id}`,
      `/api%2Fprojects%2F${id}`,
      `/api/projects%2F${id}`,
      `/api/projects/x%2F..%2F${id}`,
      `/api/projects/x/../${id}`,
      `/api/projects/x/%2e%2e/${id}`,
      `/imgs/../api/projects/${id}`,
      `/imgs/%2e%2e/api/projects/${id}`,
      `/imgs/..%2Fapi%2Fprojects%2F${id}`,
      `/imgs/..%5Capi%5Cprojects%5C${id}`,
      `/_next/static/../../api/projects/${id}`,
      `/_next/static/..%2F..%2Fapi%2Fprojects%2F${id}`,
      `/login/../api/projects/${id}`,
      `/api/auth/login/../../projects/${id}`,
      `/api/projects/migrate/../${id}`,
      `/api/projects/${id}/../migrate/../${id}`,
      `//api//projects//${id}`,
      `/\\api/projects/${id}`,
      `/api/projects/${id}/`,
      `/api/projects/${id}.rsc`,
      `/api/projects/${id}.json`,
      `/API/projects/${id}`,
      `/api/projects/${id};x=1`,
      `/api/projects/${id}?nxtPprojectId=x`,
      `/api/projects/missing?nxtPprojectId=${id}&projectId=${id}`,
      `/api/projects/[projectId]?nxtPprojectId=${id}&projectId=${id}`,
      `/api/projects/${id}?__nextDataReq=1`,
      `/_next/data/${fs.readFileSync(path.join(root, '.next/BUILD_ID'), 'utf8')}/api/projects/${id}.json`,
      `/_next/data/x/api/projects/${id}.json`,
      `/_next/image?url=${encodeURIComponent(`/api/projects/${id}`)}&w=640&q=75`,
      `http://localhost/api/projects/${id}`,
      `/api/projects/${id}/%zz`,
      `/projects/${id}`,
      `/projects/${id}.rsc`,
      `/projects/${id}/tasks.rsc`,
      `/projects/${id}/tasks.prefetch.rsc`,
      `/projects/${id}/tasks.segments/_tree.segment.rsc`,
      `/projects/${id}/tasks?_rsc=x`,
      `/%70rojects/${id}`
    ])
      for (const cookie of ['', c.cookie, admin.cookie]) {
        const { status, headers, text } = await app.send('GET', url, { headers: { cookie } });
        assert.ok(status >= 300, `${url} answered ${status}`);
        assert.doesNotMatch(text, /Private name/, url);
        if (cookie) assert.doesNotMatch(headers.location ?? '', /login/, url);
      }
    // The spelling alone does not lock anyone out either
    assert.equal((await b.send('GET', `/api/projects/%50a_1-x`)).status, 200);
  });

  test('having one project does not open another through it', async () => {
    const own = 'Pc_1-x';
    await app.db.projects.create({ data: { id: own, name: 'Own name', description: '', ownerId: c.user.id } });
    await app.db.projectMembers.create({ data: { projectId: own, userId: c.user.id } });
    const query = `nxtPprojectId=${project}&projectId=${project}`;
    for (const url of [`/api/projects/${own}`, `/api/projects/${own}?${query}`])
      assert.equal((await c.send('GET', url)).json.name, 'Own name', url);
    const page = await c.send('GET', `/projects/${own}/tasks?${query}`);
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /Private name/);

    for (const url of [
      `/api/projects/${own}/../${project}`,
      `/api/projects/${own}/%2e%2e/${project}`,
      `/api/projects/${own}/..%2F${project}`,
      `/api/projects/${own}%2F..%2F${project}`,
      `/api/projects/${own}/..%5C${project}`,
      `/projects/${own}/../${project}/tasks`
    ]) {
      const { status, text } = await c.send('GET', url);
      assert.equal(status, 404, url);
      assert.doesNotMatch(text, /Private name/, url);
    }
  });

  test('forged headers change nothing', async () => {
    const attempts = [
      { 'x-middleware-subrequest': 'middleware' },
      { 'x-middleware-subrequest': Array(6).fill('middleware').join(':') },
      { 'x-middleware-subrequest': Array(6).fill('src/middleware').join(':') },
      { 'x-prerender-revalidate': previewId },
      { 'X-Prerender-Revalidate': previewId, 'x-prerender-revalidate-if-generated': '1' },
      { 'x-middleware-next': '1' },
      { 'x-matched-path': '/api/auth/login', 'x-invoke-path': '/api/auth/login' },
      { 'x-original-url': '/login', 'x-rewrite-url': '/login' },
      { 'x-nextjs-data': '1' },
      { rsc: '1' },
      { rsc: '1', 'next-router-prefetch': '1', 'next-router-segment-prefetch': '/_tree' },
      { 'x-user-id': a.user.id, 'x-role': 'admin', 'x-client-ip': '127.0.0.1' },
      { 'x-internal-secret': '', 'x-internal-task': 'any' },
      { host: '127.0.0.1' }
    ];
    for (const headers of attempts) {
      const outside = await app.send('GET', `/api/projects/${project}`, { headers });
      assert.equal(outside.status, 401, JSON.stringify(headers));
      const outsider = await c.send('GET', `/api/projects/${project}`, { headers });
      assert.equal(outsider.status, 404, JSON.stringify(headers));
    }
    const me = await c.send('GET', '/api/auth/me', { headers: { 'x-user-id': a.user.id, 'x-role': 'admin' } });
    assert.deepEqual(me.json, { id: c.user.id, username: 'user-c', role: 'user' });
  });

  test('the internal route does not exist for outsiders', async () => {
    for (const cookie of ['', admin.cookie])
      for (const secret of [undefined, '', 'x'.repeat(64), 'undefined']) {
        const headers = { cookie, ...(secret === undefined ? {} : { 'x-internal-secret': secret }) };
        const answer = await app.send('POST', '/api/internal/auth-check', { headers, json: { path: '/' } });
        assert.deepEqual([answer.status, answer.json], [404, { error: 'Not found' }]);
      }
    // No method and no spelling gives it away
    for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'PROPFIND', 'POST'])
      for (const url of ['/api/internal/auth-check', '/api/internal/auth%2Dcheck', '/api/%69nternal/auth-check'])
        for (const client of [app, admin])
          assert.equal((await client.send(method, url)).status, 404, `${method} ${url}`);
    // A secret alone opens nothing else
    assert.equal((await app.send('GET', '/api/projects', { headers: { 'x-internal-secret': 'x' } })).status, 401);
  });

  test('the build has no server actions', () => {
    const file = path.join(root, '.next/server/server-reference-manifest.json');
    const { node, edge } = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual([node, edge], [{}, {}]);
  });

  const addModel = async (person, apiKey) => {
    const model = { providerId: 'openai', endpoint: app.ai.url, apiKey, modelId: 'mock', modelName: 'mock' };
    const answer = await person.send('POST', `/api/projects/${project}/model-config`, { json: model });
    assert.equal(answer.status, 200, answer.text);
    return answer.json.id;
  };

  test('requests from other sites and server actions are refused', async () => {
    const json = { modelConfigId: await addModel(a, 'KEY-A'), messages: [{ role: 'user', content: 'hi' }] };
    for (const site of ['cross-site', 'same-site'])
      for (const url of [`/api/projects/${project}/playground/chat`, `/%61pi/projects/${project}/playground/chat`]) {
        const answer = await a.send('POST', url, { json, headers: { 'sec-fetch-site': site } });
        assert.equal(answer.status, 403, `${site} ${url}`);
      }
    assert.equal(app.ai.requests.length, 0);
    // Following a link to a page is fine
    assert.equal((await a.send('GET', '/monitoring', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 200);

    for (const url of ['/', '/login', '/api/auth/login', `/projects/${project}`])
      assert.equal((await a.send('POST', url, { headers: { 'next-action': 'a'.repeat(40) }, body: '[]' })).status, 403);
  });

  test('a member reaches the AI, plain and streaming', async () => {
    const json = { modelConfigId: await addModel(b, 'KEY-B'), messages: [{ role: 'user', content: 'hello there' }] };
    const plain = await b.send('POST', `/api/projects/${project}/playground/chat`, { json });
    assert.match(plain.json.response, /mock answer/);
    const stream = await b.send('POST', `/api/projects/${project}/playground/chat/stream`, { json });
    assert.equal(stream.status, 200);
    assert.match(stream.text, /mock/);
    assert.deepEqual(
      app.ai.requests.map(r => [r.key, r.path, Boolean(r.body.stream), r.closedAt]),
      [
        ['KEY-B', '/v1/chat/completions', false, undefined],
        ['KEY-B', '/v1/chat/completions', true, undefined]
      ]
    );
    assert.equal(`${app.ai.requests[0].endpoint}/v1`, app.ai.url);
    assert.equal(app.ai.requests[0].body.messages.at(-1).content, 'hello there');
  });

  test('the pretend AI notices a caller that hangs up', async () => {
    const count = app.ai.requests.length;
    const release = app.ai.hold();
    const controller = new AbortController();
    const call = fetch(`${app.ai.url}/chat/completions`, {
      method: 'POST',
      body: '{"model":"m"}',
      signal: controller.signal
    });
    await app.ai.waitFor(count + 1);
    controller.abort();
    await assert.rejects(call, { name: 'AbortError' });
    await app.ai.closed(1);
    release();
    assert.ok(app.ai.requests.at(-1).closedAt >= app.ai.requests.at(-1).at);
  });

  test('a large upload arrives complete', async () => {
    const body = Buffer.alloc(40 * 1024 * 1024, 'a line of text\n');
    const headers = { 'x-file-name': 'large.md', 'content-type': 'application/octet-stream' };
    assert.equal((await c.send('POST', `/api/projects/${project}/files`, { headers, body })).status, 404);
    assert.equal((await b.send('POST', `/api/projects/${project}/files`, { headers, body })).status, 200);
    const saved = fs.readFileSync(path.join(app.dataDir, 'local-db', project, 'files/large.md'));
    assert.ok(saved.equals(body));
  });

  test('of two slow uploads with the same name the second is refused, and nobody is told where files are', async () => {
    const upload = async letter => {
      const headers = { cookie: b.cookie, 'x-file-name': 'both.md', 'content-type': 'application/octet-stream' };
      const req = http.request(`${app.baseUrl}/api/projects/${project}/files`, { method: 'POST', headers });
      req.write(letter);
      // Both are under way before either is complete
      setTimeout(() => req.end(letter), 1000);
      const [res] = await once(req, 'response');
      return { letter, status: res.statusCode, text: Buffer.concat(await res.toArray()).toString() };
    };
    const answers = await Promise.all([upload('A'), upload('B')]);
    assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
    const { letter, text } = answers.find(({ status }) => status === 200);
    const saved = path.join(app.dataDir, 'local-db', project, 'files/both.md');
    assert.equal(fs.readFileSync(saved, 'utf8'), letter + letter);
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['fileId', 'fileName', 'message']);
  });

  test('logging in and out', async () => {
    const answer = await logIn(' User-B ', PASSWORD);
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.json, { id: b.user.id, username: 'user-b', role: 'user' });
    const attributes = '; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800';
    const token = sessionOf(answer);
    assert.equal(answer.headers['set-cookie'][0], `easy_dataset_session=${token}${attributes}`);
    const https = await logIn('user-b', PASSWORD, { 'x-forwarded-proto': 'https' });
    assert.equal(https.headers['set-cookie'][0], `easy_dataset_session=${sessionOf(https)}${attributes}; Secure`);

    const headers = { cookie: `easy_dataset_session=${token}` };
    assert.equal((await app.send('GET', '/api/auth/me', { headers })).json.username, 'user-b');
    const out = await app.send('POST', '/api/auth/logout', { headers });
    assert.equal(out.status, 200);
    assert.match(out.headers['set-cookie'][0], /^easy_dataset_session=; .*Max-Age=0/);
    assert.equal((await app.send('GET', '/api/auth/me', { headers })).status, 401);
    assert.equal((await b.send('GET', '/api/auth/me')).status, 200, 'other browsers stay logged in');
  });

  test('a failed login does not say why', async () => {
    const closed = await app.login('closed');
    await app.db.users.update({ where: { username: 'closed' }, data: { disabled: true } });
    assert.equal((await closed.send('GET', '/api/auth/me')).status, 401);
    const answers = await Promise.all(
      [
        ['user-a', 'not the password'],
        ['nobody', PASSWORD],
        ['closed', PASSWORD],
        ['x', PASSWORD],
        ['user-a', 'short'],
        ['user-a', 'x'.repeat(100_000)],
        [{ not: 'x' }, PASSWORD],
        ['user-a', { not: 'x' }]
      ].map(([name, password], i) => logIn(name, password, from(`10.1.0.${i}`)))
    );
    for (const { status, json, headers } of answers) {
      assert.deepEqual([status, json], [401, { error: 'Wrong username or password' }]);
      assert.equal(headers['set-cookie'], undefined);
    }
    for (const body of ['', 'null', '[]', '{"username":'])
      assert.equal((await app.send('POST', '/api/auth/login', { body, headers: from('10.1.1.1') })).status, 401);
  });

  test('five wrong passwords block that name from that address only, also when sent at once', async () => {
    const wrong = await Promise.all(
      Array.from({ length: 20 }, () => logIn('user-a', 'wrong password', from('10.2.0.1')))
    );
    assert.equal(wrong.filter(({ status }) => status === 401).length, 5);
    assert.equal(wrong.filter(({ status }) => status === 429).length, 15);
    assert.equal((await logIn('USER-A', PASSWORD, from('10.2.0.1'))).status, 429);
    // Only the entry that the trusted proxy added counts
    assert.equal((await logIn('user-a', PASSWORD, from('9.9.9.9, 10.2.0.1'))).status, 429);
    assert.equal((await logIn('user-a', PASSWORD, from('10.2.0.2'))).status, 200);
    assert.equal((await logIn('user-b', PASSWORD, from('10.2.0.1'))).status, 200);
  });

  test('one address gets 50 failures in all, and logging in between them does not reset that', async () => {
    const headers = from('10.3.0.1');
    for (let i = 0; i < 50; i++) {
      if (i % 10 === 0) assert.equal((await logIn('user-b', PASSWORD, headers)).status, 200);
      assert.equal((await logIn(`guess-${i}`, 'short', headers)).status, 401, `failure ${i}`);
    }
    assert.equal((await logIn('user-b', PASSWORD, headers)).status, 429);
    assert.equal((await logIn('user-b', PASSWORD, from('10.3.0.2'))).status, 200);
  });

  test('changing the password keeps this browser and logs out the others', async () => {
    const here = await app.login('changing');
    const there = await app.login('changing');
    const change = (currentPassword, newPassword, headers) =>
      here.send('POST', '/api/auth/password', { json: { currentPassword, newPassword }, headers });
    const next = ' another password ';

    for (const [current, wanted, status] of [
      ['not the password', next, 403],
      ['x'.repeat(100_000), next, 403],
      [undefined, next, 403],
      [PASSWORD, 'short', 400],
      [PASSWORD, 'x'.repeat(129), 400]
    ])
      assert.equal((await change(current, wanted)).status, status);
    assert.equal((await there.send('GET', '/api/auth/me')).status, 200);

    const changed = await change(PASSWORD, next);
    assert.equal(changed.status, 200);
    assert.equal((await there.send('GET', '/api/auth/me')).status, 401);
    assert.equal((await here.send('GET', '/api/auth/me')).status, 401, 'the old token is replaced as well');
    here.cookie = changed.headers['set-cookie'][0].split(';')[0];
    const me = await app.send('GET', '/api/auth/me', { headers: { cookie: here.cookie } });
    assert.equal(me.json.username, 'changing');
    assert.equal((await logIn('changing', PASSWORD, from('10.4.0.1'))).status, 401);
    assert.equal((await logIn('changing', next, from('10.4.0.1'))).status, 200);

    // It counts attempts like the login does
    const headers = { cookie: here.cookie, ...from('10.4.0.2') };
    const json = { currentPassword: 'not the password', newPassword: next };
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await app.send('POST', '/api/auth/password', { json, headers })).status);
    assert.deepEqual(statuses, [403, 403, 403, 403, 403, 429]);
    assert.equal((await logIn('changing', next, from('10.4.0.2'))).status, 429);
  });

  test('an expired session is refused and removed at the next login', async () => {
    const old = await app.login('expiring');
    await app.db.sessions.updateMany({ where: { userId: old.user.id }, data: { expiresAt: new Date(0) } });
    assert.equal((await old.send('GET', '/api/auth/me')).status, 401);
    await app.login('user-b');
    assert.equal(await app.db.sessions.count({ where: { userId: old.user.id } }), 0);
  });

  test('a session that ends while editing leads to the login and back to the same page', async () => {
    const person = await app.login('user-a');
    const page = `/projects/${project}/settings?tab=1`;
    const save = client => client.send('PUT', `/api/projects/${project}`, { json: { name: 'Edited' } });
    assert.equal((await person.send('GET', page)).status, 200);
    await app.db.sessions.deleteMany({ where: { userId: a.user.id } });

    const refused = await save(person);
    assert.equal(refused.status, 401);
    assert.equal((await app.db.projects.findUnique({ where: { id: project } })).name, 'Private name');
    const target = loginTarget({ status: refused.status, url: '/api/projects' }, new URL(page, app.baseUrl));
    const login = await app.send('GET', target);
    assert.equal(login.status, 200);
    assert.match(login.headers['content-type'], /html/);

    a = await app.login('user-a');
    const back = safeRedirect(new URL(target, app.baseUrl).searchParams.get('redirect'));
    assert.equal(back, page);
    assert.equal((await a.send('GET', back)).status, 200);
  });

  test('the setup is closed', async () => {
    assert.equal((await app.send('GET', '/setup')).headers.location, '/');
    const json = { token: 'x'.repeat(64), username: 'intruder', password: PASSWORD };
    assert.equal((await app.send('POST', '/api/auth/setup', { json, headers: from('10.5.0.1') })).status, 403);
    assert.equal(await app.db.users.findUnique({ where: { username: 'intruder' } }), null);
  });

  test('when the accounts cannot be read, nothing opens, not even the setup', async () => {
    await app.db.$executeRawUnsafe('ALTER TABLE Users RENAME TO Gone');
    try {
      for (const cookie of ['', a.cookie])
        for (const url of ['/', '/setup', '/login', `/projects/${project}`, '/api/projects']) {
          const { status, json } = await app.send('GET', url, { headers: { cookie } });
          assert.deepEqual([status, json], [503, { error: 'Could not check access' }], url);
        }
    } finally {
      await app.db.$executeRawUnsafe('ALTER TABLE Gone RENAME TO Users');
    }
    assert.equal((await a.send('GET', '/api/auth/me')).status, 200);
  });
});

test('first start: the setup token from the log creates one admin, who owns what was there', async () => {
  const app = await startApp({ admin: false });
  let kept = false;
  try {
    await app.db.projects.create({ data: { id: 'old', name: 'old', description: '' } });
    const [, token] = app.output().match(/setup token: ([0-9a-f]{64})/);
    for (const url of ['/', '/login', '/projects/old', '/monitoring?x=1'])
      assert.equal((await app.send('GET', url)).headers.location, '/setup', url);
    assert.equal((await app.send('GET', '/setup')).status, 200);
    assert.equal((await app.send('GET', '/api/projects')).status, 401);

    // TRUST_PROXY is off, so claiming another address does not give more attempts
    const setUp = (json, i = 0) =>
      app.send('POST', '/api/auth/setup', {
        json: { password: PASSWORD, ...json },
        headers: { 'x-forwarded-for': `10.0.0.${i}`, 'x-client-ip': `10.0.0.${i}` }
      });
    const statuses = [];
    const wrong = ['', undefined, 'x'.repeat(64), 'ä'.repeat(64), { not: 'x' }, 'x'];
    for (const [i, value] of wrong.entries())
      statuses.push((await setUp({ token: value, username: 'boss' }, i)).status);
    assert.deepEqual(statuses, [403, 403, 403, 403, 403, 429]);
    assert.equal((await setUp({ token, username: 'boss' })).status, 429);

    for (const input of [{ username: 'no' }, { username: 'chief', password: 'short' }])
      assert.equal((await setUp({ token, ...input })).status, 400);
    const results = await Promise.all(['one', 'two', 'three', 'four'].map(username => setUp({ token, username })));
    assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409, 409, 409]);
    assert.equal((await setUp({ token, username: 'late' })).status, 409);

    const [user, ...others] = await app.db.users.findMany();
    assert.deepEqual([user.role, others.length], ['admin', 0]);
    const admin = await app.login(user.username);
    assert.equal((await admin.send('GET', '/api/projects/old')).status, 200);
    assert.match((await app.send('GET', '/')).headers.location, /^\/login/);

    // The next start keeps sessions, drops expired ones and ignores ADMIN_*
    const expired = { tokenHash: 'expired', userId: user.id, expiresAt: new Date(0) };
    await app.db.sessions.create({ data: expired });
    await app.stop({ keep: true });
    kept = true;
    const again = await startApp({ dataDir: app.dataDir });
    try {
      assert.doesNotMatch(again.output(), /setup token/i);
      assert.deepEqual(await again.db.users.findMany(), [user]);
      assert.deepEqual(
        (await again.db.sessions.findMany()).map(session => session.tokenHash === 'expired'),
        [false]
      );
      const { cookie } = admin;
      assert.equal((await again.send('GET', '/api/auth/me', { headers: { cookie } })).status, 200);
    } finally {
      await again.stop();
    }
  } finally {
    if (!kept) await app.stop();
  }
});

test('a refused ADMIN_PASSWORD stops the start with the reason, not the password', async () => {
  for (const env of [{ ADMIN_PASSWORD: 'tooweak' }, { ADMIN_USERNAME: 'a b' }, { ADMIN_USERNAME: '' }])
    await assert.rejects(startApp({ env }), error => {
      assert.equal(error.exitCode, 1);
      assert.match(error.output, /ADMIN_USERNAME and ADMIN_PASSWORD were refused: The (username|password) needs/);
      assert.ok(!error.output.includes('tooweak') && !error.output.includes(PASSWORD));
      return true;
    });
});

test('started without the launcher, the app refuses everything', async () => {
  const probe = net.createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');

  const next = await startBareNext(port);
  try {
    const secret = { 'x-internal-secret': '' };
    for (const url of ['/', '/login', '/setup', '/imgs/logo.ico', '/api/projects', '/api/internal/auth-check'])
      assert.equal((await send(next.baseUrl, 'GET', url, { headers: secret })).status, 503, url);
    const image = `/_next/image?url=${encodeURIComponent('/imgs/logo.png')}&w=640&q=75`;
    assert.equal((await send(next.baseUrl, 'GET', image)).status, 503);

    // This header skips middleware when no launcher removes it, so the handlers must refuse by themselves
    const headers = { ...secret, 'x-prerender-revalidate': previewId };
    assert.notEqual((await send(next.baseUrl, 'GET', '/login', { headers })).status, 503, 'middleware is skipped');
    for (const [method, url] of [
      ['GET', '/api/auth/me'],
      ['POST', '/api/auth/login'],
      ['POST', '/api/auth/setup'],
      ['POST', '/api/internal/auth-check']
    ])
      assert.equal((await send(next.baseUrl, method, url, { headers })).status, 503, url);
    assert.match(next.output(), /INTERNAL_AUTH_SECRET is missing/);
  } finally {
    await next.stop();
  }
});
