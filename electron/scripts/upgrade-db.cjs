// Usage: node upgrade-db.cjs <database file> <sql.json> <backup folder>
const { upgradeDatabase } = require('../modules/db-upgrade.cjs');

const [dbPath, sqlPath, backupDir] = process.argv.slice(2);

upgradeDatabase({ dbPath, sqlPath, backupDir }).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
