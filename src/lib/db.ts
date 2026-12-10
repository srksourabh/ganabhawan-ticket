import { neon, Pool as NeonPool } from '@neondatabase/serverless';
import { AppError } from './errors';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- row shapes vary by query
type QueryRow = Record<string, any>;

type Queryable = {
  query: <T = QueryRow>(sql: string, values?: unknown[]) => Promise<{ rows: T[] }>;
};

export type Client = Queryable & { release: () => void };

/** A client as the drivers hand it out: release(true) destroys a broken connection instead of reusing it. */
type RawClient = Queryable & { release: (destroy?: boolean | Error) => void };

type PoolLike = Queryable & {
  connect: () => Promise<Client>;
  end: () => Promise<void>;
};

const globalDb = globalThis as unknown as {
  festivalHttpSql?: ReturnType<typeof neon>;
  festivalPgPool?: import('pg').Pool;
};

function loadLocalEnv() {
  if (typeof process === 'undefined') return;
  try {
    // Fill missing vars from .env.local; do not override Worker/runtime secrets.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { config } = require('dotenv') as typeof import('dotenv');
    // ENV_FILE selects the environment for operator scripts (e.g. .env.production).
    config({ path: process.env.ENV_FILE || '.env.local', quiet: true });
  } catch {
    // dotenv unavailable in some edge builds
  }
}

loadLocalEnv();

function connectionString() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return url;
}

function isNeonUrl(url: string) {
  return url.includes('neon.tech');
}

function prefersNeonHttp() {
  return isNeonUrl(process.env.DATABASE_URL || '');
}

function getHttpSql() {
  if (!globalDb.festivalHttpSql) {
    globalDb.festivalHttpSql = neon(connectionString(), {
      fetchOptions: { cache: 'no-store' },
    });
  }
  return globalDb.festivalHttpSql;
}

// --- connection failures -----------------------------------------------------------------------

/**
 * The database could not be reached, or the connection was lost. `outcomeUnknown` = it was lost
 * while COMMIT was in flight, so the transaction may or may not have been saved: callers must never
 * report success (or failure) for it — the client checks, or retries with the same idempotency key.
 * Otherwise nothing was saved (an interrupted transaction is rolled back by the server).
 */
export class DatabaseUnavailableError extends AppError {
  /** The driver's original error, for diagnostics (never shown to users). */
  readonly cause: unknown;
  constructor(public outcomeUnknown = false, cause?: unknown) {
    super(503, outcomeUnknown
      ? 'The connection was lost while saving, so the result could not be confirmed. Check before trying again; repeating the same request is safe.'
      : 'The service is temporarily unavailable. Nothing was saved. Please try again in a moment.',
    outcomeUnknown ? 'OUTCOME_UNKNOWN' : 'DB_UNAVAILABLE');
    this.cause = cause;
  }
}

const CONNECTION_CODES = new Set([
  '08000', '08001', '08003', '08004', '08006', '08007', // connection exceptions
  '57P01', '57P02', '57P03', // admin/crash shutdown, cannot connect now
  '53300', // too many connections
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
]);
const CONNECTION_MESSAGE = /connection terminated|terminating connection|connection error|timeout exceeded when trying to connect|socket hang up|websocket|fetch failed|server closed the connection|connection.*(reset|refused|closed)/i;

/** Whether an error means "the database connection failed" (as opposed to a query or data error). */
export function isConnectionError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 3 || error instanceof AppError) return false;
  const e = error as { code?: unknown; message?: unknown; cause?: unknown; sourceError?: unknown };
  if (typeof e.code === 'string' && CONNECTION_CODES.has(e.code)) return true;
  if (isTimeout(error)) return true;
  if (typeof e.message === 'string' && CONNECTION_MESSAGE.test(e.message)) return true;
  return isConnectionError(e.sourceError, depth + 1) || isConnectionError(e.cause, depth + 1);
}

