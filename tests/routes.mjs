// What the tests know about app/api. It is read from the source, so that no new handler can be missed.
// Only the forms that are known here pass; anything else is a problem, also when it would be safe.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const { Linter } = createRequire(import.meta.url)('eslint');

const appRoot = path.resolve(import.meta.dirname, '../app');
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const CONFIG = ['dynamic', 'bodyParser'];
// What pickFields returns: fields of the body, but not all of them
const PICKED = '.';
const SAME_ITEMS = ['filter', 'slice', 'concat', 'reverse', 'sort', 'flat', 'catch'];

function parse(source) {
  const linter = new Linter();
  const [error] = linter.verify(
    source,
    { parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } },
    { allowInlineConfig: false }
  );
  if (error) throw new Error(`Line ${error.line}: ${error.message}`);
  return linter.getSourceCode();
}

function* nodesIn(node, keys) {
  yield node;
  for (const key of keys[node.type]) for (const child of [node[key]].flat()) if (child) yield* nodesIn(child, keys);
}

/** A literal as a value; undefined for anything with variables */
function valueOf(node) {
  if (node.type === 'Literal') return node.value;
  if (node.type !== 'ObjectExpression') return undefined;
  const entries = node.properties.map(({ type, computed, key, value }) =>
    type === 'Property' && !computed ? [key.name ?? key.value, valueOf(value)] : []
  );
  return entries.every(([key, value]) => key && value !== undefined) ? Object.fromEntries(entries) : undefined;
}

/** The name in a.name and a['name'] */
const nameIn = ({ computed, property, key = property }) =>
  computed || key.type === 'Literal' ? (typeof key.value === 'string' ? key.value : undefined) : key.name;
const isCallOf = (node, name) => node?.type === 'CallExpression' && node.callee.name === name;

/**
 * The fields of the request that a handler reads, as "query.fileId" or "body.items[].id". It follows the body
 * through variables, loops and callbacks in the handler itself, not into other functions that get a part of it;
 * isolation.e2e.mjs covers those. Every use of the request, the query or the whole body has to be a known one.
 */
