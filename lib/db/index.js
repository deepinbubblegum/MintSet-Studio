import { PrismaClient } from '@prisma/client';

/**
 * SQLite lets one connection write at a time. Several would compete for its lock and give up after 5 seconds, while
 * the queries of a single one wait in line.
 * @param {string} [url] DATABASE_URL; a connection_limit that it has already stays
 */
export function oneConnection(url) {
  if (!url || /[?&]connection_limit=/.test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}connection_limit=1`;
}

// Inside a $transaction, use only its own client: db would wait for the connection that the transaction holds
const createPrismaClient = () =>
  new PrismaClient({
    datasourceUrl: oneConnection(process.env.DATABASE_URL),
    transactionOptions: { maxWait: 10000 },
    // log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error']
    log: ['error']
  });

const globalForPrisma = globalThis;

export const db = globalForPrisma.prisma || createPrismaClient();

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db;
