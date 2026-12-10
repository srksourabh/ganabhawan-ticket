/**
 * A customer's ticket QR is private: the pass endpoint and the ticket page require the owner's
 * sign-in. (Image rendering and decoding are covered by integration-historical-qr.test.ts.)
 * The first two tests only read; the last uses seeded data (local database only).
 */
import { expect, test } from '@playwright/test';
import { LOCAL_DATA_RUN, prepareContext, seedLocal, staffSignIn } from './support/local';

test.beforeEach(async ({ context }) => { await prepareContext(context); });

test.describe('Sample Ticket & Pass Rendering', () => {
  test('the QR pass endpoint refuses a visitor who is not signed in (401, no QR)', async ({ request }) => {
    const res = await request.get('/api/tickets/00000000-0000-4000-8000-000000000000/pass');
    expect(res.status()).toBe(401);
    expect(JSON.stringify(await res.json())).not.toContain('data:image');
  });

  test('the ticket page sends a visitor who is not signed in to the login page', async ({ page }) => {
    await page.goto('/tickets/00000000-0000-4000-8000-000000000000');
    await expect(page).toHaveURL(/\/login\?next=%2Ftickets%2F|\/login\?next=\/tickets\//);
  });

  test('someone else\'s ticket QR is refused even to signed-in staff without owner rights (403)', async ({ page }) => {
    test.skip(!LOCAL_DATA_RUN, 'Needs seeded tickets: set E2E_LOCAL_DATABASE=yes and a loopback BASE_URL for a server on a local database.');
    const seed = await seedLocal();
    await staffSignIn(page, 'gate', seed.scanner.email, seed.scanner.password);
    const res = await page.request.get(`/api/tickets/${seed.ticket.id}/pass`);
    expect(res.status()).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain('data:image');
  });
});
