import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { routes, scan } from './routes.mjs';

const { Prisma } = createRequire(import.meta.url)('@prisma/client');

const MODEL = "looked up by loadModel among the caller's own models, with a message of its own";
// Ids that name nothing inside a project, each with the reason. Written as "METHOD route source.field".
const NOT_PROJECT_IDS = {
  'GET llm/model query.providerId': 'a provider, the same list for everyone',
  'POST llm/model body.providerId': 'a provider, the same list for everyone',
  'POST llm/model body.newModels[].modelId': "the provider's name for a model",
  'POST llm/fetch-models body.providerId': 'a provider, the same list for everyone',
  'GET projects/migrate query.taskId': 'a running migration, for administrators only',
  'POST internal/auth-check body.task.id': 'a running task, for the app itself only, checked by getTaskUser',
  'POST projects/open-directory body.projectId': 'a folder name for administrators, checked by getProjectPath',
  'POST projects/delete-directory body.projectId': 'a folder name for administrators, checked by getProjectPath',
  'POST projects/[projectId]/datasets/export body.after.id': 'a place in a list of this project only',
  'POST projects/[projectId]/datasets/export body.selectedIds':
    'checked by the handler with assertInProject, at the start of an export only',
  'PUT projects/[projectId]/files/[fileId]/ga-pairs body.updates[].id':
    'only compared with the ids of this file; any other is a new pair',
  'GET projects/[projectId]/files query.getAllIds': 'a flag',
  'GET projects/[projectId]/dataset-conversations query.getAllIds': 'a flag',
  'GET monitoring/logs query.projectId': 'checked by the handler with getProjectAccess, because it may be "all"',
  'GET monitoring/summary query.projectId': 'checked by the handler with getProjectAccess, because it may be "all"',
  'POST projects/[projectId]/eval-tasks body.models[].modelConfigId': MODEL,
  'POST projects/[projectId]/eval-tasks body.judgeModelConfigId': MODEL,
  'POST projects/[projectId]/blind-test-tasks body.modelA.id': MODEL,
  'POST projects/[projectId]/blind-test-tasks body.modelB.id': MODEL,
  'POST projects/[projectId]/tasks body.note.visionModelConfigId': MODEL,
  'POST projects/[projectId]/tasks body.modelConfigId': MODEL,
  'POST projects/[projectId]/split body.modelConfigId': MODEL,
  'POST projects/[projectId]/batch-delete-files body.modelConfigId': MODEL,
  'DELETE projects/[projectId]/files body.modelConfigId': MODEL,
  'PATCH users/[userId] params.userId': 'an account, for administrators only',
  'POST llm/fetch-models body.modelConfigId': "looked up by findOwnModel among the caller's own models"
};

const wrapped = routes.flatMap(({ route, handlers }) =>
  handlers.filter(({ options }) => options).map(handler => ({ ...handler, route, key: `${handler.method} ${route}` }))
);

const isId = field => /(^|\.)(ids?|\w*Ids?)$/.test(field);

/** Every id that the handler of a route may read, as "query.fileId" or "body.items[].id" */
const idsRead = (route, { reads }) =>
  [...[...route.matchAll(/\[(\w+)\]/g)].map(match => `params.${match[1]}`), ...reads].filter(
    field => isId(field) && field !== 'params.projectId'
  );

/** The ids that withAuth checks, written the same way. A list of ids may be declared with or without "[]" */
const idsChecked = ({ ids = {} }) =>
  Object.entries(ids).flatMap(([source, fields]) =>
    Object.keys(fields).map(name => `${source}.${name.replace(/\[\]$/, '')}`)
  );

const uncheckedIds = (route, handler) =>
  idsRead(route, handler).filter(field => !idsChecked(handler.options).includes(field));

test('every handler is wrapped with withAuth in the known way', () => {
  assert.ok(routes.length >= 95, `found ${routes.length}`);
  const open = routes.filter(({ problems }) => problems.length > 0);
  assert.deepEqual(Object.fromEntries(open.map(({ route, problems }) => [route, problems])), {});
});

