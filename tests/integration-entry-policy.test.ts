/**
 * Physical-ticket-only entry. The customer QR is for collecting physical tickets at the handover
 * desk, never a way into the auditorium. With ENTRY_POLICY unset (the production default) the door
 * scanner's server code refuses every request — for every role, before reading or writing
 * anything — whatever the handover scanner switch says. ENTRY_POLICY=digital-qr (a deployment
 * setting, not an admin control) restores the preserved admission code. Local database only.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DB_AVAILABLE, makeShow, resetDatabase, useLiveStagingEnv as applyLiveStagingEnv } from './helpers/fixtures';
import { fake, helpers, loadModules, salesSnapshot, type Modules } from './helpers/handover-fixtures';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
let m: Modules;
let h: ReturnType<typeof helpers>;
let admission: typeof import('../src/lib/admission');
let env: typeof import('../src/lib/env');

before(async () => {
  if (skip) return;
  m = await loadModules();
  h = helpers(m);
  admission = await import('../src/lib/admission');
  env = await import('../src/lib/env');
});
after(async () => {
  fake.uninstall();
  if (!skip) await (await import('../src/lib/db')).pool.end();
});
beforeEach(async () => {
  if (skip) return;
  applyLiveStagingEnv();
  delete process.env.ENTRY_POLICY; // the production default
  fake.reset();
  await resetDatabase();
});

async function doorOpenShow() {
  const show = await makeShow({ allocation: 20 });
  await m.query("UPDATE shows SET starts_at=now() + interval '30 minutes', ends_at=now() + interval '150 minutes' WHERE id=$1", [show.showId]);
  return show;
}

const admit = (who: User, showId: string, ticketToken: string) =>
  admission.admit(who, { requestId: randomUUID(), ticketToken, showId, gateId: 'gate-one', deviceId: 'gate-one' });
const refused = (e: { status?: number; code?: string }) => e.status === 423 && e.code === 'DIGITAL_ADMISSION_DISABLED';
const count = async (table: string) => Number((await m.query<{ n: number }>(`SELECT count(*)::int n FROM ${table}`))[0].n);

test('default policy is physical tickets only; only the exact value "digital-qr" enables door QR admission', { skip }, () => {
  assert.equal(env.entryPolicy(), 'PHYSICAL_TICKET_ONLY');
  for (const value of ['', 'true', 'on', 'DIGITAL', 'digital_qr', 'digital-qr-please', 'physical-ticket-only']) {
    process.env.ENTRY_POLICY = value;
    assert.equal(env.entryPolicy(), 'PHYSICAL_TICKET_ONLY', `"${value}" keeps physical-only (fail closed)`);
  }
  process.env.ENTRY_POLICY = ' Digital-QR ';
  assert.equal(env.entryPolicy(), 'DIGITAL_QR');
});

test('door QR admission is refused for a genuine paid ticket, for every staff role, with nothing read or written', { skip }, async () => {
  const show = await doorOpenShow();
  const c = await h.customer('Door Customer');
  const bought = await h.buy(c, show.productId, 2);
  const scanner = await h.staffUser('scanner', 'Door Scanner');
  const supervisor = await h.staffUser('supervisor', 'Door Supervisor');
  const owner = await h.staffUser('owner', 'Owner');
  const snapshot = await salesSnapshot(m.query);
  const scans = await count('scan_requests');

  for (const who of [scanner, supervisor, owner]) {
    await assert.rejects(admit(who, show.showId, bought.tokens[0]), refused, `${who.role} cannot admit by QR`);
  }
  // A direct API-shaped request with junk input is refused the same way (no bypass through validation order).
  await assert.rejects(admission.admit(owner, { requestId: 'x', ticketToken: '', showId: '', gateId: '', deviceId: '' }), refused);
  // Customers are still refused as before (403: not staff).
  await assert.rejects(admit(c, show.showId, bought.tokens[0]), (e: { status?: number }) => e.status === 403);

  assert.equal(await count('admissions'), 0, 'no admission recorded');
  assert.equal(await count('scan_requests'), scans, 'nothing written');
  assert.deepEqual(await salesSnapshot(m.query), snapshot, 'bookings, payments, inventory unchanged');
});

test('switching the handover scanner off never turns digital admission on; the same QR still works at the handover desk', { skip }, async () => {
  const show = await doorOpenShow();
  const c = await h.customer('Desk Customer');
  const bought = await h.buy(c, show.productId, 1);
  const owner = await h.enable(true);
  const desk = await h.staffUser('scanner', 'Desk');

  const lookup = h.found(await h.qr(desk, bought.tokens[0]));
  assert.equal(h.available(lookup.overview).length, 1, 'the QR is for collecting the physical ticket');
  await assert.rejects(admit(owner, show.showId, bought.tokens[0]), refused);

  await m.settings.setHandoverEnabled(owner, { enabled: false, reason: 'desk closed' });
  await assert.rejects(admit(owner, show.showId, bought.tokens[0]), refused, 'scanner off ≠ digital admission on');
  const settings = await m.settings.loadOperationsSettings();
  assert.ok(!Object.keys(settings).some((k) => /entry|admission/i.test(k)), 'there is no admin/staff switch for the entry policy');
});

test('ENTRY_POLICY=digital-qr restores the preserved admission code; historical admissions stay when it is switched back', { skip }, async () => {
  const show = await doorOpenShow();
  const c = await h.customer('Future Digital');
  const bought = await h.buy(c, show.productId, 1);
  const owner = await h.staffUser('owner', 'Owner');

  process.env.ENTRY_POLICY = 'digital-qr';
  const admitted = await admit(owner, show.showId, bought.tokens[0]);
  assert.equal(admitted.result, 'ADMITTED');
  assert.equal((await admit(owner, show.showId, bought.tokens[0])).result, 'DENIED', 'duplicate still denied');

  delete process.env.ENTRY_POLICY;
  await assert.rejects(admit(owner, show.showId, bought.tokens[0]), refused);
  assert.equal(await count('admissions'), 1, 'the historical admission record is kept');
});
