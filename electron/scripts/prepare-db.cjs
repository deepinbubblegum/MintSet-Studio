// Runs `prisma db push`, after a backup when the push would change an existing database.
// Run from the project folder. Arguments are passed on to `prisma db push`.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { backupDatabase } = require('../modules/db-upgrade.cjs');

const SCHEMA = path.join('prisma', 'schema.prisma');

// The CLI does all database work: a Prisma client in this process would lock the engine file
// that `db push` replaces on Windows
function prisma(args, options) {
  return spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), ...args], {
    stdio: 'inherit',
    ...options
  }).status;
}

async function main() {
  // The files the Prisma CLI reads; variables that are already set win
  for (const file of ['.env', path.join('prisma', '.env')]) if (fs.existsSync(file)) process.loadEnvFile(file);

  const [, file, query = ''] = process.env.DATABASE_URL?.match(/^file:([^?]+)(\?.*)?$/) ?? [];
  if (!file) throw new Error('DATABASE_URL must start with "file:"');
  // Prisma resolves relative paths from the schema's folder. Absolute from here on, so that the
  // file that is checked and backed up is the file that is pushed to
  const dbPath = path.resolve('prisma', file);
  const url = `file:${dbPath}${query}`;
  process.env.DATABASE_URL = url;

  if (fs.existsSync(dbPath)) {
    const status = prisma(['migrate', 'diff', '--from-url', url, '--to-schema-datamodel', SCHEMA, '--exit-code']);
    if (status !== 0 && status !== 2) throw new Error('Could not compare the database with the schema');
    if (status === 2) {
      const backupPath = await backupDatabase(path.dirname(dbPath), async sql => {
        const args = ['db', 'execute', '--stdin', '--url', url];
        if (prisma(args, { input: sql, stdio: ['pipe', 'inherit', 'inherit'] }) !== 0)
          throw new Error('prisma db execute failed');
      });
      console.log(`Database backed up to ${backupPath}`);
    }
  }

  process.exitCode = prisma(['db', 'push', ...process.argv.slice(2)]) ?? 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
