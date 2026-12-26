import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

// Throwaway databases only, never the real one in prisma/ or local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-upgrade-'));
// Windows can hold a closed database file open for a moment
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const root = path.resolve(import.meta.dirname, '..');
const sqlPath = path.join(root, 'prisma', 'sql.json');
const schemaPath = path.join(root, 'prisma', 'schema.prisma');
const oldSchemaPath = path.join(root, 'tests', 'fixtures', 'schema-1.7.3.prisma');
const { NODE_OPTIONS, ...cleanEnv } = process.env;
const url = file => `file:${file.replaceAll('\\', '/')}`;
process.env.DATABASE_URL = url(path.join(dir, 'unused.sqlite'));

const { backupDatabase, upgradeDatabase } = await import('../electron/modules/db-upgrade.cjs');
const { PrismaClient } = await import('@prisma/client');

const prisma = (...args) =>
  spawnSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), ...args], {
    cwd: root,
    encoding: 'utf-8'
  });

function createTemplate(name, schema) {
  const file = path.join(dir, name);
  process.env.DATABASE_URL = url(file);
  const result = prisma('db', 'push', '--skip-generate', '--schema', schema);
  assert.equal(result.status, 0, result.stderr);
  return file;
}
const oldTemplate = createTemplate('old.sqlite', oldSchemaPath);
const currentTemplate = createTemplate('current.sqlite', schemaPath);
process.env.DATABASE_URL = url(path.join(dir, 'unused.sqlite'));

