/**
 * The rehearsal generator's fail-closed guard (scripts/rehearsal/guard.ts). Pure checks: no
 * database is touched. Every refusal case must throw before the generator connects anywhere.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { REHEARSAL_CONFIRM_VALUE, RehearsalRefused, assertConnectedTarget, rehearsalTarget } from '../scripts/rehearsal/guard';

const OK = { REHEARSAL_CONFIRM: REHEARSAL_CONFIRM_VALUE, REHEARSAL_DATABASE_URL: 'postgres://u:p@127.0.0.1:54341/rehearsal_ganabhawan' };
const refused = (env: Record<string, string | undefined>, pattern: RegExp) =>
  assert.throws(() => rehearsalTarget(env), (e: unknown) => e instanceof RehearsalRefused && pattern.test((e as Error).message));

test('accepts a confirmed loopback rehearsal_* database and derives the maintenance URL', () => {
  const t = rehearsalTarget(OK);
  assert.equal(t.database, 'rehearsal_ganabhawan');
  assert.equal(t.host, '127.0.0.1');
  assert.match(t.maintenanceUrl, /127\.0\.0\.1:54341\/postgres$/);
  assert.equal(rehearsalTarget({ ...OK, REHEARSAL_DATABASE_URL: 'postgresql://u@localhost/rehearsal_x' }).database, 'rehearsal_x');
});

test('refuses without the explicit confirmation (NODE_ENV alone is never enough)', () => {
  refused({ ...OK, REHEARSAL_CONFIRM: undefined, NODE_ENV: 'development' }, /REHEARSAL_CONFIRM/);
  refused({ ...OK, REHEARSAL_CONFIRM: 'yes' }, /REHEARSAL_CONFIRM/);
});

test('refuses production-like or remote database targets', () => {
  refused({ ...OK, REHEARSAL_DATABASE_URL: 'postgres://u:p@ep-cool-1.ap-southeast-1.aws.neon.tech/rehearsal_x' }, /hosted/);
  refused({ ...OK, REHEARSAL_DATABASE_URL: 'postgres://u:p@10.0.0.5/rehearsal_x' }, /loopback/);
  refused({ ...OK, REHEARSAL_DATABASE_URL: 'postgres://u:p@db.example.org/rehearsal_x' }, /loopback/);
  refused({ ...OK, REHEARSAL_DATABASE_URL: 'postgres://u:p@127.0.0.1/neondb' }, /rehearsal_/);
  refused({ ...OK, REHEARSAL_DATABASE_URL: 'postgres://u:p@127.0.0.1/festival' }, /rehearsal_/);
  refused({ ...OK, REHEARSAL_DATABASE_URL: 'mysql://u:p@127.0.0.1/rehearsal_x' }, /postgres/);
  refused({ ...OK, REHEARSAL_DATABASE_URL: '' }, /not set/);
});

test('refuses production or deployment execution environments', () => {
  refused({ ...OK, DEPLOY_ENV: 'production' }, /DEPLOY_ENV/);
  refused({ ...OK, DEPLOY_ENV: 'staging' }, /DEPLOY_ENV/);
  refused({ ...OK, NODE_ENV: 'production' }, /NODE_ENV/);
  refused({ ...OK, APP_MODE: 'live' }, /APP_MODE/);
  refused({ ...OK, CF_PAGES: '1' }, /CF_PAGES/);
  refused({ ...OK, CLOUDFLARE_API_TOKEN: 'x' }, /CLOUDFLARE_API_TOKEN/);
});

test('refuses when the shell already points the app at a non-local database', () => {
  refused({ ...OK, DATABASE_URL: 'postgres://u:p@ep-x.neon.tech/neondb' }, /DATABASE_URL/);
  refused({ ...OK, DIRECT_DATABASE_URL: 'postgres://u:p@db.example.org/x' }, /DIRECT_DATABASE_URL/);
  assert.doesNotThrow(() => rehearsalTarget({ ...OK, DATABASE_URL: 'postgres://u:p@127.0.0.1/other' }));
});

test('after connecting: wrong database, non-loopback server or missing marker are refused', () => {
  const t = rehearsalTarget(OK);
  assert.doesNotThrow(() => assertConnectedTarget(t, { database: 'rehearsal_ganabhawan', serverAddress: '127.0.0.1/32', marker: true }));
  assert.doesNotThrow(() => assertConnectedTarget(t, { database: 'rehearsal_ganabhawan', serverAddress: null, marker: true }));
  assert.throws(() => assertConnectedTarget(t, { database: 'neondb', serverAddress: '127.0.0.1', marker: true }), RehearsalRefused);
  assert.throws(() => assertConnectedTarget(t, { database: 'rehearsal_ganabhawan', serverAddress: '10.1.2.3', marker: true }), RehearsalRefused);
  assert.throws(() => assertConnectedTarget(t, { database: 'rehearsal_ganabhawan', serverAddress: '127.0.0.1', marker: false }), /marker/);
});
