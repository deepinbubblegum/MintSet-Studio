import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, test } from 'node:test';

// A throwaway database, never the real one in prisma/ or local-db/
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easy-dataset-auth-'));
process.env.DATABASE_URL = `file:${path.join(dir, 'test.sqlite').replaceAll('\\', '/')}`;
execSync('npx prisma db push --skip-generate', { stdio: 'pipe' });

const { db } = await import('@/lib/db/index');
const { hashPassword, verifyPassword } = await import('../electron/modules/password.cjs');
const { normalizeUsername, isValidPassword, safeRedirect } = await import('@/lib/auth/validation');
const { createLoginLimiter, loginLimiter } = await import('@/lib/auth/rate-limit');
const { createSession, getSessionUser, sessionCookie, rotateSession, deleteExpiredSessions } =
  await import('@/lib/auth/session');

after(async () => {
  await db.$disconnect();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
afterEach(() => delete process.env.COOKIE_SECURE);

const request = (headers = {}) => new Request('http://localhost/', { headers });
const withToken = token => request({ cookie: `other=1; easy_dataset_session=${token}; x=2` });
const addUser = username => db.users.create({ data: { username, passwordHash: 'unused' } });

test('password hashes are salted and verify only the exact password', async () => {
  const hash = await hashPassword(' pass word ');
  assert.match(hash, /^scrypt\$32768\$8\$3\$[\w-]{22}\$[\w-]{86}$/);
  assert.notEqual(await hashPassword(' pass word '), hash);
  assert.equal(await verifyPassword(' pass word ', hash), true);
  for (const wrong of ['pass word', ' Pass word ', '', undefined, 12345678])
    assert.equal(await verifyPassword(wrong, hash), false);
});

test('a missing or broken hash never verifies and never throws', async () => {
  const hash = await hashPassword('password1');
  const parts = hash.split('$');
  const broken = [
    null,
    undefined,
    '',
    'password1',
    'scrypt$32768$8$3$$',
    [...parts.slice(0, 5), ''].join('$'),
    [...parts.slice(0, 5), parts[5].slice(0, 8)].join('$'),
    ['scrypt', 1073741824, ...parts.slice(2)].join('$'),
    ['scrypt', 3, ...parts.slice(2)].join('$')
  ];
  for (const bad of broken) assert.equal(await verifyPassword('password1', bad), false, String(bad));
});

test('a missing account still costs a scrypt run', async () => {
  const hash = await hashPassword('password2');
  const times = { real: [], missing: [] };
  const time = async (list, stored) => {
    const start = performance.now();
    await verifyPassword('password1', stored);
    list.push(performance.now() - start);
  };
  // Interleaved medians, so one busy moment cannot decide the result
  for (let i = 0; i < 5; i++) {
    await time(times.real, hash);
    await time(times.missing, null);
  }
  const median = list => list.sort((x, y) => x - y)[2];
  assert.ok(median(times.missing) > median(times.real) / 3);
});

test('username and password rules', () => {
  assert.equal(normalizeUsername('  Somchai '), 'somchai');
  assert.equal(normalizeUsername('a.b_c-1'), 'a.b_c-1');
  assert.equal(normalizeUsername('a'.repeat(32)), 'a'.repeat(32));
  for (const bad of ['ab', 'a'.repeat(33), '.ab', '_ab', 'a b', 'ab\nc', 'สมชาย', '', null, undefined, 123, ['abc']])
    assert.equal(normalizeUsername(bad), null, String(bad));

  for (const good of ['12345678', ' '.repeat(8), 'x'.repeat(128)]) assert.equal(isValidPassword(good), true);
  for (const bad of ['1234567', 'x'.repeat(129), null, undefined, 123456789, ['12345678']])
    assert.equal(isValidPassword(bad), false, String(bad));
});

test('redirect targets stay inside the app', () => {
  const bad = [
    '//evil.test',
    '/\\evil.test',
    '/\t/evil.test',
    '/\n/evil.test',
    '/a\u0000',
    '/a\\b',
    '/.//evil.test',
    '/x/..//evil.test',
    '/%2e//evil.test',
    'https://evil.test',
    'javascript:x',
    'projects',
    ' /projects',
    '',
    null,
    undefined,
    ['/projects']
  ];
  for (const value of bad) assert.equal(safeRedirect(value), '/', JSON.stringify(value));
  for (const good of ['/', '/projects/x?y=1', '/projects/x?next=//evil.test#a', '/projects/ก'])
    assert.equal(safeRedirect(good), good);
});

/** A limiter on a hand-cranked clock. */
function limiter(options) {
  const clock = { time: 0 };
  return { clock, ...createLoginLimiter({ now: () => clock.time, ...options }) };
}
/** How many of `count` attempts are let through. */
const allowed = (l, count, username, ip) =>
  Array.from({ length: count }, () => l.attempt(username, ip)).filter(Boolean).length;

test('five attempts per username and IP, then one minute', () => {
  const l = limiter();
  assert.equal(allowed(l, 4, 'somchai', '1.1.1.1'), 4);
  l.clock.time = 59_000;
  assert.equal(allowed(l, 3, 'somchai', '1.1.1.1'), 1);
  // Case and padding are the same account
  assert.equal(l.attempt(' SomChai ', '1.1.1.1'), false);
  assert.equal(l.attempt('somchai', '2.2.2.2'), true);
  assert.equal(l.attempt('malee', '1.1.1.1'), true);
  // The wait runs from the fifth attempt, and refused attempts do not extend it
  l.clock.time = 59_000 + 59_999;
  assert.equal(l.attempt('somchai', '1.1.1.1'), false);
  l.clock.time = 59_000 + 60_000;
  assert.equal(allowed(l, 6, 'somchai', '1.1.1.1'), 5);
});

test('fifty attempts per IP, then five minutes', () => {
  const l = limiter();
  for (let i = 0; i < 49; i++) assert.equal(l.attempt(`user${i}`, 'ip'), true);
  l.clock.time = 299_000;
  assert.equal(l.attempt('user49', 'ip'), true);
  assert.equal(l.attempt('user50', 'ip'), false);
  assert.equal(l.attempt('user50', 'other'), true);
  l.clock.time = 299_000 + 299_999;
  assert.equal(l.attempt('user50', 'ip'), false);
  l.clock.time = 299_000 + 300_000;
  assert.equal(l.attempt('user50', 'ip'), true);
});

test('attempts refused for one name do not use up the IP limit', () => {
  const l = limiter();
  assert.equal(allowed(l, 100, 'somchai', 'ip'), 5);
  for (let i = 0; i < 45; i++) assert.equal(l.attempt(`user${i}`, 'ip'), true);
  assert.equal(l.attempt('user45', 'ip'), false);
});

test('success clears the pair but gives the IP back only that attempt', () => {
  const l = limiter();
  assert.equal(allowed(l, 5, 'somchai', 'ip'), 5);
  l.success('Somchai', 'ip');
  assert.equal(allowed(l, 6, 'somchai', 'ip'), 5);
  // 9 so far: 5 + 5, less the one given back
  for (let i = 0; i < 40; i++) assert.equal(l.attempt(`user${i}`, 'ip'), true);
  for (let i = 0; i < 10; i++) {
    assert.equal(l.attempt('owner', 'ip'), true);
    l.success('owner', 'ip');
  }
  assert.equal(l.attempt('last', 'ip'), true);
  assert.equal(l.attempt('more', 'ip'), false);
  l.success('nobody', 'unknown');
  assert.equal(allowed(l, 6, 'nobody', 'unknown'), 5);
});

test('successful logins do not keep old IP failures alive', () => {
  const l = limiter();
  for (let i = 0; i < 49; i++) assert.equal(l.attempt(`user${i}`, 'ip'), true);
  l.clock.time = 240_000;
  assert.equal(l.attempt('owner', 'ip'), true);
  l.success('owner', 'ip');
  l.clock.time = 300_000;
  for (let i = 0; i < 50; i++) assert.equal(l.attempt(`later${i}`, 'ip'), true);
  assert.equal(l.attempt('later50', 'ip'), false);
});

test('a refund does not shorten a block that 50 failures earn', () => {
  const l = limiter();
  for (let i = 0; i < 49; i++) l.attempt(`user${i}`, 'ip');
  l.clock.time = 240_000;
  assert.equal(l.attempt('owner', 'ip'), true);
  l.success('owner', 'ip');
  assert.equal(l.attempt('user49', 'ip'), true);
  l.clock.time = 240_000 + 299_999;
  assert.equal(l.attempt('user50', 'ip'), false);
  l.clock.time = 240_000 + 300_000;
  assert.equal(l.attempt('user50', 'ip'), true);
});

test('at most 10,000 entries, oldest out first', () => {
  for (const [others, stillBlocked] of [
    [9_999, true],
    [10_000, false]
  ]) {
    const l = limiter();
    assert.equal(allowed(l, 5, 'target', 'ip'), 5);
    for (let i = 0; i < others; i++) l.attempt(`user${i}`, `ip${i}`);
    assert.equal(l.attempt('target', 'ip'), !stillBlocked);
  }
});

test('a full limiter drops expired entries before live ones', () => {
  const l = limiter({ maxEntries: 3 });
  assert.equal(allowed(l, 5, 'target', 'ip'), 5);
  l.clock.time = 30_000;
  l.attempt('old', 'a');
  l.clock.time = 50_000;
  l.attempt('target', 'ip'); // refused, but it keeps the entry from being the oldest
  l.attempt('new', 'b');
  l.attempt('newer', 'c'); // full: "old" goes, not the account under attack
  assert.equal(l.attempt('target', 'ip'), false);

  const m = limiter({ maxEntries: 2 });
  assert.equal(allowed(m, 5, 'target', 'ip'), 5);
  m.clock.time = 30_000;
  assert.equal(allowed(m, 5, 'other', 'a'), 5);
  m.attempt('target', 'ip'); // now "other" is the oldest, but only "target" has expired
  m.clock.time = 60_000;
  m.attempt('new', 'b');
  assert.equal(m.attempt('other', 'a'), false);
});

test('the app shares one limiter', () => {
  assert.equal(globalThis.easyDatasetLoginLimiter, loginLimiter);
});

test('the database holds only a hash of the session token, for 7 days', async () => {
  const user = await addUser('hashed');
  const before = Date.now();
  const token = await createSession(user.id);
  assert.match(token, /^[\w-]{43}$/);

  const [row] = await db.sessions.findMany({ where: { userId: user.id } });
  assert.equal(row.tokenHash, createHash('sha256').update(token).digest('hex'));
  assert.ok(!JSON.stringify(row).includes(token));
  const week = 7 * 24 * 60 * 60 * 1000;
  assert.ok(row.expiresAt - before >= week && row.expiresAt - Date.now() <= week);

  assert.deepEqual(await getSessionUser(withToken(token)), { id: user.id, username: 'hashed', role: 'user' });
  for (const other of [
    request(),
    withToken(''),
    withToken(row.tokenHash),
    withToken(`${token}x`),
    request({ cookie: `not_easy_dataset_session=${token}` })
  ])
    assert.equal(await getSessionUser(other), null);
});

test('expired sessions and disabled accounts get nothing', async () => {
  const user = await addUser('expiring');
  const expired = await createSession(user.id);
  await db.sessions.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1) } });
  const live = await createSession(user.id);
  assert.equal(await getSessionUser(withToken(expired)), null);

  await deleteExpiredSessions();
  assert.equal(await db.sessions.count({ where: { userId: user.id } }), 1);
  assert.ok(await getSessionUser(withToken(live)));

  await db.users.update({ where: { id: user.id }, data: { disabled: true } });
  assert.equal(await getSessionUser(withToken(live)), null);
});