/** Runs SQL and returns the rows of the last query. */
function query(file, sql) {
  const db = new DatabaseSync(file);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

function exec(file, sql) {
  const db = new DatabaseSync(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

const SEED = `
  INSERT INTO Projects (id, name, description, updateAt) VALUES ('p', 'It''s mine; really', 'd', 0);
  INSERT INTO ModelConfig (id, projectId, providerId, providerName, endpoint, apiKey, modelId, modelName, type,
    temperature, maxTokens, topP, topK, status, updateAt)
    VALUES ('m', 'p', 'x', 'X', 'http://x', 'k', 'mm', 'M', 'text', 0.7, 1, 0.9, 0, 1, 0);
  INSERT INTO Task (id, projectId, taskType, status, modelInfo, updateAt)
    VALUES ('t', 'p', 'question-generation', 1, '{"modelName":"M"}', 0);`;

/** A database in its own folder, holding the seed rows. */
function setUp(template) {
  // The odd characters are legal in a Windows user name, which is part of the desktop app's path
  const folder = fs.mkdtempSync(path.join(dir, "it's ü #1 "));
  const dbPath = path.join(folder, 'db.sqlite');
  const backupDir = path.join(folder, 'backups');
  fs.copyFileSync(template, dbPath);
  exec(dbPath, SEED);
  return { folder, dbPath, backupDir, options: { dbPath, sqlPath, backupDir, log: () => {} } };
}

const readAll = db =>
  Object.fromEntries(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()])
  );
function dump(file) {
  const db = new DatabaseSync(file);
  try {
    return readAll(db);
  } finally {
    db.close();
  }
}
const columns = (file, table) => query(file, `PRAGMA table_info(${table})`).map(column => column.name);
const indexes = (file, table) => query(file, `PRAGMA index_list(${table})`).map(index => index.name);
const diff = (file, schema = schemaPath) =>
  prisma('migrate', 'diff', '--from-url', url(file), '--to-schema-datamodel', schema, '--exit-code');

/** Every row in expected is in actual; actual may have more tables and columns. */
function assertKeepsRows(actual, expected) {
  for (const [table, rows] of Object.entries(expected)) {
    assert.equal(actual[table].length, rows.length, table);
    assert.partialDeepStrictEqual(actual[table], rows);
  }
}

for (const mode of ['delete', 'wal'])
  test(`old ${mode} database upgrades and backs up every row`, async () => {
    const { folder, dbPath, options } = setUp(oldTemplate);
    const live = path.join(folder, 'live.sqlite');
    fs.renameSync(dbPath, live);

    const writer = new DatabaseSync(live);
    writer.exec(`PRAGMA journal_mode = ${mode}; PRAGMA wal_autocheckpoint = 0`);
    writer.exec("INSERT INTO Projects (id, name, description, updateAt) VALUES ('late', 'n', 'd', 0)");
    const before = readAll(writer);
    // Copied while open, as a killed app leaves it: closing would move the rows out of -wal
    fs.copyFileSync(live, dbPath);
    if (mode === 'wal') {
      fs.copyFileSync(live, path.join(folder, 'without-wal.sqlite'));
      fs.copyFileSync(`${live}-wal`, `${dbPath}-wal`);
    }
    writer.close();
    assert.equal(before.Projects.length, 2);
    if (mode === 'wal') assert.equal(dump(path.join(folder, 'without-wal.sqlite')).Projects.length, 1);

    const { backupPath, applied } = await upgradeDatabase(options);

    assert.ok(applied > 0);
    assert.match(path.basename(backupPath), /^db-backup-\d{8}-\d{6}\.sqlite$/);
    assert.deepEqual(dump(backupPath), before);
    assert.equal(diff(backupPath, oldSchemaPath).status, 0);
    const upgraded = dump(dbPath);
    assertKeepsRows(upgraded, before);
    assert.deepEqual(upgraded.Users, []);
    assert.equal(upgraded.Projects[0].ownerId, null);
  });

test('a journal left by a killed app is applied before the backup', async () => {
  const { folder, dbPath, options } = setUp(oldTemplate);
  const live = path.join(folder, 'live.sqlite');
  fs.renameSync(dbPath, live);
  const writer = new DatabaseSync(live);
  writer.exec(`PRAGMA journal_mode = delete; PRAGMA cache_size = 1;
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
    INSERT INTO Projects (id, name, description, updateAt) SELECT 'p' || i, 'n', hex(zeroblob(200)), 0 FROM n`);
  const before = readAll(writer);
  // The small cache writes unfinished work into the database file; only the journal can undo it
  writer.exec("BEGIN; UPDATE Projects SET name = 'unfinished'");
  fs.copyFileSync(live, dbPath);
  fs.copyFileSync(live, path.join(folder, 'without-journal.sqlite'));
  fs.copyFileSync(`${live}-journal`, `${dbPath}-journal`);
  writer.close();
  assert.match(fs.readFileSync(path.join(folder, 'without-journal.sqlite'), 'latin1'), /unfinished/);

  const { backupPath } = await upgradeDatabase(options);

  assert.deepEqual(dump(backupPath), before);
  assertKeepsRows(dump(dbPath), before);
  for (const file of [backupPath, dbPath])
    assert.deepEqual({ ...query(file, 'PRAGMA integrity_check')[0] }, { integrity_check: 'ok' });
});

test('current database is left alone', async () => {
  const fresh = setUp(currentTemplate);
  const bytes = fs.readFileSync(fresh.dbPath);
  assert.deepEqual(await upgradeDatabase(fresh.options), { backupPath: null, applied: 0 });
  assert.ok(fs.readFileSync(fresh.dbPath).equals(bytes));
  assert.equal(fs.existsSync(fresh.backupDir), false);

  const old = setUp(oldTemplate);
  await upgradeDatabase(old.options);
  assert.deepEqual(await upgradeDatabase(old.options), { backupPath: null, applied: 0 });
  assert.equal(fs.readdirSync(old.backupDir).length, 1);
});

test('new sql.json beside an old database still upgrades', async () => {
  const { folder, dbPath, options } = setUp(oldTemplate);
  fs.copyFileSync(sqlPath, path.join(folder, 'sql.json'));
  assert.ok((await upgradeDatabase(options)).backupPath);
  assert.ok(columns(dbPath, 'Projects').includes('ownerId'));
});

test('a database that lacks only an index gets it', async () => {
  const { dbPath, options } = setUp(currentTemplate);
  exec(dbPath, 'DROP INDEX Questions_chunkId_idx');
  assert.equal((await upgradeDatabase(options)).applied, 1);
  assert.equal(query(dbPath, "SELECT name FROM sqlite_master WHERE name = 'Questions_chunkId_idx'").length, 1);
});

test('one existing column does not skip the rest of its entry', async () => {
  const { dbPath, options } = setUp(oldTemplate);
  // Keeps score, the first statement of the entry that adds score, tags, note, other and cleanPrompt
  exec(dbPath, 'ALTER TABLE Datasets DROP COLUMN note; ALTER TABLE Projects DROP COLUMN cleanPrompt');
  await upgradeDatabase(options);
  assert.ok(columns(dbPath, 'Datasets').includes('note'));
  assert.ok(columns(dbPath, 'Projects').includes('cleanPrompt'));
});

test('a database from before every sql.json entry gets all tables, columns and indexes', async () => {
  const { dbPath, options } = setUp(oldTemplate);
  const sql = JSON.parse(fs.readFileSync(sqlPath, 'utf-8')).map(entry => entry.sql);
  const created = sql.flatMap(text => [...text.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(match => match[1]));
  const added = sql.flatMap(text =>
    [...text.matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/g)].map(match => match.slice(1))
  );
  const expected = Object.fromEntries(
    Object.keys(dump(currentTemplate)).map(t => [t, columns(currentTemplate, t).sort()])
  );

  // Questions holds a foreign key to GaPairs, so its column can only go by rebuilding the table
  exec(
    dbPath,
    `PRAGMA foreign_keys = OFF;
     ${created.map(table => `DROP TABLE IF EXISTS ${table};`).join('\n')}
     DROP TABLE Questions;
     CREATE TABLE Questions (id TEXT NOT NULL PRIMARY KEY, projectId TEXT NOT NULL, chunkId TEXT NOT NULL,
       question TEXT NOT NULL, label TEXT NOT NULL, answered BOOLEAN NOT NULL DEFAULT false,
       createAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updateAt DATETIME NOT NULL);`
  );
  for (const [table, column] of added)
    if (columns(dbPath, table).includes(column)) exec(dbPath, `ALTER TABLE ${table} DROP COLUMN ${column}`);
  const before = dump(dbPath);
  assert.equal(before.Task, undefined);

  await upgradeDatabase(options);

  for (const [table, names] of Object.entries(expected)) assert.deepEqual(columns(dbPath, table).sort(), names, table);
  assert.ok(indexes(dbPath, 'Task').includes('idx_task_projectId'));
  assertKeepsRows(dump(dbPath), before);
});

test('a failing statement throws, keeps the backup and can be rerun', async () => {
  const { folder, dbPath, options } = setUp(oldTemplate);
  const before = dump(dbPath);
  const entries = JSON.parse(fs.readFileSync(sqlPath, 'utf-8'));
  // Fails right after Users is created, before its unique index
  const at = entries.findIndex(entry => entry.sql.includes('Users_username_key'));
  entries.splice(at, 0, { version: 'x', sql: 'ALTER TABLE NoSuchTable ADD COLUMN a TEXT;' });
  const brokenSqlPath = path.join(folder, 'broken.json');
  fs.writeFileSync(brokenSqlPath, JSON.stringify(entries));

  await assert.rejects(upgradeDatabase({ ...options, sqlPath: brokenSqlPath }), /NoSuchTable[\s\S]*db-backup-/);

  const [backup] = fs.readdirSync(options.backupDir);
  assert.deepEqual(dump(path.join(options.backupDir, backup)), before);
  assertKeepsRows(dump(dbPath), before);

  await upgradeDatabase({ ...options, backupDir: path.join(folder, 'rerun') });
  assert.equal(diff(dbPath).status, 0);
  assert.ok(indexes(dbPath, 'Users').includes('Users_username_key'));
});

/** Options whose upgrade always fails after the backup, as in a container that keeps restarting. */
function setUpFailing(mode) {
  const { folder, dbPath, options } = setUp(oldTemplate);
  const failingSqlPath = path.join(folder, 'failing.json');
  fs.writeFileSync(
    failingSqlPath,
    JSON.stringify([{ version: 'x', sql: 'ALTER TABLE NoSuchTable ADD COLUMN a TEXT;' }])
  );
  // Stays open so that in WAL mode the row stays in -wal
  const writer = new DatabaseSync(dbPath);
  const addProject = id =>
    writer.exec(`INSERT INTO Projects (id, name, description, updateAt) VALUES ('${id}', 'n', 'd', 0)`);
  writer.exec(`PRAGMA journal_mode = ${mode}; PRAGMA wal_autocheckpoint = 0`);
  addProject('late');
  const failing = { ...options, sqlPath: failingSqlPath };
  const fail = () => assert.rejects(upgradeDatabase(failing), /NoSuchTable/);
  // A real start is another process. On Linux, two copies of SQLite in one process break each other's locks,
  // and what the writer adds later is lost
  const failApart = () => {
    const code = `require('./electron/modules/db-upgrade.cjs').upgradeDatabase(${JSON.stringify(failing)})`;
    const { status, stderr } = spawnSync(process.execPath, ['-e', code], { cwd: root, encoding: 'utf-8' });
    assert.notEqual(status, 0);
    assert.match(stderr, /NoSuchTable/);
  };
  const backups = () => fs.readdirSync(options.backupDir).map(name => path.join(options.backupDir, name));
  return { writer, addProject, fail, failApart, backups };
}

for (const mode of ['delete', 'wal'])
  test(`repeated failures of a ${mode} database keep one backup until a row changes`, () => {
    const { writer, addProject, failApart, backups } = setUpFailing(mode);
    try {
      const before = readAll(writer);
      for (let run = 0; run < 3; run++) failApart();
      // Any leftover temporary file would be listed too
      assert.equal(backups().length, 1);
      assert.deepEqual(dump(backups()[0]), before);

      addProject('later');
      failApart();
      failApart();
      assert.equal(backups().length, 2);
      assert.deepEqual(dump(backups()[0]), before);
      assert.deepEqual(dump(backups()[1]), readAll(writer));
    } finally {
      writer.close();
    }
  });

test('two starts at the same moment share one backup', async () => {
  const { writer, fail, backups } = setUpFailing('delete');
  try {
    await Promise.all([fail(), fail()]);
    assert.equal(backups().length, 1);
    assert.deepEqual(dump(backups()[0]), readAll(writer));
  } finally {
    writer.close();
  }
});

test('a failed backup leaves no file behind and keeps earlier ones', async () => {
  const backupDir = fs.mkdtempSync(path.join(dir, 'partial-'));
  fs.writeFileSync(path.join(backupDir, 'db-backup-20200101-000000.sqlite'), 'earlier');
  const diskFull = async sql => {
    fs.writeFileSync(sql.match(/'(.*)'/)[1], 'half');
    throw new Error('disk full');
  };
  await assert.rejects(backupDatabase(backupDir, diskFull), /disk full/);
  assert.deepEqual(fs.readdirSync(backupDir), ['db-backup-20200101-000000.sqlite']);
});

test('nothing changes when the backup fails or a statement is not understood', async () => {
  const { folder, dbPath, options } = setUp(oldTemplate);
  const bytes = fs.readFileSync(dbPath);
  const notAFolder = path.join(folder, 'file');
  fs.writeFileSync(notAFolder, '');
  await assert.rejects(upgradeDatabase({ ...options, backupDir: notAFolder }));

  for (const sql of ["UPDATE Projects SET name = ''", 'DROP TABLE Projects']) {
    const badSqlPath = path.join(folder, 'bad.json');
    fs.writeFileSync(badSqlPath, JSON.stringify([{ version: 'x', sql }]));
    await assert.rejects(upgradeDatabase({ ...options, sqlPath: badSqlPath }), /Unsupported statement/);
  }
  assert.ok(fs.readFileSync(dbPath).equals(bytes));

  const missing = path.join(folder, 'missing.sqlite');
  await assert.rejects(upgradeDatabase({ ...options, dbPath: missing }));
  assert.equal(fs.existsSync(missing), false);
});

test('upgraded tables match schema.prisma', async () => {
  const { dbPath, options } = setUp(oldTemplate);
  assert.equal(diff(dbPath).status, 2);
  await upgradeDatabase(options);
  const result = diff(dbPath);
  assert.equal(result.status, 0, result.stdout);
});

test('deleting a model keeps its task history', async () => {
  const { dbPath, options } = setUp(oldTemplate);
  await upgradeDatabase(options);
  const db = new PrismaClient({ datasourceUrl: url(dbPath) });
  try {
    await db.task.update({ where: { id: 't' }, data: { modelConfigId: 'm' } });
    await db.modelConfig.delete({ where: { id: 'm' } });
    const task = await db.task.findUnique({ where: { id: 't' } });
    assert.equal(task.modelConfigId, null);
    assert.equal(JSON.parse(task.modelInfo).modelName, 'M');
  } finally {
    await db.$disconnect();
  }
});

test('the Docker command upgrades, and exits with an error when it cannot', () => {
  const { folder, dbPath, backupDir } = setUp(oldTemplate);
  const run = sql =>
    spawnSync(process.execPath, [path.join(root, 'electron/scripts/upgrade-db.cjs'), dbPath, sql, backupDir], {
      cwd: folder,
      env: cleanEnv,
      encoding: 'utf-8'
    });
  const failed = run(path.join(folder, 'missing.json'));
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /missing\.json/);
  assert.equal(columns(dbPath, 'Projects').includes('ownerId'), false);

  const upgraded = run(sqlPath);
  assert.equal(upgraded.status, 0, upgraded.stderr);
  assert.ok(columns(dbPath, 'Projects').includes('ownerId'));
  assert.equal(fs.readdirSync(backupDir).length, 1);
});