/** Logs a connection problem without credentials, SQL values or customer data. */
function logConnectionProblem(context: string, error: unknown) {
  const e = (error ?? {}) as { code?: unknown; message?: unknown };
  const message = String(e.message ?? error).replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgres://[redacted]').slice(0, 200);
  console.warn(`[db] ${context}: ${typeof e.code === 'string' ? e.code + ' ' : ''}${message}`);
}

type ErrorEmitter = { on: (event: 'error', listener: (error: Error) => void) => unknown };
type GuardablePool = { on(event: 'error', listener: (error: Error) => void): unknown; on(event: 'connect', listener: (client: ErrorEmitter) => void): unknown };

/**
 * A dying connection emits 'error' — on the pool while idle, on the client itself while checked
 * out. With no listener either one crashes a Node process ("Connection terminated unexpectedly").
 * Both are logged here; the failing query (if any) still rejects and is handled by its caller.
 */
function guardPool<P extends GuardablePool>(pool: P): P {
  pool.on('error', (error) => logConnectionProblem('idle connection lost (will reconnect on next use)', error));
  pool.on('connect', (client) => { client.on('error', (error) => logConnectionProblem('connection lost', error)); });
  return pool;
}

function neonPool() {
  return guardPool(new NeonPool({ connectionString: connectionString(), max: 1 }));
}

async function getPgPool() {
  if (!globalDb.festivalPgPool) {
    const pg = await import('pg');
    globalDb.festivalPgPool = guardPool(new pg.default.Pool({
      connectionString: connectionString(),
      max: Number(process.env.DB_POOL_MAX ?? 5),
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 20000,
    }));
  }
  return globalDb.festivalPgPool;
}

/** Acquires a connection; a failure to connect is "unavailable" (nothing was attempted). */
async function connect<C>(open: () => Promise<C>): Promise<C> {
  try {
    return await open();
  } catch (error) {
    if (isConnectionError(error)) {
      logConnectionProblem('could not connect', error);
      throw new DatabaseUnavailableError(false, error);
    }
    throw error;
  }
}

/**
 * Runs `fn` inside BEGIN … COMMIT on one connection. Atomic: any error rolls back. A lost
 * connection becomes DatabaseUnavailableError — outcome unknown only if it was lost during COMMIT.
 * No automatic retry: the caller's idempotency key makes a client retry safe. A broken connection
 * is destroyed, never returned to the pool.
 */
async function runInTransaction<T>(client: RawClient, prelude: (c: RawClient) => Promise<void>, fn: (client: Client) => Promise<T>, done: () => Promise<void> | void): Promise<T> {
  let broken = false;
  let committing = false;
  try {
    await prelude(client);
    const result = await fn(wrapClient(client, () => undefined));
    committing = true;
    await client.query('COMMIT');
    return result;
  } catch (error) {
    if (!(committing && isConnectionError(error))) {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true; // the connection is dead: the server has already rolled back
      }
    }
    if (isConnectionError(error)) {
      broken = true;
      logConnectionProblem(committing ? 'connection lost during COMMIT (outcome unknown)' : 'connection lost (rolled back)', error);
      throw new DatabaseUnavailableError(committing, error);
    }
    throw error;
  } finally {
    client.release(broken ? true : undefined);
    await done();
  }
}

/**
 * Upper bound for one Neon HTTP query. Without it a stalled fetch hangs the
 * request (and a cron tick) indefinitely. It must exceed a Neon cold start
 * (compute waking from scale-to-zero, ~1–5 s) and the longest lock wait a
 * statement can see (withSerialLock's 20 s lock_timeout).
 */
export const DB_QUERY_TIMEOUT_MS = Number(process.env.DB_QUERY_TIMEOUT_MS ?? 25000);

function isTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true;
  // The Neon driver wraps fetch failures in NeonDbError with the cause in sourceError.
  return isTimeout((error as { sourceError?: unknown }).sourceError);
}

async function withRetry<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      last = error;
      // A timed-out statement may still run on the server: never send it twice.
      if (attempt === attempts - 1 || isTimeout(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));
    }
  }
  throw last;
}

