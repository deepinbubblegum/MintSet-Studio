import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// Project files are looked up under the current folder, and lib/db creates a Prisma client
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-files-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
const home = process.cwd();
process.chdir(dir);
after(() => {
  process.chdir(home);
  fs.rmSync(dir, { recursive: true, force: true });
});

const { pickFields } = await import('@/lib/util/pick-fields');
const { projectFile } = await import('@/lib/util/project-file');

test('pickFields keeps the listed fields that the body itself has', () => {
  const body = JSON.parse('{"name":"n","note":null,"ownerId":"x","__proto__":{"description":"inherited"}}');
  assert.deepEqual(pickFields(body, ['name', 'note', 'description', 'missing']), { name: 'n', note: null });
  assert.deepEqual(pickFields(Object.create({ name: 'inherited' }), ['name']), {});
  assert.deepEqual(pickFields({}, ['toString', 'constructor']), {});
  for (const other of [null, undefined, 'text', 1, []]) assert.deepEqual(pickFields(other, ['name']), {});
});

test('projectFile accepts plain names only', async () => {
  const folder = path.join(process.cwd(), 'local-db', 'p-1', 'files');
  for (const name of [
    'a.md',
    'เอกสาร บริษัท.md',
    'v1.2.3 final.tar.md',
    '..hidden.md',
    'a..b.md',
    '报告 (1).pdf',
    'x%2Fy.md',
    '-toc.json'
  ])
    assert.equal(await projectFile('p-1', 'files', name), path.join(folder, name));

  for (const name of [
    '../x.md',
    '..\\x.md',
    'C:\\x.md',
    'C:x.md',
    '/etc/x',
    'a/b.md',
    'a\\b.md',
    'x.md/',
    '',
    '.',
    '..',
    'x\0.md',
    undefined,
    null,
    1,
    ['a.md'],
    { name: 'a.md' }
  ])
    await assert.rejects(projectFile('p-1', 'files', name), { status: 400 }, JSON.stringify(name));
  for (const id of ['..', '', 'a/b', undefined]) await assert.rejects(projectFile(id, 'files', 'a.md'), /Invalid/);
});
