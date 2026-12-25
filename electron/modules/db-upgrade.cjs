const fs = require('fs');
const path = require('path');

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
  return new Set(rows.flatMap(row => [row.table, `${row.table}.${row.column}`]).map(name => name.toLowerCase()));
}

/**
 * Writes the whole database, rows still in -wal included, to one new file.
 * @param {string} backupDir
 * @param {(sql: string) => Promise<unknown>} execute runs SQL on the database to back up, throws on failure
 * @returns {Promise<string>} the backup's path
 */
async function backupDatabase(backupDir, execute) {
  const now = new Date();
  const pad = number => String(number).padStart(2, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const backupPath = path.join(backupDir, `db-backup-${date}-${time}.sqlite`);

  fs.mkdirSync(backupDir, { recursive: true });
  if (fs.existsSync(backupPath)) throw new Error(`Backup file already exists: ${backupPath}`);
  try {
    await execute(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
  } catch (error) {
    // A half-written file must not pass for a backup
    fs.rmSync(backupPath, { force: true });
    throw new Error(`Database backup failed, nothing was changed: ${error.message}`, { cause: error });
  }
  return backupPath;
}

/**
 * Adds the tables and columns from sql.json that the database lacks, after backing it up.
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
      throw new Error(`Database upgrade failed: ${error.message}\nBackup: ${backupPath}`, { cause: error });
    }
    log(`Database upgraded with ${pending.length} statements`);
    return { backupPath, applied: pending.length };
  } finally {
    await db.$disconnect();
  }
}

module.exports = { backupDatabase, upgradeDatabase };
