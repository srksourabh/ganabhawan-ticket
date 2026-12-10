/**
 * Temporary HTTPS server for the QR rehearsal on real phones, on the LOCAL NETWORK ONLY.
 *
 *   REHEARSAL_CONFIRM=isolated-local-rehearsal \
 *   REHEARSAL_DATABASE_URL=postgres://user:pass@127.0.0.1:5432/rehearsal_ganabhawan \
 *   npx tsx scripts/rehearsal/serve.ts            # optional: --ip 192.168.1.20 --port 3443
 *
 * - Same fail-closed guard as the generator, plus the rehearsal marker check, before starting.
 * - Binds to this computer's private LAN address only (never 0.0.0.0, never a public tunnel).
 *   Phones on the same Wi-Fi open https://<LAN-IP>:<port>. Nothing is reachable from the internet
 *   unless someone deliberately forwards the port on the router — do not.
 * - HTTPS with a throwaway local certificate authority made by openssl under
 *   docs/physical-ticket-handover/rehearsal/.local/https/ (gitignored). Install rehearsal-ca.crt on
 *   the test phones (see 14-REAL-DEVICE-REHEARSAL-GUIDE.md) so the camera works without warnings.
 * - The server is configured like the live site (so tickets are judged exactly as in production:
 *   live-paid = valid) but every value from .env.local that could reach a real service is
 *   overridden: the rehearsal database only, a synthetic live key id WITHOUT secrets (so online
 *   sales and payments are refused: nothing can be bought or charged), no email/SMS keys,
 *   placeholder Clerk keys naming no real instance. Staff sign-in, the handover desk, the admin
 *   dashboard and the logs work; the door page shows the physical-ticket-only notice (its API
 *   refuses QR entry, as in production); customer purchase pages do not.
 * - Staff must sign in (scanner/admin accounts printed by the generator). Stop with Ctrl+C.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { REHEARSAL_MARKER_TABLE, assertConnectedTarget, rehearsalTarget } from './guard';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HTTPS_DIR = join(ROOT, 'docs', 'physical-ticket-handover', 'rehearsal', '.local', 'https');
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

let target;
try {
  target = rehearsalTarget(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}
const c = new pg.Client({ connectionString: target.url });
await c.connect();
const seen = (await c.query<{ db: string; addr: string | null; marker: boolean }>(
  'SELECT current_database() db, inet_server_addr()::text addr, to_regclass($1) IS NOT NULL marker', [REHEARSAL_MARKER_TABLE])).rows[0];
await c.end();
assertConnectedTarget(target, { database: seen.db, serverAddress: seen.addr, marker: seen.marker });

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const lanIps = Object.values(networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal && PRIVATE.test(n.address)).map((n) => n!.address);
const ip = arg('--ip') ?? lanIps[0];
if (!ip || !PRIVATE.test(ip)) {
  console.error(`No private LAN IPv4 address found (found: ${lanIps.join(', ') || 'none'}). Connect to Wi-Fi or pass --ip <private address>.`);
  process.exit(2);
}
const port = arg('--port') ?? '3443';

// Throwaway CA + server certificate for this LAN address (regenerated when the address changes).
mkdirSync(HTTPS_DIR, { recursive: true });
const ca = join(HTTPS_DIR, 'rehearsal-ca.crt');
const caKey = join(HTTPS_DIR, 'rehearsal-ca.key');
const cert = join(HTTPS_DIR, `server-${ip}.crt`);
const key = join(HTTPS_DIR, `server-${ip}.key`);
const openssl = (args: string[]) => {
  const r = spawnSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`openssl failed (is OpenSSL installed? Git for Windows includes it): ${r.stderr}`);
};
if (!existsSync(ca)) {
  openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-keyout', caKey, '-out', ca, '-subj', '/CN=Ganabhawan Rehearsal Local CA (temporary)',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
}
if (!existsSync(cert)) {
  const ext = join(HTTPS_DIR, `server-${ip}.ext`);
  writeFileSync(ext, `basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:${ip},DNS:localhost,IP:127.0.0.1\n`);
  const csr = join(HTTPS_DIR, `server-${ip}.csr`);
  openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', csr, '-subj', `/CN=${ip}`]);
  openssl(['x509', '-req', '-in', csr, '-CA', ca, '-CAkey', caKey, '-CAcreateserial', '-days', '30', '-out', cert, '-extfile', ext]);
}

const url = `https://${ip}:${port}`;
const env: Record<string, string | undefined> = {
  ...process.env,
  DATABASE_URL: target.url,
  DIRECT_DATABASE_URL: target.url,
  APP_URL: url,
  APP_MODE: 'live',
  DEPLOY_ENV: 'production',
  PAYMENT_PROVIDER: 'razorpay',
  RAZORPAY_KEY_ID: 'rzp_live_rehearsalonly0',
  RAZORPAY_KEY_SECRET: '',
  RAZORPAY_WEBHOOK_SECRET: '',
  OTP_PROVIDER: 'email',
  SESSION_SECRET: process.env.REHEARSAL_SESSION_SECRET ?? 'rehearsal-session-secret-0123456789abcdef',
  CREDENTIAL_KEY: process.env.REHEARSAL_CREDENTIAL_KEY ?? 'rehearsal-credential-key-0123456789abcdef',
  CRON_SECRET: 'rehearsal-cron-secret-0123',
  ALLOW_PUBLIC_SALES: 'true',
  // The festival's entry policy, exactly as production runs by default: physical tickets only.
  ENTRY_POLICY: '',
  HTTPSMS_API_KEY: '', HTTPSMS_FROM: '', RESEND_API_KEY: '', EMAIL_FROM: 'tickets@example.test', TICKET_COPY_EMAIL: 'off', SMS_PROVIDER: '',
  COMPOSIO_API_KEY: '', COMPOSIO_CONNECTED_ACCOUNT_ID: '', COMPOSIO_TEST_USER_ID: '', COMPOSIO_USER_ID: '',
  ADMIN_EMAIL: '', ADMIN_NAME: '', ADMIN_PASSWORD: '', ADMIN_USERNAME: '',
  // Placeholder Clerk keys (they name example.org, no real instance); staff sign-in does not use Clerk.
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_live_ZXhhbXBsZS5vcmck',
  CLERK_SECRET_KEY: 'sk_live_rehearsal_placeholder',
  CLERK_DEVELOPMENT_INSTANCE_ALLOWED: '',
  SEASON_TICKET_SALES_ENABLED: 'true',
};
delete env.NODE_ENV; // next dev decides
console.log(`[rehearsal] database ${target.database} on ${target.host} (marker present)`);
console.log(`[rehearsal] phones on the same Wi-Fi: ${url}/gate/login   (admin: ${url}/admin/login)`);
console.log(`[rehearsal] install on test phones first: ${ca}`);
const child = spawn(process.execPath, [join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '--hostname', ip, '--port', port,
  '--experimental-https', '--experimental-https-key', key, '--experimental-https-cert', cert, '--experimental-https-ca', ca], { cwd: ROOT, env: env as NodeJS.ProcessEnv, stdio: 'inherit' });
const stop = () => child.kill('SIGINT');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => process.exit(code ?? 0));
