const { createHash, randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');

/**
 * Splits sql.json into single statements and names what each one adds.
 * Only statements that add something are allowed, so running the file never changes or deletes rows.
 * @param {string} sqlPath
 * @returns {{ sql: string, adds?: string, indexOn?: string }[]} adds is "table" or "table.column", lower case
 */
function readStatements(sqlPath) {
  return JSON.parse(fs.readFileSync(sqlPath, 'utf8'))
    .flatMap(entry => entry.sql.split(';'))
    .map(sql => sql.trim())
    .filter(Boolean)
    .map(sql => {
      const column = sql.match(/^ALTER TABLE (\w+) ADD (?:COLUMN )?(?!FOREIGN\b)(\w+)/i);
      if (column) return { sql, adds: `${column[1]}.${column[2]}`.toLowerCase() };
      const table = sql.match(/^CREATE TABLE IF NOT EXISTS (\w+)/i);
      if (table) return { sql, adds: table[1].toLowerCase() };
      // The other indexes come with their table. This one is for a table that is there already
      const named = sql.match(/^CREATE INDEX IF NOT EXISTS (\w+) ON \w+/i);
      if (named) return { sql, adds: named[1].toLowerCase() };
      const index = sql.match(/^CREATE (?:UNIQUE )?INDEX \w+ ON (\w+)/i);
      if (index) return { sql, indexOn: index[1].toLowerCase() };
      throw new Error(`Unsupported statement in ${sqlPath}: ${sql}`);
    });
}

/** Returns every table as "table" and every column as "table.column", lower case. */
async function readStructure(db) {
  const rows = await db.$queryRawUnsafe(
    `SELECT m.name AS "table", p.name AS "column"
     FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table'`
  );
  const indexes = await db.$queryRawUnsafe(`SELECT name FROM sqlite_master WHERE type = 'index'`);
  const names = [...rows.flatMap(row => [row.table, `${row.table}.${row.column}`]), ...indexes.map(({ name }) => name)];
  return new Set(names.map(name => name.toLowerCase()));
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function haveSameContent(a, b) {
  return fs.statSync(a).size === fs.statSync(b).size && (await hashFile(a)) === (await hashFile(b));
}

function timestamp() {
  const now = new Date();
  const pad = number => String(number).padStart(2, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  return `${date}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/**
 * Moves a finished file to a new db-backup name, unless the newest backup already has the same content.
 * @returns {Promise<string>} the path of the backup that holds the content
 */
async function keepAsBackup(tempPath, backupDir) {
  for (;;) {
    const newest = fs
      .readdirSync(backupDir)
      .filter(name => /^db-backup-\d{8}-\d{6}\.sqlite$/.test(name))
      .sort()
      .at(-1);
    if (newest && (await haveSameContent(tempPath, path.join(backupDir, newest)))) return path.join(backupDir, newest);

    const backupPath = path.join(backupDir, `db-backup-${timestamp()}.sqlite`);
    try {
      // A rename overwrites, so first claim the name; 'wx' fails when the file exists
      fs.closeSync(fs.openSync(backupPath, 'wx'));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // Taken within this second, perhaps by another process with the same content: look again
      await sleep(1000);
      continue;
    }
    try {
      fs.renameSync(tempPath, backupPath);
    } catch (error) {
      fs.rmSync(backupPath, { force: true });
      throw error;
    }
    return backupPath;
  }
}

/**
 * Writes the whole database, rows still in -wal included, to one file.
 * VACUUM INTO gives identical bytes for an unchanged database, so an upgrade that fails at every
 * start keeps one backup instead of filling the disk.
 * @param {string} backupDir
 * @param {(sql: string) => Promise<unknown>} execute runs SQL on the database to back up, throws on failure
 * @returns {Promise<string>} the backup's path
 */
async function backupDatabase(backupDir, execute) {
  fs.mkdirSync(backupDir, { recursive: true });
  // Not a db-backup name until it is complete; .sqlite keeps it covered by the git and Docker ignore rules
  const tempPath = path.join(backupDir, `partial-${randomUUID()}.sqlite`);
  try {
    await execute(`VACUUM INTO '${tempPath.replaceAll("'", "''")}'`);
    return await keepAsBackup(tempPath, backupDir);
  } catch (error) {
    throw new Error(`Database backup failed, nothing was changed: ${error.message}`, { cause: error });
  } finally {
    fs.rmSync(tempPath, { force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/**
 * Adds the tables, columns and indexes from sql.json that the database lacks, after backing it up.
 * @param {{ dbPath: string, sqlPath: string, backupDir: string, log?: (message: string) => void }} options
 * @returns {Promise<{ backupPath: string|null, applied: number }>} throws when the backup or the upgrade fails
 */
async function upgradeDatabase({ dbPath, sqlPath, backupDir, log = console.log }) {
  // Connecting would create a missing file
  fs.accessSync(dbPath);
  const statements = readStatements(sqlPath);

  // Loaded here because prepare-db.cjs uses this file before the client is generated
  const { PrismaClient } = require('@prisma/client');
  const db = new PrismaClient({ datasourceUrl: `file:${dbPath}` });
  try {
    const existing = await readStructure(db);
    if (statements.every(({ adds }) => !adds || existing.has(adds))) return { backupPath: null, applied: 0 };

    const backupPath = await backupDatabase(backupDir, sql => db.$executeRawUnsafe(sql));
    log(`Database backed up to ${backupPath}`);

    const pending = statements.filter(({ adds, indexOn }) => !existing.has(adds ?? indexOn));
    try {
      // All or nothing: after a partial upgrade, a rerun would skip the indexes of tables that already exist
      await db.$transaction(pending.map(({ sql }) => db.$executeRawUnsafe(sql)));

      const upgraded = await readStructure(db);
      const missing = pending.filter(({ adds }) => adds && !upgraded.has(adds)).map(({ adds }) => adds);
      if (missing.length > 0) throw new Error(`Still missing: ${missing.join(', ')}`);
    } catch (error) {
      throw new Error(
        `Database upgrade failed: ${error.message}\nBackup: ${backupPath}\n` +
          `To restore a backup, first move every ${dbPath}* file to another folder, then copy the backup to ${dbPath}`,
        { cause: error }
      );
    }
    log(`Database upgraded with ${pending.length} statements`);
    return { backupPath, applied: pending.length };
  } finally {
    await db.$disconnect();
  }
}

module.exports = { backupDatabase, upgradeDatabase };