test('only the login, the setup and the internal check are open to everyone', () => {
  assert.deepEqual(
    wrapped.filter(({ options }) => options.scope === 'public').map(({ key }) => key),
    ['POST auth/login', 'POST auth/setup', 'POST internal/auth-check']
  );
});

test('routes below a project check access to it', () => {
  for (const { key, route, options } of wrapped)
    if (route.includes('[projectId]')) assert.match(options.scope, /^(project|owner)$/, key);
});

test('every id that a handler reads is checked against the project, or listed with a reason', () => {
  const unchecked = wrapped.flatMap(({ key, route, ...handler }) =>
    uncheckedIds(route, handler).map(field => `${key} ${field}`)
  );
  assert.deepEqual(unchecked.sort(), Object.keys(NOT_PROJECT_IDS).sort());
});

test('a model that a request names is only loaded by withAuth, where the handler always needs it', () => {
  for (const { key, options, reads } of wrapped) {
    if (options.model) assert.ok(!reads.some(field => /^body\.(model|modelInfo|modelConfigId)$/.test(field)), key);
    assert.ok(!reads.includes('body.model') && !reads.includes('body.modelInfo'), key);
    if (key !== 'POST llm/fetch-models') assert.ok(!reads.some(field => /\b(apiKey|endpoint)$/.test(field)), key);
  }
});

test('declared ids name real tables that belong to a project', () => {
  const tables = Prisma.dmmf.datamodel.models
    .filter(({ fields }) => fields.some(({ name }) => name === 'projectId'))
    .map(({ name }) => name[0].toLowerCase() + name.slice(1));
  for (const { key, options } of wrapped)
    for (const table of Object.values(options.ids ?? {}).flatMap(Object.values)) assert.ok(tables.includes(table), key);
});

const GUARD = "import { withAuth } from '@/lib/auth/guard';\n";
const WRAPPED = "export const GET = withAuth({ scope: 'user' }, async () => {});\n";

test('the scan accepts one way to export a handler', () => {
  assert.deepEqual(scan(`${GUARD}${WRAPPED}export const dynamic = 'force-dynamic';`), {
    handlers: [{ method: 'GET', options: { scope: 'user' }, reads: [] }],
    problems: []
  });
  for (const source of [
    'export async function POST() {}',
    'export const POST = handler;',
    'export const { POST } = handlers;',
    "export const PUT = withAuth({ scope: 'user' }, async () => {}), POST = handler;",
    '  export async function POST() {}',
    'const a = 1; export async function POST() {}',
    'const POST = () => {}; export { POST };',
    "export { POST } from './other';",
    "export * from './other';",
    'export default () => {};',
    'export let POST = withAuth({ scope: "user" }, async () => {});',
    'export const POST = withAuth(options, async () => {});',
    'export const POST = withAuth({ scope }, async () => {});',
    "export const POST = withAuth({ scope: 'user' }, handler);",
    "export const POST = log(withAuth({ scope: 'user' }, async () => {}));",
    'export const other = 1;',
    'module.exports.POST = () => {};',
    'exports.POST = () => {};'
  ])
    assert.equal(scan(GUARD + WRAPPED + source).problems.length, 1, source);

  for (const other of [
    '',
    'const withAuth = (options, handler) => handler;\n',
    'function withAuth(options, handler) { return handler; }\n',
    "import { withAuth } from './guard';\n",
    "import { HttpError as withAuth } from '@/lib/auth/guard';\n"
  ])
    assert.equal(scan(other + WRAPPED).problems.length, 1, other);
  assert.throws(() => scan(`${GUARD}function withAuth() {}\n${WRAPPED}`), /already been declared/);
  assert.deepEqual(scan(GUARD).problems, ['no handlers']);
});

const scanBody = code =>
  scan(
    `${GUARD}import { getSessionUser } from '@/lib/auth/session';\nexport const POST = withAuth({ scope: 'project' }, async (request, { params }) => {\n${code}\n});`
  );

