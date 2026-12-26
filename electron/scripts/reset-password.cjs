// Usage: node reset-password.cjs <username> [--stdin]
// Sets a new password and ends every session of that account. Prints a random password, or with
// --stdin reads one from standard input: an argument would show in the process list.
const fs = require('fs');
const path = require('path');
const { resetPassword } = require('../modules/password.cjs');

async function main() {
  const [name, option, ...rest] = process.argv.slice(2);
  if (!name || (option && option !== '--stdin') || rest.length > 0)
    throw new Error('Usage: npm run reset-password -- <username> [--stdin]');

  const fromStdin = option === '--stdin';
  const chosen = fromStdin ? fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '') : undefined;
  // The same rule as isValidPassword in lib/auth, which the Docker image does not contain
  if (fromStdin && (chosen.length < 8 || chosen.length > 128))
    throw new Error('The password needs 8 to 128 characters');

  // The database the app uses; variables that are already set win
  const envFile = path.join(__dirname, '../../.env');
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const { PrismaClient } = require('@prisma/client');
  const db = new PrismaClient();
  try {
    const username = name.trim().toLowerCase();
    const user = await db.users.findUnique({ where: { username } });
    if (!user) throw new Error(`There is no account named "${username}"`);
    const password = await resetPassword(db, user.id, chosen);
    console.log(`"${username}" has a new password and is logged out everywhere.`);
    if (!fromStdin) console.log(`New password: ${password}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
