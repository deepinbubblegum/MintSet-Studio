import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { handlersIn, routes } from './routes.mjs';

const { Prisma } = createRequire(import.meta.url)('@prisma/client');

// Routes that still have to be wrapped. This list only gets shorter: remove a route once all its handlers are done.
const NOT_WRAPPED_YET = [
  'monitoring/logs',
  'monitoring/summary',
  'projects/[projectId]/batch-add-manual-ga',
  'projects/[projectId]/batch-generateGA',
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
  'projects/[projectId]/distill/questions',
  'projects/[projectId]/distill/questions/by-tag',
  'projects/[projectId]/distill/tags',
  'projects/[projectId]/distill/tags/[tagId]',
  'projects/[projectId]/distill/tags/all',
  'projects/[projectId]/eval-datasets',
  'projects/[projectId]/eval-datasets/[evalId]',
  'projects/[projectId]/eval-datasets/count',
  'projects/[projectId]/eval-datasets/export',
  'projects/[projectId]/eval-datasets/import',
  'projects/[projectId]/eval-datasets/sample',
  'projects/[projectId]/eval-datasets/tags',
  'projects/[projectId]/eval-tasks',
  'projects/[projectId]/eval-tasks/[taskId]',
  'projects/[projectId]/files/[fileId]/ga-pairs',
  'projects/[projectId]/huggingface/upload',
  'projects/[projectId]/image-datasets',
  'projects/[projectId]/image-datasets/[datasetId]',
  'projects/[projectId]/image-datasets/export',
  'projects/[projectId]/image-datasets/export-zip',
  'projects/[projectId]/image-datasets/tags',
  'projects/[projectId]/llamaFactory/checkConfig',
  'projects/[projectId]/llamaFactory/generate',
  'projects/[projectId]/questions',
  'projects/[projectId]/questions/[questionId]',
  'projects/[projectId]/questions/batch-delete',
  'projects/[projectId]/questions/export',
  'projects/[projectId]/questions/templates',
  'projects/[projectId]/questions/templates/[templateId]',
  'projects/[projectId]/questions/tree',
  'projects/[projectId]/tags',
  'projects/[projectId]/tasks',
  'projects/[projectId]/tasks/[taskId]',
  'projects/[projectId]/tasks/list'
];

// Ids that name nothing inside a project, each with the reason. Written as "METHOD route source.field".
const NOT_PROJECT_IDS = {
  'GET llm/model query.providerId': 'a provider, the same list for everyone',
  'POST llm/model body.providerId': 'a provider, the same list for everyone',
  'POST llm/model body.modelId': "the provider's name for a model",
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

const isId = name => /^(id|\w*Ids?)$/.test(name);
const names = text => text.replace(/'[^']*'|"[^"]*"/g, '').match(/\w+/g) ?? [];

/**
 * The ids that a handler reads, as "query.fileId". It follows the body through variables, loops and callbacks
 * in the handler itself, not into other functions; isolation.e2e.mjs covers those.
 */
function idsRead(route, text) {
  const found = [...route.matchAll(/\[(\w+)\]/g)].map(match => `params.${match[1]}`);
  for (const [, name] of text.matchAll(/\.(?:get|getAll)\(\s*['"`](\w+)['"`]/g)) found.push(`query.${name}`);

  const fromBody = new Set();
  const read = new Set();
  // The body, or anything below a variable that came from it
  const source = () =>
    [
      '\\(*await\\s+request\\.json\\(\\)',
      ...[...fromBody].map(name => `\\b${name}\\b(?:\\??\\.\\w+|\\[[^\\]]*\\])*`)
    ].join('|');
  for (let size = -1; size !== fromBody.size;) {
    size = fromBody.size;
    const variables = new RegExp(
      `(?:const|let|var)\\s+(\\{(?:[^{}]|\\{[^{}]*\\})*\\}|\\[[^\\]]*\\]|\\w+)\\s*(?:=|of)\\s*(?:pickFields\\(\\s*)?(?:${source()})`,
      'g'
    );
    const callbacks = new RegExp(
      `(?:${source()})\\??\\.\\w+\\(\\s*(?:async\\s*)?\\(?\\s*(\\{[^}]*\\}|\\w+)[^)]*\\)?\\s*=>`,
      'g'
    );
    for (const [, pattern] of [...text.matchAll(variables), ...text.matchAll(callbacks)])
      for (const name of names(pattern)) {
        fromBody.add(name);
        if (/^[{[]/.test(pattern)) read.add(name);
      }
  }
  for (const [chain] of text.matchAll(new RegExp(source(), 'g')))
    names(chain)
      .slice(1)
      .forEach(name => read.add(name));
  // The fields that pickFields takes; the list has to be written in the handler
  for (const [, , fields] of text.matchAll(/pickFields\(([^[]*),\s*(\[[^\]]*\]|)/g)) {
    assert.ok(fields, `${route}: write the fields of pickFields as a list in the call`);
    for (const [, name] of fields.matchAll(/['"](\w+)['"]/g)) read.add(name);
  }
  found.push(...[...read].map(name => `body.${name}`));
  return [...new Set(found)].filter(field => isId(field.split('.')[1]) && field !== 'params.projectId');
}

/** The ids that withAuth checks, written the same way */
const idsChecked = ({ params = {}, query = {}, body = {} } = {}) => [
  ...Object.keys(params).map(name => `params.${name}`),
  ...Object.keys(query).map(name => `query.${name}`),
  ...Object.keys(body).map(name => `body.${name.match(/\w+/g).at(-1)}`)
];

test('every handler is wrapped with withAuth, apart from the routes that are listed', () => {
  assert.ok(routes.length >= 95, `found ${routes.length}`);
  const open = routes.filter(({ handlers }) => handlers.length === 0 || handlers.some(({ options }) => !options));
  assert.deepEqual(
    open.map(({ route }) => route),
    NOT_WRAPPED_YET
  );
  // Other ways to export a handler, which the scan above would not see
  for (const { route, source } of routes)
    assert.doesNotMatch(source, /^export\s*(\{|\*|default)|\bmodule\.exports\b|\bexports\./m, route);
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
  const unchecked = wrapped.flatMap(({ key, route, text, options }) =>
    idsRead(route, text)
      .filter(field => !idsChecked(options.ids).includes(field))
      .map(field => `${key} ${field}`)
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

test('the scan itself finds handlers and ids', () => {
  const [open, done] = handlersIn(`
export async function GET() {}
export const POST = withAuth({ scope: 'project', ids: { body: { 'a[].id': 'chunks' } } }, async request => {
  const body = await request.json();
  const { chunkIds: list, name = 'someId', ...rest } = body;
  for (const item of body.items) use(item.tagId);
  body.groups.map(async group => group.inner.questionId);
  const { imageId } = body.nested;
  const row = await find(name);
  const data = pickFields(await request.json(), ['title', 'templateId']);
  use(row.fileId, searchParams.get('datasetId'));
});
`);
  assert.equal(open.options, null);
  assert.deepEqual(idsChecked(done.options.ids), ['body.id']);
  assert.deepEqual(idsRead('projects/[projectId]/x/[evalId]', done.text).sort(), [
    'body.chunkIds',
    'body.imageId',
    'body.questionId',
    'body.tagId',
    'body.templateId',
    'params.evalId',
    'query.datasetId'
  ]);
});
