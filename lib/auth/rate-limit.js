import { normalizeUsername } from './validation';

const PAIR = { limit: 5, ms: 60 * 1000 };
const IP = { limit: 50, ms: 5 * 60 * 1000 };

/**
 * Counts password attempts in memory, per username + IP and per IP.
 * Call attempt() before checking the password, so parallel guesses cannot slip past.
 * @param {{ now?: () => number, maxEntries?: number }} options maxEntries applies to each of the two counters
 */
export function createLoginLimiter({ now = Date.now, maxEntries = 10000 } = {}) {
  const pairs = new Map();
  const ips = new Map();
  const pairKey = (username, ip) => JSON.stringify([normalizeUsername(username), ip]);

  // Every read moves the entry to the end, so the first one is the longest left alone
  const read = (map, key) => {
    const entry = map.get(key);
    if (!entry) return;
    map.delete(key);
    if (now() >= entry.expiresAt) return;
    map.set(key, entry);
    return entry;
  };

  const makeRoom = map => {
    for (const [key, entry] of map) if (now() >= entry.expiresAt) map.delete(key);
    if (map.size >= maxEntries) map.delete(map.keys().next().value);
  };

  const count = (map, key, entry, { limit, ms }) => {
    if (!entry) {
      if (map.size >= maxEntries) makeRoom(map);
      // Fixed window, not sliding: up to twice the limit can pass in a burst around its edge
      entry = { count: 0, windowEnd: now() + ms, expiresAt: now() + ms };
      map.set(key, entry);
    }
    // The wait starts at the attempt that reaches the limit, not at the first one
    if (++entry.count >= limit) entry.expiresAt = now() + ms;
  };

  return {
    /** @returns {boolean} false when this attempt must be refused; a refused attempt is not counted */
    attempt(username, ip) {
      const key = pairKey(username, ip);
      const pair = read(pairs, key);
      const all = read(ips, ip);
      if (pair?.count >= PAIR.limit || all?.count >= IP.limit) return false;
      count(pairs, key, pair, PAIR);
      count(ips, ip, all, IP);
      return true;
    },

    /** Forgets the username + IP, and takes back from the IP only the attempt that just succeeded. */
    success(username, ip) {
      pairs.delete(pairKey(username, ip));
      const all = read(ips, ip);
      // Back under the limit, the renewal made by the refunded attempt is undone
      if (all?.count && --all.count < IP.limit) all.expiresAt = all.windowEnd;
    }
  };
}

// On globalThis because Next can load a separate copy of this module for each route
export const loginLimiter = (globalThis.easyDatasetLoginLimiter ??= createLoginLimiter());
