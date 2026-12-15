/**
 * The door (/gate/admission) under the festival's physical-ticket-only entry policy, end to end
 * against the real server: real staff sign-in, the real /api/admission/scan, with a ticket bought
 * through the real purchase code (live-mode payment, synthetic). Nothing is mocked.
 *
 * The server runs with its default configuration (ENTRY_POLICY unset = physical tickets only), so
 * the customer QR must be refused at the door by the SERVER, not just hidden in the page. The
 * preserved admission code itself (ENTRY_POLICY=digital-qr) is covered by the integration suites.
 *
 * It ADDS records (seed-e2e.ts), so it runs only against a server on a LOCAL database:
 *   E2E_LOCAL_DATABASE=yes BASE_URL=http://localhost:3312 E2E_CLERK_PLACEHOLDER=1 npx playwright test tests/e2e/gate.spec.ts
 * with the same DATABASE_URL, CREDENTIAL_KEY and RAZORPAY_KEY_ID (rzp_live_…) as the server.
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { GatePage } from './pages/GatePage';
import { LOCAL_DATA_RUN, prepareContext, seedLocal, staffSignIn, type E2ESeed } from './support/local';

test.describe.configure({ mode: 'serial' });
test.skip(!LOCAL_DATA_RUN, 'Adds tickets and staff: set E2E_LOCAL_DATABASE=yes and a loopback BASE_URL for a server on a local database.');

let seed: E2ESeed;
let session: Awaited<ReturnType<BrowserContext['cookies']>> = [];
test.beforeAll(async () => { seed = await seedLocal(); });
test.beforeEach(async ({ context }) => { await prepareContext(context); });

async function signedIn(page: Page) {
  if (!session.length) session = await staffSignIn(page, 'gate', seed.scanner.email, seed.scanner.password);
  else await page.context().addCookies(session);
}

/** A direct API request, exactly as a modified client or script would send it. */
const doorScan = (page: Page, ticketToken: string) => page.request.post('/api/admission/scan', {
  data: { requestId: randomUUID(), ticketToken, showId: seed.gateShow.id, gateId: 'gate-one', deviceId: 'gate-one' },
});

test.describe('Door entry is by physical ticket only (/gate/admission)', () => {
  test('without a staff session the door page sends you to the gate login', async ({ page }) => {
    await page.goto('/gate/admission');
    await page.waitForURL(/\/gate\/login/);
    await expect(page.locator('input[name="email"]')).toBeVisible();
  });

  test('a signed-in scanner sees "Entry by physical ticket only" and no QR scanner', async ({ page }) => {
    await signedIn(page);
    await page.goto('/gate/admission');
    await expect(page.getByRole('heading', { name: 'Entry by physical ticket only' })).toBeVisible();
    await expect(page.getByText('Customer QR codes are', { exact: false })).toBeVisible();
    const gate = new GatePage(page);
    await expect(gate.tokenInput).toHaveCount(0);
    await expect(gate.scanButton).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Go to physical ticket handover' })).toHaveAttribute('href', '/gate');
  });

  test('the server refuses a genuine paid ticket QR sent straight to the admission API', async ({ page }) => {
    await signedIn(page);
    const res = await doorScan(page, seed.ticket.token);
    expect(res.status()).toBe(423);
    const body = await res.json();
    expect(body.code).toBe('DIGITAL_ADMISSION_DISABLED');
    expect(body.result).not.toBe('ADMITTED');
  });

  test('a fabricated code is refused the same way (never admitted)', async ({ page }) => {
    await signedIn(page);
    const res = await doorScan(page, `fabricated-${seed.stamp}-not-a-ticket`);
    expect(res.status()).toBe(423);
    expect((await res.json()).result).not.toBe('ADMITTED');
  });

  test('the handover desk tells staff that entry is by physical ticket only', async ({ page }) => {
    await signedIn(page);
    await page.goto('/gate');
    await expect(page.getByText('Entry to the auditorium is by physical ticket only.', { exact: false })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Programme admission (door scanning)' })).toHaveCount(0);
  });
});