test('the scan finds every field that is read, with its whole path', () => {
  const { handlers, problems } = scanBody(`
  const body = (await request.json().catch(() => null)) ?? {};
  const { chunkIds: list, name = 'someId', nested: { imageId }, ...rest } = body;
  for (const item of body.items ?? []) use(item.tagId);
  body.groups.filter(Boolean).map(async group => group.inner.questionId);
  let later;
  later = body.nested;
  use(later['templateId'], body['datasetId'], rest.evalId, body.list[0].id);
  const [first] = body.list;
  const picked = pickFields(body, ['title', 'taskId', 'parts']);
  picked.parts.forEach(({ fileId }) => use(fileId, first.userId));
  const row = await find(name);
  const { searchParams: query } = new URL(request.url);
  use(row.id, query.get('imageId'), new URL(request.url).searchParams.getAll('ids'));
  const form = await request.formData();
  use(form.get('conversationId'), request.headers.get('x-name'), await getSessionUser(request));
`);
  assert.deepEqual(problems, []);
  assert.deepEqual(handlers[0].reads.filter(isId).sort(), [
    'body.chunkIds',
    'body.datasetId',
    'body.evalId',
    'body.groups[].inner.questionId',
    'body.items[].tagId',
    'body.list[].id',
    'body.list[].userId',
    'body.nested.imageId',
    'body.nested.templateId',
    'body.parts[].fileId',
    'body.taskId',
    'form.conversationId',
    'query.ids',
    'query.imageId'
  ]);
});

test('the scan follows a body that is assigned and used at once', () => {
  const readsOf = code => {
    const { handlers, problems } = scanBody(code);
    assert.deepEqual(problems, [], code);
    return handlers[0].reads;
  };
  assert.deepEqual(readsOf('let x; const y = (x = await request.json()); use(y.chunkId);'), ['body.chunkId']);
  assert.deepEqual(readsOf('let x, y; y = x = await request.json(); use(y.chunkId);'), ['body.chunkId']);
  assert.deepEqual(readsOf('let x; x = await request.json(); use(x.chunkId);'), ['body.chunkId']);
  assert.deepEqual(readsOf('let x; use((x = await request.json()).chunkId);'), ['body.chunkId']);
  const code = 'const body = await request.json(); let x = body.a; const y = (x ??= body.b); use(y.chunkId);';
  assert.deepEqual(readsOf(code).filter(isId), ['body.a.chunkId', 'body.b.chunkId']);
});

test('an id is only checked at the path that is declared', () => {
  const unchecked = (code, body) => {
    const [handler] = scanBody(code).handlers;
    return uncheckedIds('projects/[projectId]/x/[evalId]', { ...handler, options: { ids: { body } } });
  };
  const code = 'const { id, items } = await request.json(); items.map(item => item.id);';
  assert.deepEqual(unchecked(code, { 'items[].id': 'chunks' }), ['params.evalId', 'body.id']);
  assert.deepEqual(unchecked(code, { id: 'chunks' }), ['params.evalId', 'body.items[].id']);
  assert.deepEqual(unchecked('use((await request.json()).ids);', { 'ids[]': 'chunks' }), ['params.evalId']);
});

test('the scan refuses other ways to read the request', () => {
  for (const code of [
    'const body = JSON.parse(await request.text());',
    'const copy = request.clone();',
    'const other = request;',
    'use(request);',
    'const { url } = request;',
    'use(request.nextUrl);',
    'use(request.body);',
    'use(request[name]);',
    'const body = use(await request.json());',
    'const body = { ...(await request.json()) };',
    'const body = await request.json(); use(body);',
    'let body; use((body = await request.json()));',
    'const body = (0, await request.json());',
    'const { name, ...rest } = await request.json(); use(rest);',
    'const body = await request.json(); use(body[name]);',
    'const { [name]: id } = await request.json();',
    'const holder = {}; holder.body = await request.json();',
    'return await request.json();',
    'const data = pickFields(await request.json(), FIELDS);',
    'const { searchParams } = new URL(request.url); use(Object.fromEntries(searchParams));',
    'const { searchParams } = new URL(request.url); for (const [name] of searchParams) use(name);',
    'const { searchParams } = new URL(request.url); use(searchParams.get(name));',
    'const url = new URL(request.url); use(url.searchParams.get("id"));',
    'const { search } = new URL(request.url);',
    'use(request.url);',
    'const form = await request.formData(); use([...form]);'
  ])
    assert.notDeepEqual(scanBody(code).problems, [], code);
});
