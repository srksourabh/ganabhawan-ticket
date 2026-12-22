/**
 * The "check the auditorium counter" note in Choose Your Seats.
 *
 * Shown only while an admin has closed online booking for the selected programme (every daily
 * zone of it: Booking Sales Management, or the programme's "On sale" switch) and online and daily
 * booking are otherwise open. Never for a programme on sale, sold out, whose sales window ended,
 * that has started, or with only some zones closed; the master and daily switches keep their own
 * notice. Also: a closed zone's label never overlaps the zone's name, location, price or button.
 *
 * The scenario tests alter the catalogue response in the browser only (no server or database
 * change), so any seeded local database works. The last test closes and reopens a programme with
 * the real admin switch, so it runs only against a local database (E2E_LOCAL_DATABASE=yes) and
 * always reopens it.
 */
import { test, expect, type Page } from '@playwright/test';
import { LOCAL_DATA_RUN, prepareContext, staffSignIn } from './support/local';

type Product = { kind: string; state: string; available: number; closedReason?: string; coverage: { id: string }[] };
type Show = { id: string; starts_at: string; title: string };
type Catalogue = { shows: Show[]; products: Product[]; salesControls?: { onlineBookingOpen: boolean; dailySalesOpen: boolean; seasonSalesOpen: boolean } };

const NOTE = 'Online booking for this programme is closed. Please check the auditorium counter for available tickets.';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

test.beforeEach(async ({ context }) => {
  await prepareContext(context);
  await context.addInitScript(() => { try { window.localStorage.setItem('samatat-locale', 'en'); } catch { /* ignore */ } });
});

const upcoming = (body: Catalogue) => body.shows.filter((s) => new Date(s.starts_at).getTime() > Date.now());
const dailyOf = (body: Catalogue, showId: string) => body.products.filter((p) => p.kind === 'DAILY' && p.coverage.some((c) => c.id === showId));
const closeOnline = (p: Product) => Object.assign(p, { state: 'CLOSED', available: 0, closedReason: 'ONLINE_BOOKING_CLOSED' });

/** Opens the first upcoming programme after `change` edits the catalogue response (browser only). */
async function openProgramme(page: Page, change: (body: Catalogue, show: Show) => void) {
  // The first upcoming programme on sale in all three zones (other specs add one-zone programmes).
  const live = (await (await page.request.get('/api/catalogue')).json()) as Catalogue;
  const target = upcoming(live).find((s) => dailyOf(live, s.id).length === 3 && dailyOf(live, s.id).every((p) => p.state === 'SELLABLE'));
  test.skip(!target, 'needs an upcoming programme on sale in all three zones in the local database');
  const showId = target!.id;
  await page.route('**/api/catalogue', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Catalogue;
    const show = body.shows.find((s) => s.id === showId);
    if (show) change(body, show);
    await route.fulfill({ response, json: body });
  });
  await page.goto(`/catalogue?show=${showId}`);
  await expect(page.locator('.zone-row')).toHaveCount(3);
  return showId;
}

test('closed online by an admin: the counter note, the zones stay closed', async ({ page }) => {
  await openProgramme(page, (body, show) => dailyOf(body, show.id).forEach(closeOnline));
  const note = page.getByTestId('counter-note');
  await expect(note).toHaveText(NOTE);
  await expect(note.locator('strong')).toHaveText('check the auditorium counter');
  for (const button of await page.locator('.zone-row .zone-row__action .btn').all()) await expect(button).toBeDisabled();
});

test('the counter note in Bengali', async ({ page }) => {
  await page.addInitScript(() => { try { window.localStorage.setItem('samatat-locale', 'bn'); } catch { /* ignore */ } });
  await openProgramme(page, (body, show) => dailyOf(body, show.id).forEach(closeOnline));
  await expect(page.getByTestId('counter-note')).toContainText('প্রেক্ষাগৃহের কাউন্টারে খোঁজ নিন');
});

