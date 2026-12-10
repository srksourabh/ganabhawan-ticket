/**
 * Fail-closed checks for the QR rehearsal generator (scripts/rehearsal/generate.ts).
 *
 * The generator writes bookings, payments and staff accounts, so it must only ever touch a
 * throwaway LOCAL database that was created for rehearsal. NODE_ENV is NOT relied upon. Before any
 * write, every one of these must hold:
 *   1. REHEARSAL_CONFIRM=isolated-local-rehearsal is set explicitly.
 *   2. REHEARSAL_DATABASE_URL is a postgres URL on a loopback host (127.0.0.1 / localhost / ::1),
 *      names a database called rehearsal_<something>, and mentions no hosted provider.
 *   3. The shell is not a production or Cloudflare execution environment, and any DATABASE_URL /
 *      DIRECT_DATABASE_URL already in the shell is loopback too (never a production URL).
 *   4. After connecting: the server reports that same database name, a loopback (or socket)
 *      address, and the database carries the rehearsal marker table written when it was created
 *      by `--reset` (a production database never has it).
 * The generator then points DATABASE_URL and DIRECT_DATABASE_URL at the rehearsal database itself,
 * so .env.local (which may name production) is never consulted.
 */
export const REHEARSAL_CONFIRM_VALUE = 'isolated-local-rehearsal';
export const REHEARSAL_MARKER_TABLE = 'rehearsal_environment_marker';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const HOSTED = /neon\.tech|neon\.build|amazonaws\.com|supabase|render\.com|railway|heroku|azure|googleapis|cloudsql|aiven|timescale|crunchy|planetscale|cockroach/i;
const NAME = /^rehearsal_[a-z0-9_]{1,40}$/;

export class RehearsalRefused extends Error {
  constructor(reason: string) {
    super(`Rehearsal refused: ${reason}`);
  }
}

export interface RehearsalTarget {
  url: string;
  host: string;
  port: string;
  database: string;
  /** The same server's maintenance database, used only to (re)create the rehearsal database. */
  maintenanceUrl: string;
}

function isLoopback(host: string) {
  return LOOPBACK.has(host.toLowerCase());
}

/** Checks 1–3 (no connection yet). Returns the target or throws RehearsalRefused. */
export function rehearsalTarget(env: Record<string, string | undefined>): RehearsalTarget {
  if (env.REHEARSAL_CONFIRM !== REHEARSAL_CONFIRM_VALUE) {
    throw new RehearsalRefused(`set REHEARSAL_CONFIRM=${REHEARSAL_CONFIRM_VALUE} to confirm an isolated local rehearsal database.`);
  }
  const raw = (env.REHEARSAL_DATABASE_URL ?? '').trim();
  if (!raw) throw new RehearsalRefused('REHEARSAL_DATABASE_URL is not set.');
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new RehearsalRefused('REHEARSAL_DATABASE_URL is not a valid URL.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') throw new RehearsalRefused('REHEARSAL_DATABASE_URL must be a postgres:// URL.');
  if (HOSTED.test(raw)) throw new RehearsalRefused('REHEARSAL_DATABASE_URL names a hosted database provider.');
  if (!isLoopback(parsed.hostname)) throw new RehearsalRefused(`database host ${parsed.hostname} is not a loopback address.`);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!NAME.test(database)) throw new RehearsalRefused('the database name must look like rehearsal_<name> (lowercase letters, digits, underscores).');

  const deploy = (env.DEPLOY_ENV ?? '').trim().toLowerCase();
  if (deploy === 'production' || deploy === 'staging') throw new RehearsalRefused(`DEPLOY_ENV=${deploy} in this shell.`);
  if ((env.NODE_ENV ?? '').trim().toLowerCase() === 'production') throw new RehearsalRefused('NODE_ENV=production in this shell.');
  if ((env.APP_MODE ?? '').trim().toLowerCase() === 'live') throw new RehearsalRefused('APP_MODE=live in this shell.');
  for (const key of ['CF_PAGES', 'CF_WORKER', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'WORKERS_CI', 'VERCEL', 'VERCEL_ENV']) {
    if (env[key]) throw new RehearsalRefused(`${key} is set: this looks like a deployment environment.`);
  }
  for (const key of ['DATABASE_URL', 'DIRECT_DATABASE_URL']) {
    const value = env[key]?.trim();
    if (!value) continue;
    let host = '';
    try { host = new URL(value).hostname; } catch { throw new RehearsalRefused(`${key} in this shell is not a valid URL.`); }
    if (!isLoopback(host) || HOSTED.test(value)) throw new RehearsalRefused(`${key} in this shell points at a non-local database; unset it first.`);
  }

  const maintenance = new URL(raw);
  maintenance.pathname = '/postgres';
  return { url: raw, host: parsed.hostname, port: parsed.port || '5432', database, maintenanceUrl: maintenance.toString() };
}

/** Check 4, with what the connected server reports. */
export function assertConnectedTarget(target: RehearsalTarget, seen: { database: string; serverAddress: string | null; marker: boolean }) {
  if (seen.database !== target.database) throw new RehearsalRefused(`connected to database ${seen.database}, expected ${target.database}.`);
  const addr = (seen.serverAddress ?? '').replace(/\/\d+$/, '');
  if (addr && !['127.0.0.1', '::1'].includes(addr)) throw new RehearsalRefused(`the server reports address ${addr}, not loopback.`);
  if (!seen.marker) throw new RehearsalRefused(`database ${seen.database} has no ${REHEARSAL_MARKER_TABLE}: it was not created by the rehearsal generator (run with --reset).`);
}
