// What the Docker image and the desktop app need around the code itself.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-packaging-'));
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test('the image and the desktop app contain next.config.js, which keeps the image optimizer off', () => {
  assert.match(read('Dockerfile').split(' AS runner')[1], /^COPY .*\bnext\.config\.js /m);
  assert.ok(JSON.parse(read('package.json')).build.files.includes('next.config.js'));
});

test('the image finds packages that only other packages declare', () => {
  // pnpm keeps them out of the top level, where the code looks for @hyzyla/pdfium
  const runner = read('Dockerfile').split(' AS runner')[1];
  assert.match(runner, /^ENV NODE_PATH=\/app\/node_modules\/\.pnpm\/node_modules$/m);
});

test('databases, passwords and internal notes stay out of the build and the image', () => {
  const ignored = read('.dockerignore').split('\n');
  for (const rule of ['**/.env*', '**/*.sqlite*', '/.superpowers', '/docs', '/local-db'])
    assert.ok(ignored.includes(rule), rule);
  // Named, or as part of the whole folder
  const copies = read('Dockerfile')
    .split(' AS runner')[1]
    .match(/^(COPY|ADD) .*/gm);
  for (const line of copies) assert.doesNotMatch(line, /\.env|\s(\.|\.\/|\/app\/?)\s/, line);
});

const noShell = spawnSync('sh', ['-c', 'true']).status !== 0 && 'needs a POSIX shell';
test('a container makes a new database only where no other one is left', { skip: noShell }, () => {
  const template = path.join(dir, 'prisma-template');
  fs.mkdirSync(template);
  fs.writeFileSync(path.join(template, 'db.sqlite'), 'template');
  const script = path.join(dir, 'entrypoint.sh');
  fs.writeFileSync(script, read('docker-entrypoint.sh').replaceAll('"/app/', '"./'));

  const start = files => {
    const prisma = path.join(dir, 'prisma');
    fs.rmSync(prisma, { recursive: true, force: true });
    if (files) fs.mkdirSync(prisma);
    for (const file of files ?? []) fs.writeFileSync(path.join(prisma, file), 'mine');
    const { status, stdout } = spawnSync('sh', ['entrypoint.sh', 'echo', 'app started'], {
      cwd: dir,
      encoding: 'utf8'
    });
    const db = path.join(prisma, 'db.sqlite');
    return [status, stdout.includes('app started'), fs.existsSync(db) && fs.readFileSync(db, 'utf8')];
  };

  // A checkout has the last three files in the folder that docker-compose.yml mounts
  for (const files of [undefined, [], ['schema.prisma', 'sql.json', 'generate-template.js']])
    assert.deepEqual(start(files), [0, true, 'template'], String(files));
  for (const file of ['db-backup-20260101-000000.sqlite', 'db.sqlite-wal', 'db.sqlite-journal'])
    assert.deepEqual(start(['schema.prisma', file]), [1, false, false], file);
});