/** A source checkout: prisma/schema.prisma and an .env with the shipped relative DATABASE_URL. */
function setUpCheckout() {
  const { folder, dbPath } = setUp(oldTemplate);
  const prismaDir = path.join(folder, 'prisma');
  fs.mkdirSync(prismaDir);
  fs.copyFileSync(schemaPath, path.join(prismaDir, 'schema.prisma'));
  fs.writeFileSync(path.join(folder, '.env'), 'DATABASE_URL="file:./db.sqlite"\n');
  const { DATABASE_URL, ...env } = cleanEnv;
  const run = () =>
    // Without --skip-generate it would replace the client these tests use
    spawnSync(process.execPath, [path.join(root, 'electron/scripts/prepare-db.cjs'), '--skip-generate'], {
      cwd: folder,
      env,
      encoding: 'utf-8'
    });
  const backups = () => fs.readdirSync(prismaDir).filter(name => name.startsWith('db-backup-'));
  return { prismaDir, oldDb: dbPath, dbPath: path.join(prismaDir, 'db.sqlite'), run, backups };
}

test('running from source backs up once, then pushes the schema', () => {
  const { prismaDir, oldDb, dbPath, run, backups } = setUpCheckout();
  fs.renameSync(oldDb, dbPath);
  const before = dump(dbPath);

  const first = run();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(backups().length, 1);
  assert.deepEqual(dump(path.join(prismaDir, backups()[0])), before);
  assertKeepsRows(dump(dbPath), before);
  assert.equal(diff(dbPath).status, 0);

  assert.equal(run().status, 0);
  assert.equal(backups().length, 1);
});

