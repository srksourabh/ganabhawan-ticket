/**
 * The "check the auditorium counter" note in Choose Your Seats: shown only while the selected
 * programme's daily tickets are closed online, never for a programme on sale. The catalogue
 * response is altered in the browser only (no server or database change), so any seeded local
 * database works.
 */
import { test, expect } from '@playwright/test';
import { prepareContext } from './support/local';

type Product = { kind: string; state: string; available: number; closedReason?: string; coverage: { id: string }[] };
type Catalogue = { shows: { id: string; starts_at: string }[]; products: Product[] };

test.beforeEach(async ({ context }) => {
  await prepareContext(context);
  await context.addInitScript(() => { try { window.localStorage.setItem('samatat-locale', 'en'); } catch { /* ignore */ } });
});

test('a programme closed for online booking tells customers to check the auditorium counter', async ({ page }) => {
  let closedId = '';
  let openId = '';
  await page.route('**/api/catalogue', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Catalogue;
    const upcoming = body.shows.filter((s) => new Date(s.starts_at).getTime() > Date.now());
    test.skip(upcoming.length < 2, 'needs two upcoming programmes in the local database');
    [closedId, openId] = [upcoming[0].id, upcoming[1].id];
    for (const p of body.products) {
      if (p.kind === 'DAILY' && p.coverage.some((c) => c.id === closedId)) Object.assign(p, { state: 'CLOSED', available: 0, closedReason: 'ONLINE_BOOKING_CLOSED' });
    }
    await route.fulfill({ response, json: body });
  });
  await page.goto('/catalogue');
  await expect.poll(() => closedId, { timeout: 60_000 }).not.toBe('');

  await page.goto(`/catalogue?show=${closedId}`);
  const note = page.getByTestId('counter-note');
  await expect(note).toHaveText('Online booking for this programme is closed. Please check the auditorium counter for available tickets.');
  await expect(note.locator('strong')).toHaveText('check the auditorium counter');
  await expect(page.locator('.zone-row button.btn--primary').first()).toBeDisabled();

  await page.goto(`/catalogue?show=${openId}`);
  await expect(page.locator('.zone-row').first()).toBeVisible();
  await expect(page.getByTestId('counter-note')).toHaveCount(0);
});
