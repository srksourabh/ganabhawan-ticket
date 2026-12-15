/**
 * Print Logs in the scanner's Handover Dashboard (/gate) and the admin Scan & Handover Logs, end to
 * end against the real server: real staff and admin sign-in, the real /api/handover/print. Only the
 * browser's print dialog is replaced by a recorder (window.print), so the test can check what would
 * be printed: the report is shown for print media only, with everything else hidden.
 *
 * It ADDS records (seed-e2e.ts), so it runs only against a server on a LOCAL database:
 *   E2E_LOCAL_DATABASE=yes E2E_ADMIN_EMAIL=… E2E_ADMIN_PASSWORD=… BASE_URL=http://localhost:3312 E2E_CLERK_PLACEHOLDER=1 \
 *   npx playwright test tests/e2e/handover-print.spec.ts
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { LOCAL_DATA_RUN, prepareContext, seedLocal, staffSignIn, type E2ESeed } from './support/local';

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!LOCAL_DATA_RUN, 'Adds staff and tickets: set E2E_LOCAL_DATABASE=yes and a loopback BASE_URL for a server on a local database.');

let seed: E2ESeed;
let scannerSession: Awaited<ReturnType<BrowserContext['cookies']>> = [];
test.beforeAll(async () => { seed = await seedLocal(); });
test.beforeEach(async ({ context }) => {
  await prepareContext(context);
  // Record print requests instead of opening the native dialog.
  await context.addInitScript(() => {
    (window as unknown as { __prints: number }).__prints = 0;
    window.print = () => { (window as unknown as { __prints: number }).__prints += 1; };
  });
});

const prints = (page: Page) => page.evaluate(() => (window as unknown as { __prints: number }).__prints);

async function scannerDashboard(page: Page) {
  if (!scannerSession.length) scannerSession = await staffSignIn(page, 'gate', seed.scanner.email, seed.scanner.password);
  else await page.context().addCookies(scannerSession);
  await page.goto('/gate');
  await page.getByRole('tab', { name: 'Handover Dashboard' }).click();
  await expect(page.getByRole('button', { name: /Print Logs/ })).toBeVisible();
}

async function expectPrintedReport(page: Page, source: RegExp) {
  await expect.poll(() => prints(page)).toBeGreaterThan(0);
  const report = page.locator('.ho-print-root');
  await expect(report).toBeHidden(); // never on screen
  await page.emulateMedia({ media: 'print' });
  await expect(report).toBeVisible();
  await expect(report.getByRole('heading', { name: 'Physical Ticket Handover Report' })).toBeVisible();
  await expect(report).toContainText(source);
  await expect(report).toContainText('Generated');
  await expect(report).toContainText('Matching records');
  // Only the report is printed: the site header, navigation and dashboard controls are hidden.
  for (const sel of ['header.site-header, header', 'nav', '.ho-log form']) {
    const el = page.locator(sel).first();
    if (await el.count()) await expect(el).toBeHidden();
  }
  await page.emulateMedia({ media: 'screen' });
  return report;
}

test.describe('Print Logs', () => {
  test('the print API refuses anyone who is not signed in as staff', async ({ request }) => {
    const res = await request.get('/api/handover/print');
    expect(res.status()).toBe(401);
  });

  test('staff Handover Dashboard: Print Logs prints the filtered report, not the screen', async ({ page }) => {
    await scannerDashboard(page);
    await page.getByRole('button', { name: /Print Logs/ }).click();
    await expectPrintedReport(page, /Staff · Handover Dashboard/);

    // A filter with no match prints an empty report that says so.
    await page.getByRole('searchbox').fill('no-such-customer-zz');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await page.getByRole('button', { name: /Print Logs/ }).click();
    await expect.poll(() => prints(page)).toBeGreaterThan(1);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.ho-print-root')).toContainText('No records match these filters.');
    await expect(page.locator('.ho-print-root')).toContainText('q=no-such-customer-zz');
  });

  test('staff dashboard on a phone-sized screen: the Print Logs button is reachable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await scannerDashboard(page);
    await page.getByRole('button', { name: /Print Logs/ }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: /Print Logs/ }).click();
    await expect.poll(() => prints(page)).toBeGreaterThan(0);
  });

  test('admin Scan & Handover Logs: Print Logs next to the CSV exports, which still work', async ({ page }) => {
    test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD (an admin of the local database).');
    await staffSignIn(page, 'admin', ADMIN_EMAIL, ADMIN_PASSWORD);
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Scan & Handover Logs' }).or(page.getByRole('tab', { name: 'Scan & Handover Logs' })).first().click();
    await expect(page.getByRole('button', { name: /Print Logs/ })).toBeVisible();
    const csv = page.getByRole('link', { name: 'Export CSV (one row per event)' });
    await expect(csv).toBeVisible();
    const res = await page.request.get((await csv.getAttribute('href'))!);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('text/csv');
    await page.getByRole('button', { name: /Print Logs/ }).click();
    await expectPrintedReport(page, /Admin · Scan & Handover Logs/);
  });
});