function readsOf(handler, { scopeManager, visitorKeys, text }) {
  const reads = new Set();
  const problems = new Set();
  const refuse = (node, why) => void problems.add(`${why}: ${text.slice(...node.parent.range).split('\n')[0]}`);

  const variables = new Map();
  for (const { references, variables: declared } of scopeManager.scopes) {
    for (const { identifier, resolved } of references) variables.set(identifier, resolved);
    for (const variable of declared) for (const node of variable.identifiers) variables.set(node, variable);
  }
  const usesOf = node => variables.get(node).references.map(({ identifier }) => identifier);
  const nodes = [...nodesIn(handler.body, visitorKeys)];

  /** a.get('name') and the like; anything else could read a field unseen */
  function readFields(node, source) {
    const { parent } = node;
    const [argument] = parent.parent.arguments ?? [];
    if (
      parent.type === 'MemberExpression' &&
      ['get', 'getAll', 'has'].includes(nameIn(parent)) &&
      parent.parent.callee === parent &&
      typeof argument?.value === 'string'
    )
      reads.add(`${source}.${argument.value}`);
    else refuse(node, `${source} is not read by name`);
  }
  /** const name = value, where every use of the name reads a field */
  function readVariable(node, source) {
    const { parent } = node;
    if (parent.type !== 'VariableDeclarator' || parent.id.type !== 'Identifier') return readFields(node, source);
    for (const use of usesOf(parent.id)) if (use !== parent.id) readFields(use, source);
  }

  const [request] = handler.params;
  if (request && request.type !== 'Identifier') refuse(request, 'the request is taken apart');
  const bodies = new Set();
  for (const node of request?.type === 'Identifier' ? usesOf(request) : []) {
    const { parent } = node;
    const outer = parent.parent;
    // lib/auth reads its headers and cookies only
    const [definition] = variables.get(parent.callee)?.defs ?? [];
    if (definition?.type === 'ImportBinding' && definition.parent.source.value.startsWith('@/lib/auth/')) continue;
    const name = parent.type === 'MemberExpression' ? nameIn(parent) : undefined;
    const isCalled = outer.type === 'CallExpression' && outer.callee === parent;
    if (name === 'json' && isCalled) bodies.add(outer);
    else if (name === 'headers') readFields(parent, 'header');
    else if (name === 'formData' && isCalled && outer.parent.type === 'AwaitExpression')
      readVariable(outer.parent, 'form');
    else if (name === 'url' && outer.type === 'NewExpression' && outer.callee.name === 'URL') {
      const { id } = outer.parent;
      const [property, ...others] = id?.properties ?? [];
      if (outer.parent.type === 'MemberExpression' && nameIn(outer.parent) === 'searchParams')
        readVariable(outer.parent, 'query');
      else if (
        property &&
        !others.length &&
        nameIn(property) === 'searchParams' &&
        property.value.type === 'Identifier'
      )
        for (const use of usesOf(property.value)) use !== property.value && readFields(use, 'query');
      else refuse(outer, 'only searchParams may be read from the address');
    } else if (name !== 'signal' && !(name === 'arrayBuffer' && isCalled))
      refuse(node, 'the request is read in another way');
  }

  /** Where the value of an expression was in the body: '' for the whole body, 'items[].id' for a part */
  const found = new Map();
  function pathsOf(node) {
    if (!node) return [];
    switch (node.type) {
      case 'Identifier':
        return [...(found.get(variables.get(node)) ?? [])];
      case 'AwaitExpression':
      case 'SpreadElement':
        return pathsOf(node.argument);
      case 'ChainExpression':
        return pathsOf(node.expression);
      case 'LogicalExpression':
        return [node.left, node.right].flatMap(pathsOf);
      case 'AssignmentExpression':
        // With ??= and the like, the value may be what was there before
        return (node.operator === '=' ? [node.right] : [node.left, node.right]).flatMap(pathsOf);
      case 'ConditionalExpression':
        return [node.consequent, node.alternate].flatMap(pathsOf);
      case 'ArrayExpression':
        return node.elements.filter(item => item?.type === 'SpreadElement').flatMap(pathsOf);
      case 'MemberExpression':
        return pathsOf(node.object).map(at => partOf(at, node));
      case 'CallExpression':
        if (bodies.has(node)) return [''];
        if (isCallOf(node, 'pickFields')) return pathsOf(node.arguments[0]).map(at => at || PICKED);
        return SAME_ITEMS.includes(nameIn(node.callee.type === 'MemberExpression' ? node.callee : { property: {} }))
          ? pathsOf(node.callee.object)
          : [];
      default:
        return [];
    }
  }
  function partOf(at, node) {
    const name = nameIn(node);
    if (name === undefined) {
      if (at === '') refuse(node.property ?? node.key, 'a field of the body is chosen by a variable');
      return `${at}[]`;
    }
    const part = at && at !== PICKED ? `${at}.${name}` : name;
    reads.add(`body.${part}`);
    return part;
  }
  function bind(pattern, paths) {
    if (!pattern || paths.length === 0) return;
    if (pattern.type === 'Identifier') {
      const variable = variables.get(pattern);
      found.set(variable, new Set([...(found.get(variable) ?? []), ...paths]));
    } else if (pattern.type === 'AssignmentPattern') bind(pattern.left, paths);
    else if (pattern.type === 'RestElement') bind(pattern.argument, paths);
    else if (pattern.type === 'ArrayPattern')
      for (const item of pattern.elements)
        bind(
          item,
          paths.map(at => `${at}[]`)
        );
    else if (pattern.type === 'ObjectPattern')
      for (const property of pattern.properties)
        if (property.type === 'RestElement') bind(property, paths);
        else
          bind(
            property.value,
            paths.map(at => partOf(at, property))
          );
    else refuse(pattern, 'a part of the body is put somewhere else');
  }
  const itemsOf = node => pathsOf(node).map(at => `${at}[]`);
  // Until no new variable is found
  for (let size = -1, now = 0; size !== now;) {
    size = now;
    for (const node of nodes) {
      if (node.type === 'VariableDeclarator') bind(node.id, pathsOf(node.init));
      else if (node.type === 'AssignmentExpression') bind(node.left, pathsOf(node.right));
      else if (node.type === 'ForOfStatement') bind(node.left.declarations?.[0].id ?? node.left, itemsOf(node.right));
      else if (node.type === 'MemberExpression') pathsOf(node);
      else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
        const callback = node.arguments[0];
        const isReduce = /^reduce/.test(nameIn(node.callee));
        // A promise gives the value itself, a list one item after another
        const paths = nameIn(node.callee) === 'then' ? pathsOf(node.callee.object) : itemsOf(node.callee.object);
        if (callback?.params) bind(callback.params[isReduce ? 1 : 0], paths);
      }
    }
    now = [...found.values()].reduce((sum, paths) => sum + paths.size, 0);
  }

  // The whole body goes nowhere but into variables, its own fields, pickFields and saveModel
  for (const node of nodes) {
    if (isCallOf(node, 'pickFields') && pathsOf(node.arguments[0]).length > 0) {
      const names = node.arguments[1]?.elements?.map(item => item?.value);
      if (!names?.every(name => typeof name === 'string'))
        refuse(node.arguments[0], 'pickFields needs a list of names');
      else
        for (const at of pathsOf(node.arguments[0]))
          for (const name of names) reads.add(`body.${at && `${at}.`}${name}`);
    }
    if (!pathsOf(node).includes('') || ['ArrayExpression', 'SpreadElement'].includes(node.type)) continue;
    const { parent } = node;
    const isFine =
      ['AwaitExpression', 'ChainExpression', 'LogicalExpression', 'ConditionalExpression'].includes(parent.type) ||
      parent.type === 'ExpressionStatement' ||
      (parent.type === 'MemberExpression' && parent.object === node) ||
      parent.type === 'UnaryExpression' ||
      (parent.type === 'VariableDeclarator' && node.type !== 'SpreadElement') ||
      parent.type === 'AssignmentExpression' ||
      (['Property', 'AssignmentPattern'].includes(parent.type) && parent.parent.type === 'ObjectPattern') ||
      parent.type === 'RestElement' ||
      isCallOf(parent, 'pickFields') ||
      // It picks the fields itself, see model-access.test.mjs
      isCallOf(parent.parent?.parent, 'saveModel');
    if (!isFine) refuse(node, 'the whole body is passed on');
  }
  return { reads: [...reads], problems: [...problems] };
}