function wrapClient(client: Queryable, release: () => void): Client {
  return {
    query: (sql, values = []) => client.query(sql, values),
    release,
  };
}

/**
 * One statement outside a transaction. A lost connection is DatabaseUnavailableError (503): a
 * TIMEOUT means the statement may have run (OUTCOME_UNKNOWN, never retried); a failure to reach
 * the database at all is DB_UNAVAILABLE (fetch errors are retried up to 3 times first, as before).
 */
export async function query<T = QueryRow>(sql: string, values: unknown[] = []): Promise<T[]> {
  try {
    if (prefersNeonHttp()) {
      const rows = await withRetry(() =>
        getHttpSql().query(sql, values, { fetchOptions: { signal: AbortSignal.timeout(DB_QUERY_TIMEOUT_MS) } }),
      );
      return rows as T[];
    }
    const pool = await getPgPool();
    return (await pool.query(sql, values)).rows as T[];
  } catch (error) {
    if (isConnectionError(error)) {
      const unknown = isTimeout(error) || isTimeout((error as { sourceError?: unknown }).sourceError);
      logConnectionProblem(unknown ? 'query timed out (outcome unknown)' : 'query failed', error);
      throw new DatabaseUnavailableError(unknown, error);
    }
    throw error;
  }
}

export async function transaction<T>(fn: (client: Client) => Promise<T>, commerce = false): Promise<T> {
  const prelude = async (c: RawClient) => {
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout = '10s'");
    if (commerce) await c.query("SELECT pg_advisory_xact_lock(hashtext('festival-commerce'))");
  };
  if (prefersNeonHttp()) {
    const pool = neonPool();
    const client = await connect(() => pool.connect());
    return runInTransaction(client as unknown as RawClient, prelude, fn, () => pool.end().catch(() => undefined));
  }
  const pool = await getPgPool();
  const client = await connect(() => pool.connect());
  return runInTransaction(client as unknown as RawClient, prelude, fn, () => undefined);
}

/**
 * Serialises a critical section per key across processes, including external
 * HTTP calls made inside it. Uses a TRANSACTION-scoped advisory lock inside an
 * explicit transaction: a pooler in transaction mode (Neon's pooled URL,
 * PgBouncer) keeps a transaction on one backend, and the lock is released by
 * COMMIT/ROLLBACK or by the server if the connection dies, so it can neither
 * leak nor be silently shared. Writes made through `client` commit together at
 * the end; callers must stay idempotent if that commit fails after an external
 * side effect (both callers re-discover provider objects by receipt/notes).
 */
export async function withSerialLock<T>(key: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const prelude = async (c: RawClient) => {
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout = '20s'");
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
  };
  if (prefersNeonHttp()) {
    const pool = neonPool();
    const client = await connect(() => pool.connect());
    return runInTransaction(client as unknown as RawClient, prelude, fn, () => pool.end().catch(() => undefined));
  }
  const pool = await getPgPool();
  const client = await connect(() => pool.connect());
  return runInTransaction(client as unknown as RawClient, prelude, fn, () => undefined);
}

export async function one<T = QueryRow>(client: Client, sql: string, values: unknown[] = []): Promise<T | undefined> {
  return (await client.query<T>(sql, values)).rows[0];
}

export const pool: PoolLike = {
  query: async (sql, values = []) => ({ rows: await query(sql, values) }),
  connect: async () => {
    if (prefersNeonHttp()) {
      const single = neonPool();
      const client = await connect(() => single.connect());
      return wrapClient(client, () => {
        client.release();
        void single.end().catch(() => undefined);
      });
    }
    const pgPool = await getPgPool();
    const client = await connect(() => pgPool.connect());
    return wrapClient(client, () => client.release());
  },
  end: async () => {
    if (globalDb.festivalPgPool) {
      await globalDb.festivalPgPool.end();
      globalDb.festivalPgPool = undefined;
    }
  },
};