test('rotating ends every old token of that user only', async () => {
  const user = await addUser('rotating');
  const other = await addUser('bystander');
  const old = [await createSession(user.id), await createSession(user.id)];
  const kept = await createSession(other.id);

  const cookie = await rotateSession(user.id, request({ 'x-client-proto': 'https' }));
  assert.match(cookie, /; Secure$/);
  const token = cookie.match(/^easy_dataset_session=([^;]+)/)[1];

  for (const gone of old) assert.equal(await getSessionUser(withToken(gone)), null);
  assert.equal((await getSessionUser(withToken(token))).id, user.id);
  assert.equal((await getSessionUser(withToken(kept))).id, other.id);
  assert.equal(await db.sessions.count({ where: { userId: user.id } }), 1);
});

test('a failed rotation keeps the old sessions', async t => {
  const user = await addUser('kept');
  const token = await createSession(user.id);
  await db.$executeRawUnsafe(
    `CREATE TRIGGER no_session BEFORE INSERT ON Sessions BEGIN SELECT RAISE(ABORT, 'no'); END`
  );
  t.mock.method(console, 'log', () => {}); // Prisma logs the failure this test causes
  try {
    await assert.rejects(rotateSession(user.id, request()));
  } finally {
    await db.$executeRawUnsafe('DROP TRIGGER no_session');
  }
  assert.ok(await getSessionUser(withToken(token)));
});

