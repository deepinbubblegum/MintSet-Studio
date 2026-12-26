import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { routes, scan } from './routes.mjs';

const { Prisma } = createRequire(import.meta.url)('@prisma/client');

// Routes that still have to be wrapped. This list only gets shorter: remove a route once all its handlers are done.
const NOT_WRAPPED_YET = [
  'monitoring/logs',
  'monitoring/summary',
  'projects/[projectId]/blind-test-tasks',
  'projects/[projectId]/blind-test-tasks/[taskId]',
  'projects/[projectId]/blind-test-tasks/[taskId]/question',
  'projects/[projectId]/blind-test-tasks/[taskId]/stream-model',
  'projects/[projectId]/blind-test-tasks/[taskId]/vote',
  'projects/[projectId]/dataset-conversations',
  'projects/[projectId]/dataset-conversations/[conversationId]',
  'projects/[projectId]/dataset-conversations/export',
  'projects/[projectId]/dataset-conversations/tags',
  'projects/[projectId]/datasets',
  'projects/[projectId]/datasets/[datasetId]',
  'projects/[projectId]/datasets/[datasetId]/copy-to-eval',
  'projects/[projectId]/datasets/[datasetId]/evaluate',
  'projects/[projectId]/datasets/[datasetId]/token-count',
  'projects/[projectId]/datasets/batch-evaluate',
  'projects/[projectId]/datasets/export',
  'projects/[projectId]/datasets/generate-eval-variant',
  'projects/[projectId]/datasets/import',
  'projects/[projectId]/datasets/optimize',
  'projects/[projectId]/datasets/tags',
  'projects/[projectId]/eval-datasets',
  'projects/[projectId]/eval-datasets/[evalId]',
  'projects/[projectId]/eval-datasets/count',
  'projects/[projectId]/eval-datasets/export',
  'projects/[projectId]/eval-datasets/import',
  'projects/[projectId]/eval-datasets/sample',
  'projects/[projectId]/eval-datasets/tags',
  'projects/[projectId]/eval-tasks',
  'projects/[projectId]/eval-tasks/[taskId]',
  'projects/[projectId]/huggingface/upload',
  'projects/[projectId]/image-datasets',
  'projects/[projectId]/image-datasets/[datasetId]',
  'projects/[projectId]/image-datasets/export',
  'projects/[projectId]/image-datasets/export-zip',
  'projects/[projectId]/image-datasets/tags',
  'projects/[projectId]/llamaFactory/checkConfig',
  'projects/[projectId]/llamaFactory/generate',
  'projects/[projectId]/tasks',
  'projects/[projectId]/tasks/[taskId]',
  'projects/[projectId]/tasks/list'
];

// Ids that name nothing inside a project, each with the reason. Written as "METHOD route source.field".
const NOT_PROJECT_IDS = {
  'GET llm/model query.providerId': 'a provider, the same list for everyone',
  'POST llm/model body.providerId': 'a provider, the same list for everyone',
  'POST llm/model body.newModels[].modelId': "the provider's name for a model",
  'POST llm/fetch-models body.providerId': 'a provider, the same list for everyone',
  'GET projects/migrate query.taskId': 'a running migration, for administrators only',
  'POST projects/open-directory body.projectId': 'a folder name for administrators, checked by getProjectPath',
  'POST projects/delete-directory body.projectId': 'a folder name for administrators, checked by getProjectPath',
  'GET projects/[projectId]/files query.getAllIds': 'a flag',
  'POST projects/[projectId]/model-config body.providerId': 'a provider, not a row of the project',
  'POST projects/[projectId]/model-config body.modelId': "the provider's name for a model"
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

test('every handler is wrapped with withAuth in the known way, apart from the routes that are listed', () => {
  assert.ok(routes.length >= 95, `found ${routes.length}`);
  const open = routes.filter(({ problems }) => problems.length > 0);
  const problems = open.filter(({ route }) => !NOT_WRAPPED_YET.includes(route));
  assert.deepEqual(Object.fromEntries(problems.map(({ route, problems }) => [route, problems])), {});
  assert.deepEqual(
    open.map(({ route }) => route),
    NOT_WRAPPED_YET
  );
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
