/**
 * Programme admission at the door (/gate/admission), end to end against the real server:
 * real staff sign-in, the real catalogue, the real /api/admission/scan with a ticket bought
 * through the real purchase code (live-mode payment, synthetic). Nothing is mocked.
 *
 * It ADDS records (seed-e2e.ts), so it runs only against a server on a LOCAL database:
 *   E2E_LOCAL_DATABASE=yes BASE_URL=http://localhost:3312 E2E_CLERK_PLACEHOLDER=1 npx playwright test tests/e2e/gate.spec.ts
 * with the same DATABASE_URL, CREDENTIAL_KEY and RAZORPAY_KEY_ID (rzp_live_…) as the server.
 */
import { expect, test, type BrowserContext } from '@playwright/test';
import { GatePage } from './pages/GatePage';
import { LOCAL_DATA_RUN, prepareContext, seedLocal, staffSignIn, type E2ESeed } from './support/local';

test.describe.configure({ mode: 'serial' });
test.skip(!LOCAL_DATA_RUN, 'Adds tickets and staff: set E2E_LOCAL_DATABASE=yes and a loopback BASE_URL for a server on a local database.');

let seed: E2ESeed;
let session: Awaited<ReturnType<BrowserContext['cookies']>> = [];
test.beforeAll(async () => { seed = await seedLocal(); });
test.beforeEach(async ({ context }) => { await prepareContext(context); });

/** The programme picker (the other select on the page chooses the gate device). */
const programmeSelect = (page: import('@playwright/test').Page) => page.locator('select').filter({ has: page.locator(`option[value="${seed.gateShow.id}"]`) });

async function signedIn(page: import('@playwright/test').Page) {
  if (!session.length) session = await staffSignIn(page, 'gate', seed.scanner.email, seed.scanner.password);
  else await page.context().addCookies(session);
  const gate = new GatePage(page);
  await gate.goto();
  await programmeSelect(page).selectOption(seed.gateShow.id);
  return gate;
}

test.describe('Programme admission gate app (/gate/admission)', () => {
  test('without a staff session the scanner sends you to the gate login', async ({ page }) => {
    await page.goto('/gate/admission');
    await page.waitForURL(/\/gate\/login/);
    await expect(page.locator('input[name="email"]')).toBeVisible();
  });

  test('a signed-in scanner sees the scanning interface with the programme listed', async ({ page }) => {
    const gate = await signedIn(page);
    await expect(programmeSelect(page).locator('option', { hasText: seed.gateShow.title })).toHaveCount(1);
    await expect(gate.tokenInput).toBeVisible();
    await expect(gate.scanButton).toBeVisible();
    await expect(gate.cameraButton).toBeVisible();
  });

  test('a valid live-paid ticket is admitted on the first scan', async ({ page }) => {
    const gate = await signedIn(page);
    await gate.scanToken(seed.ticket.token);
    await gate.expectAdmitted();
    await gate.clickNext(); // back to scanning (the camera may be unavailable in a headless browser)
    await expect(gate.tokenInput).toBeVisible();
  });

  test('the same ticket scanned again is DENIED', async ({ page }) => {
    const gate = await signedIn(page);
    await gate.scanToken(seed.ticket.token);
    await gate.expectDenied();
  });

  test('a fabricated code is never admitted', async ({ page }) => {
    const gate = await signedIn(page);
    await gate.scanToken(`fabricated-${seed.stamp}-not-a-ticket`);
    await expect(gate.resultCard).toHaveClass(/gate-result--(DENIED|UNKNOWN)/);
    await expect(gate.resultCard).not.toHaveClass(/gate-result--ADMITTED/);
  });
});