const NO_NOTE: [string, (body: Catalogue, show: Show) => void][] = [
  ['on sale', () => undefined],
  ['sold out', (body, show) => dailyOf(body, show.id).forEach((p) => Object.assign(p, { state: 'SOLD_OUT', available: 0 }))],
  ['sales window ended (not an admin closure)', (body, show) => dailyOf(body, show.id).forEach((p) => Object.assign(p, { state: 'CLOSED', available: 0 }))],
  ['only one zone closed', (body, show) => closeOnline(dailyOf(body, show.id)[0])],
  ['already started', (body, show) => {
    show.starts_at = new Date(Date.now() - 600_000).toISOString();
    dailyOf(body, show.id).forEach(closeOnline);
  }],
  ['master Online Booking switch off', (body, show) => {
    body.salesControls = { onlineBookingOpen: false, dailySalesOpen: true, seasonSalesOpen: true };
    body.products.forEach(closeOnline);
    void show;
  }],
  ['Daily Ticket Booking switch off', (body, show) => {
    body.salesControls = { onlineBookingOpen: true, dailySalesOpen: false, seasonSalesOpen: true };
    body.products.filter((p) => p.kind === 'DAILY').forEach(closeOnline);
    void show;
  }],
];

for (const [label, change] of NO_NOTE) {
  test(`no counter note when the programme is ${label}`, async ({ page }) => {
    await openProgramme(page, change);
    await expect(page.locator('.zone-row').first()).toBeVisible();
    await expect(page.getByTestId('counter-note')).toHaveCount(0);
  });
}

test('the global switches keep their own notice', async ({ page }) => {
  await openProgramme(page, (body) => {
    body.salesControls = { onlineBookingOpen: true, dailySalesOpen: false, seasonSalesOpen: true };
    body.products.filter((p) => p.kind === 'DAILY').forEach(closeOnline);
  });
  await expect(page.locator('.seats .closure-notice')).toContainText('Online booking of daily programme tickets has been closed');
  await expect(page.getByTestId('counter-note')).toHaveCount(0);
});

for (const width of [320, 360, 375, 390, 414, 430]) {
  test(`a closed zone's label does not overlap its details at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openProgramme(page, (body, show) => dailyOf(body, show.id).forEach(closeOnline));
    const problems = await page.evaluate(() => {
      const out: string[] = [];
      const hit = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      for (const row of document.querySelectorAll('.zone-row')) {
        const where = [...row.querySelectorAll<HTMLElement>('.zone-row__where > span')].find((s) => getComputedStyle(s).display !== 'none');
        const parts = [row.querySelector('.zone-row__name'), where, row.querySelector('.zone-row__price strong'), row.querySelector('.zone-row__badge'), row.querySelector('.zone-row__action .btn')]
          .filter((el): el is HTMLElement => Boolean(el));
        const boxes = parts.map((el) => el.getBoundingClientRect());
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (hit(boxes[i], boxes[j])) out.push(`${parts[i].className} overlaps ${parts[j].className}`);
        for (const el of parts) if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.className} clipped`);
      }
      if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) out.push('page overflows horizontally');
      return out;
    });
    expect(problems).toEqual([]);
  });
}

test.describe('admin closes and reopens a programme (local database)', () => {
  test.skip(!LOCAL_DATA_RUN, 'Closes and reopens a programme: set E2E_LOCAL_DATABASE=yes and a loopback BASE_URL for a server on a local database.');

  test('the note appears when an admin closes the programme and disappears when it is reopened', async ({ page }) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD (an admin of the local database).');
    const body = (await (await page.request.get('/api/catalogue')).json()) as Catalogue;
    const show = upcoming(body).find((s) => dailyOf(body, s.id).length === 3 && dailyOf(body, s.id).every((p) => p.state === 'SELLABLE'));
    test.skip(!show, 'needs an upcoming programme on sale in all three zones');
    await staffSignIn(page, 'admin', ADMIN_EMAIL, ADMIN_PASSWORD);
    const origin = new URL(page.url()).origin;
    const setSales = async (open: boolean) => {
      const res = await page.request.post(`/api/admin/shows/${show!.id}/sales`, { data: { open }, headers: { origin } });
      expect(res.status()).toBe(200);
    };
    await setSales(false);
    try {
      await page.goto(`/catalogue?show=${show!.id}`);
      await expect(page.getByTestId('counter-note')).toHaveText(NOTE);
    } finally {
      await setSales(true);
    }
    await page.goto(`/catalogue?show=${show!.id}`);
    await expect(page.locator('.zone-row button.btn--primary:not([disabled])')).toHaveCount(3);
    await expect(page.getByTestId('counter-note')).toHaveCount(0);
  });
});