test('running from source without a database creates one and backs up nothing', () => {
  const { dbPath, run, backups } = setUpCheckout();
  const result = run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(diff(dbPath).status, 0);
  assert.deepEqual(backups(), []);
});

test('running from source stops when the database cannot be compared', () => {
  const { dbPath, run, backups } = setUpCheckout();
  fs.writeFileSync(dbPath, 'not a database, but long enough to be read as one'.repeat(20));
  const bytes = fs.readFileSync(dbPath);
  assert.notEqual(run().status, 0);
  assert.ok(fs.readFileSync(dbPath).equals(bytes));
  assert.deepEqual(backups(), []);
});

/** Runs code in plain Node with a stand-in for Electron; `events` records windows, dialogs and exits. */
function runElectron(userData, resources, code) {
  const script = `
    const Module = require('module');
    const events = [];
    const handlers = {};
    const app = {
      getPath: () => ${JSON.stringify(userData)},
      whenReady: () => Promise.resolve(),
      on: (name, handler) => (handlers[name] = handler),
      exit: exitCode => events.push('exit ' + exitCode)
    };
    const electron = {
      app,
      dialog: { showErrorBox: (title, text) => events.push('dialog ' + text) },
      ipcMain: { on() {}, handle() {} },
      BrowserWindow: class { constructor() { events.push('window'); } }
    };
    const load = Module._load;
    Module._load = function (request, ...rest) {
      if (request === 'electron') return electron;
      if (request === 'electron-updater') return { autoUpdater: {} };
      return load.call(this, request, ...rest);
    };
    process.resourcesPath = ${JSON.stringify(resources)};
    global.appLog = () => {};
    process.on('exit', () => require('fs').writeFileSync(${JSON.stringify(path.join(userData, 'events.json'))}, JSON.stringify(events)));
    ${code}`;
  const { NODE_ENV, ...env } = cleanEnv;
  execFileSync(process.execPath, ['-e', script], { cwd: root, env, stdio: 'pipe' });
  return JSON.parse(fs.readFileSync(path.join(userData, 'events.json'), 'utf-8'));
}

