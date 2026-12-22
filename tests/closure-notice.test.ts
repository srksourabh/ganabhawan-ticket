/**
 * Which "Online booking has been closed" notice each purchase page shows for each combination of
 * the admin's switches (OnlineBookingClosed.tsx closureNoticeScope), the approved wording in both
 * languages, and that the scanner (handover) switch never reaches the public notice.
 * Server-side refusal of holds/checkouts/payment orders is tested in integration-sales-controls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { closureNoticeScope, type SalesControls } from '../src/components/OnlineBookingClosed';
import { t } from '../src/lib/i18n';
import { ONLINE_BOOKING_CLOSED, publicSalesControls, type OperationsSettings } from '../src/lib/operations-settings';
import { ORGANISATION_EMAIL } from '../src/lib/brand';

const open: SalesControls = { onlineBookingOpen: true, dailySalesOpen: true, seasonSalesOpen: true };
const pages = ['all', 'daily', 'season'] as const; // home/cart/checkout/catalogue top · daily section · pass section
const shown = (c: SalesControls) => pages.map((p) => closureNoticeScope(c, p));

test('all switches open: no notice anywhere', () => {
  assert.deepEqual(shown(open), [null, null, null]);
});

test('master switch closed: the general notice on every purchase page', () => {
  assert.deepEqual(shown({ ...open, onlineBookingOpen: false }), ['all', 'all', 'all']);
  assert.deepEqual(shown({ ...open, dailySalesOpen: false, seasonSalesOpen: false }), ['all', 'all', 'all'], 'both kinds closed = everything closed');
});

test('daily closed only: the daily notice on daily sections only', () => {
  assert.deepEqual(shown({ ...open, dailySalesOpen: false }), [null, 'daily', null]);
});

test('All Together closed only: the pass notice on the pass section only', () => {
  assert.deepEqual(shown({ ...open, seasonSalesOpen: false }), [null, null, 'season']);
});

test('reopened: the notice disappears; unknown state (still loading or failed): no notice', () => {
  const closed = { ...open, onlineBookingOpen: false };
  assert.equal(closureNoticeScope(closed), 'all');
  assert.equal(closureNoticeScope({ ...closed, onlineBookingOpen: true }), null);
  assert.equal(closureNoticeScope(null), null);
});

test('the scanner switch is not part of the public sales state, ON or OFF', () => {
  const base: OperationsSettings = { handoverEnabled: false, handoverChangedAt: null, handoverChangedBy: null, handoverChangedByName: null, onlineBookingOpen: true, dailySalesOpen: true, seasonSalesOpen: true, salesChangedAt: null, salesChangedByName: null, version: 1, ready: true };
  for (const handoverEnabled of [false, true]) {
    const pub = publicSalesControls({ ...base, handoverEnabled });
    assert.deepEqual(Object.keys(pub).sort(), ['dailySalesOpen', 'onlineBookingOpen', 'seasonSalesOpen']);
    assert.deepEqual(shown(pub), [null, null, null]);
  }
});

test('approved wording: English exact, Bengali kept, same sentence from the server; the existing address', () => {
  assert.equal(t('en', 'closure.body'), 'Online booking has been closed. Please contact Ganabhawan Hall directly.');
  assert.equal(ONLINE_BOOKING_CLOSED, t('en', 'closure.body'));
  assert.match(t('en', 'closure.daily'), /has been closed\. Please contact Ganabhawan Hall directly\.$/);
  assert.match(t('en', 'closure.season'), /has been closed\. Please contact Ganabhawan Hall directly\.$/);
  for (const key of ['closure.title', 'closure.body', 'closure.daily', 'closure.season', 'closure.email'] as const) {
    assert.match(t('bn', key), /[ঀ-৿]/, `${key} stays Bengali`);
  }
  // Not the sold-out / programme-closed wording: those are separate messages.
  assert.notEqual(t('en', 'catalogue.soldOut'), t('en', 'closure.body'));
  assert.notEqual(t('en', 'catalogue.closed'), t('en', 'closure.body'));
  assert.equal(ORGANISATION_EMAIL, 'samatatsanskritiuttarpara2000@gmail.com', 'the existing configured address (owner to confirm it is the public one)');
});

test('a programme closed online points customers to the auditorium counter, in both languages', () => {
  assert.equal(t('en', 'catalogue.counterNote'), 'Online booking for this programme is closed. Please check the auditorium counter for available tickets.');
  assert.match(t('bn', 'catalogue.counterNote'), /কাউন্টার/);
  for (const locale of ['en', 'bn'] as const) {
    // The bold phrase must appear inside the note, or nothing is emphasised.
    assert.ok(t(locale, 'catalogue.counterNote').includes(t(locale, 'catalogue.counterEmphasis')), locale);
  }
});