/**
 * @returns {{ handlers: { method: string, options: object|null, reads: string[] }[], problems: string[] }}
 *   options is null for a handler that is not wrapped with withAuth in the known way
 */
export function scan(source) {
  const code = parse(source);
  const handlers = [];
  const problems = [];
  const hasGuard = code.ast.body.some(
    ({ type, source: from, specifiers }) =>
      type === 'ImportDeclaration' &&
      from.value === '@/lib/auth/guard' &&
      specifiers.some(({ imported, local }) => imported?.name === 'withAuth' && local.name === 'withAuth')
  );
  if (code.scopeManager.globalScope.through.some(({ identifier }) => ['module', 'exports'].includes(identifier.name)))
    problems.push('CommonJS exports');

  for (const node of code.ast.body.filter(({ type }) => /^Export/.test(type))) {
    const { kind, declarations = [], id: functionId } = node.declaration ?? {};
    const [{ id, init } = {}, ...others] = declarations;
    const name = id?.name ?? functionId?.name;
    if (kind === 'const' && others.length === 0 && CONFIG.includes(name)) continue;

    const [optionsNode, handler, ...rest] = hasGuard && isCallOf(init, 'withAuth') ? init.arguments : [];
    const options = optionsNode && valueOf(optionsNode);
    const isKnown =
      node.type === 'ExportNamedDeclaration' &&
      kind === 'const' &&
      others.length + rest.length === 0 &&
      METHODS.includes(name) &&
      options &&
      handler?.type === 'ArrowFunctionExpression';
    if (!isKnown) {
      problems.push(`not wrapped: ${code.getText(node).split('\n')[0]}`);
      if (METHODS.includes(name)) handlers.push({ method: name, options: null, reads: [] });
      continue;
    }
    const { reads, problems: unknown } = readsOf(handler, code);
    problems.push(...unknown.map(text => `${name}: ${text}`));
    handlers.push({ method: name, options, reads });
  }
  if (handlers.length === 0) problems.push('no handlers');
  return { handlers, problems };
}

/** Every route file as { route: 'projects/[projectId]/chunks', handlers, problems } */
export const routes = fs
  .readdirSync(appRoot, { recursive: true })
  .map(file => file.replaceAll('\\', '/'))
  .filter(file => /^route\.\w+$/.test(path.basename(file)))
  .map(file => {
    if (!/^api\/.+\/route\.js$/.test(file))
      return { route: file, handlers: [], problems: ['another place or extension'] };
    return {
      route: path.dirname(file).slice('api/'.length),
      ...scan(fs.readFileSync(path.join(appRoot, file), 'utf8'))
    };
  })
  .sort((a, b) => (a.route < b.route ? -1 : 1));