function setUpElectron(sql) {
  const { folder, dbPath } = setUp(oldTemplate);
  const localDb = path.join(folder, 'local-db');
  const resources = path.join(folder, 'resources');
  fs.mkdirSync(localDb);
  fs.mkdirSync(path.join(resources, 'prisma'), { recursive: true });
  fs.renameSync(dbPath, path.join(localDb, 'db.sqlite'));
  fs.writeFileSync(path.join(localDb, 'cache.json'), '');
  fs.writeFileSync(path.join(resources, 'prisma', 'sql.json'), sql);
  return { userData: folder, localDb, resources };
}

test('desktop backups survive clearing the cache', () => {
  const { userData, localDb, resources } = setUpElectron(fs.readFileSync(sqlPath));
  runElectron(
    userData,
    resources,
    `const { initializeDatabase, clearDatabaseCache } = require('./electron/modules/database');
     initializeDatabase(app).then(() => clearDatabaseCache(app));`
  );
  assert.deepEqual(fs.readdirSync(localDb), ['db.sqlite']);
  assert.ok(columns(path.join(localDb, 'db.sqlite'), 'Projects').includes('ownerId'));
  const [backup] = fs.readdirSync(path.join(userData, 'db-backups'));
  assert.equal(dump(path.join(userData, 'db-backups', backup)).Projects.length, 1);
});

test('the desktop app shows why and closes when the upgrade fails', () => {
  const { userData, resources } = setUpElectron('[{ "version": "x", "sql": "DROP TABLE Projects" }]');
  // activate: a click on the macOS dock icon while the upgrade runs must not open a window
  const events = runElectron(userData, resources, `require('./electron/main.js'); handlers.activate();`);
  assert.equal(events.length, 2, JSON.stringify(events));
  assert.match(events[0], /^dialog [\s\S]*Unsupported statement/);
  assert.equal(events[1], 'exit 1');
});
