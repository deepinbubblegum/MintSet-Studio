import { createHash, randomBytes } from 'crypto';
import { db } from '@/lib/db/index';

const COOKIE = 'easy_dataset_session';
const LIFETIME_SECONDS = 7 * 24 * 60 * 60;

const hashToken = token => createHash('sha256').update(token).digest('hex');
const readToken = request => request.headers.get('cookie')?.match(new RegExp(`(?:^|;)\\s*${COOKIE}=([^;]+)`))?.[1];

/**
 * @param {string} userId
 * @param {object} [tx] a Prisma transaction
 * @returns {Promise<string>} the token for the cookie; only its hash is stored
 */
export async function createSession(userId, tx = db) {
  const token = randomBytes(32).toString('base64url');
  await tx.sessions.create({
    data: { tokenHash: hashToken(token), userId, expiresAt: new Date(Date.now() + LIFETIME_SECONDS * 1000) }
  });
  return token;
}

/**
 * @param {Request} request
 * @returns {Promise<{ id: string, username: string, role: string }|null>}
 */
export async function getSessionUser(request) {
  const token = readToken(request);
  if (!token) return null;
  const session = await db.sessions.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
  if (!session || session.expiresAt <= new Date() || session.user.disabled) return null;
  const { id, username, role } = session.user;
  return { id, username, role };
}

/**
 * @param {Request} request
 * @param {string|null} token null removes the cookie
 * @returns {string} a Set-Cookie value
 */
export function sessionCookie(request, token) {
  const forced = process.env.COOKIE_SECURE;
  const secure = forced === 'true' || (forced !== 'false' && request.headers.get('x-client-proto') === 'https');
  const maxAge = token ? LIFETIME_SECONDS : 0;
  return `${COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/**
 * Ends every session of the user and starts one for this browser.
 * @param {string} userId
 * @param {Request} request
 * @param {object} [tx] a Prisma transaction to join; without one, it opens its own
 * @returns {Promise<string>} the Set-Cookie value for the new session
 */
export async function rotateSession(userId, request, tx) {
  const rotate = async client => {
    await client.sessions.deleteMany({ where: { userId } });
    return createSession(userId, client);
  };
  const token = await (tx ? rotate(tx) : db.$transaction(rotate));
  return sessionCookie(request, token);
}

/** Ends the session that the request came with. */
export async function deleteSession(request) {
  await db.sessions.deleteMany({ where: { tokenHash: hashToken(readToken(request)) } });
}

export async function deleteExpiredSessions() {
  await db.sessions.deleteMany({ where: { expiresAt: { lte: new Date() } } });
}