test('rotating inside a transaction is undone with it', async () => {
  const user = await addUser('atomic');
  const token = await createSession(user.id);
  let cookie;
  await assert.rejects(
    db.$transaction(async tx => {
      await tx.users.update({ where: { id: user.id }, data: { passwordHash: 'changed' } });
      cookie = await rotateSession(user.id, request(), tx);
      throw new Error('later step failed');
    }),
    /later step failed/
  );
  assert.ok(await getSessionUser(withToken(token)));
  assert.equal(await getSessionUser(request({ cookie: cookie.split(';')[0] })), null);
  assert.equal((await db.users.findUnique({ where: { id: user.id } })).passwordHash, 'unused');

  cookie = await db.$transaction(tx => rotateSession(user.id, request(), tx));
  assert.equal(await getSessionUser(withToken(token)), null);
  assert.ok(await getSessionUser(request({ cookie: cookie.split(';')[0] })));
});

test('cookie attributes, with Secure from COOKIE_SECURE first', () => {
  const http = request();
  const https = request({ 'x-client-proto': 'https' });
  const base = 'easy_dataset_session=t; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800';
  assert.equal(sessionCookie(http, 't'), base);
  assert.equal(sessionCookie(https, 't'), `${base}; Secure`);
  assert.equal(sessionCookie(request({ 'x-forwarded-proto': 'https' }), 't'), base);
  assert.equal(sessionCookie(http, null), 'easy_dataset_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');

  process.env.COOKIE_SECURE = 'true';
  assert.equal(sessionCookie(http, 't'), `${base}; Secure`);
  process.env.COOKIE_SECURE = 'false';
  assert.equal(sessionCookie(https, 't'), base);
  process.env.COOKIE_SECURE = '';
  assert.equal(sessionCookie(https, 't'), `${base}; Secure`);
});
