import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Loading lib/db creates a Prisma client; point it away from the real database.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-boundary-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const root = path.resolve(import.meta.dirname, '..');
const sources = ['app', 'components', 'constant', 'hooks', 'lib', 'styles'].flatMap(folder =>
  fs.existsSync(path.join(root, folder))
    ? fs
        .readdirSync(path.join(root, folder), { recursive: true })
        .filter(file => /\.(js|jsx|mjs)$/.test(file))
        .map(file => `${folder}/${file.replaceAll('\\', '/')}`)
    : []
);
const read = file => fs.readFileSync(path.join(root, file), 'utf-8');

const filesStartingWith = directive =>
  sources.filter(file => new RegExp(`^(?:\\s|//.*\\n|/\\*[\\s\\S]*?\\*/)*(['"])${directive}\\1`).test(read(file)));

// `from 'x'`, `import 'x'`, `import('x')` and `require('x')`
const specifiers = file =>
  [...read(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g)].map(m => m[1]);

const resolve = (from, specifier) => {
  let target;
  if (specifier.startsWith('@/')) target = specifier.slice(2);
  else if (specifier.startsWith('.')) target = path.posix.join(path.posix.dirname(from), specifier);
  else return;
  return ['', '.js', '.jsx', '.mjs', '/index.js'].map(end => target + end).find(f => sources.includes(f));
};

/** Import chains from any 'use client' file to a file matching isForbidden. */
function clientImportPathsTo(isForbidden) {
  const queue = filesStartingWith('use client').map(file => [file]);
  const seen = new Set(queue.map(chain => chain[0]));
  const found = [];
  for (const chain of queue) {
    const file = chain.at(-1);
    if (isForbidden(file)) {
      found.push(chain.join(' > '));
      continue;
    }
    for (const specifier of specifiers(file)) {
      const next = resolve(file, specifier);
      if (next && !seen.has(next)) {
        seen.add(next);
        queue.push([...chain, next]);
      }
    }
  }
  return found;
}

test('browser code never reaches the database layer', () => {
  assert.ok(filesStartingWith('use client').length > 100);
  assert.deepEqual(
    clientImportPathsTo(f => f.startsWith('lib/db/')),
    []
  );
});

test('no server actions are declared', () => {
  assert.deepEqual(filesStartingWith('use server'), []);
});

test('pages and layouts read the address with hooks, because Next hands it over as a promise', () => {
  const pages = sources.filter(file => /^app\/(.*\/)?(page|layout)\.js$/.test(file));
  assert.ok(pages.length > 25, `found ${pages.length}`);
  const takesPromise = file => /export default (async )?function \w*\([^)]*\b(params|searchParams)\b/.test(read(file));
  assert.deepEqual(pages.filter(takesPromise), []);
});

test('LLMClient and every caller that used require() load as ES modules', async () => {
  const { default: LLMClient } = await import('@/lib/llm/core');
  assert.equal(typeof LLMClient, 'function');
  assert.ok(new LLMClient({ providerId: 'ollama', modelName: 'm' }).client);

  const files = await import('@/lib/db/files');
  assert.equal(typeof files.getProjectFileContent, 'function');
  assert.equal(typeof files.getProjectFileContentById, 'function');

  await import('@/lib/services/ga/ga-generation');
  for (const route of ['distill/questions', 'distill/tags', 'eval-datasets']) {
    const { POST } = await import(`@/app/api/projects/[projectId]/${route}/route`);
    assert.equal(typeof POST, 'function', route);
  }
});
