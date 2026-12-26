const { randomBytes, scrypt, timingSafeEqual } = require('crypto');
const { promisify } = require('util');

const derive = promisify(scrypt);
const COST = { N: 32768, r: 8, p: 3 };
const KEY_BYTES = 64;
// N=32768, r=8 needs just over Node's 32 MB default
const MAX_MEMORY = 64 * 1024 * 1024;

const run = (password, salt, cost) => derive(password, salt, KEY_BYTES, { ...cost, maxmem: MAX_MEMORY });

/**
 * @param {string} password
 * @returns {Promise<string>} "scrypt$N$r$p$salt$key", so the cost can be raised without locking anyone out
 */
async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await run(password, salt, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/**
 * @param {string} password
 * @param {string|null} hash null when there is no such account; scrypt still runs so the answer takes as long
 * @returns {Promise<boolean>}
 */
async function verifyPassword(password, hash) {
  const [scheme, N, r, p, salt, key] = String(hash).split('$');
  const expected = Buffer.from(key || '', 'base64url');
  const input = typeof password === 'string' ? password : '';
  if (scheme === 'scrypt' && expected.length === KEY_BYTES) {
    try {
      const actual = await run(input, Buffer.from(salt, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) });
      return timingSafeEqual(actual, expected) && input === password;
    } catch {
      // Unusable cost numbers in a damaged hash
    }
  }
  await run(input, Buffer.alloc(16), COST);
  return false;
}

/**
 * Sets a new password and ends every session of the account.
 * @param {import('@prisma/client').PrismaClient} db
 * @param {string} userId
 * @param {string} [password] a random one by default
 * @returns {Promise<string>} the new password
 */
async function resetPassword(db, userId, password = randomBytes(12).toString('base64url')) {
  const passwordHash = await hashPassword(password);
  await db.$transaction([
    db.users.update({ where: { id: userId }, data: { passwordHash } }),
    db.sessions.deleteMany({ where: { userId } })
  ]);
  return password;
}

module.exports = { hashPassword, resetPassword, verifyPassword };
