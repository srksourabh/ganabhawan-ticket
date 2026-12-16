/**
 * Print Collection Register (Admin → Scan & Handover Logs → Collection report) and the admin
 * reliability behaviour, end to end against the real server on a LOCAL database: real sign-in,
 * the real /api/admin/handover-logs/register and /api/admin/scanner. Only window.print is
 * replaced by a recorder; failures are injected by intercepting the browser's requests.
 *
 *   E2E_LOCAL_DATABASE=yes E2E_ADMIN_EMAIL=… E2E_ADMIN_PASSWORD=… BASE_URL=http://localhost:3312 E2E_CLERK_PLACEHOLDER=1 \
 *   npx playwright test tests/e2e/collection-register.spec.ts
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { LOCAL_DATA_RUN, prepareContext, seedLocal, staffSignIn, type E2ESeed } from './support/local';

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

test.describe.configure({ mode: 'serial' });
test.skip(!LOCAL_DATA_RUN, 'Adds staff and tickets: set E2E_LOCAL_DATABASE=yes and a loopback BASE_URL for a server on a local database.');

let seed: E2ESeed;
/** One admin sign-in for the whole file (repeated sign-ins would meet the login rate limit). */
let adminSession: Awaited<ReturnType<BrowserContext['cookies']>> = [];
test.beforeAll(async () => { seed = await seedLocal(); });
test.beforeEach(async ({ context }) => {
  await prepareContext(context);
  await context.addInitScript(() => {
    (window as unknown as { __prints: number }).__prints = 0;
    window.print = () => { (window as unknown as { __prints: number }).__prints += 1; };
  });
});

/** A register filter select, found by its caption (a wrapping <label>'s name also contains the options). */
const filterSelect = (page: Page, caption: string) => page.locator('.cr-register label', { has: page.locator('span', { hasText: new RegExp(`^${caption}$`) }) }).locator('select');
const prints = (page: Page) => page.evaluate(() => (window as unknown as { __prints: number }).__prints);

async function adminTab(page: Page, name: string) {
  test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD (an admin of the local database).');
  if (!adminSession.length) adminSession = await staffSignIn(page, 'admin', ADMIN_EMAIL, ADMIN_PASSWORD);
  else await page.context().addCookies(adminSession);
  await page.goto('/admin');
  await page.getByRole('button', { name }).or(page.getByRole('tab', { name })).first().click();
}

async function collectionReport(page: Page) {
  await adminTab(page, 'Scan & Handover Logs');
  await page.getByRole('tab', { name: 'Collection report' }).click();
  await expect(page.getByTestId('print-register')).toBeVisible();
}

test.describe('Print Collection Register', () => {
  test('the register API refuses anyone not signed in, and gate staff', async ({ page, request }) => {
    expect((await request.get('/api/admin/handover-logs/register')).status()).toBe(401);
    await staffSignIn(page, 'gate', seed.scanner.email, seed.scanner.password);
    const res = await page.request.get('/api/admin/handover-logs/register');
    expect(res.status()).toBe(403);
  });

  test('prints the complete A–Z register with marks, totals and scope; Print Logs is still there', async ({ page }) => {
    await collectionReport(page);
    await page.getByLabel(/Collection information printed/).fill('Ganabhawan Auditorium | 17–18 Dec 2026 | Bring photo ID');
    const response = page.waitForResponse((r) => r.url().includes('/api/admin/handover-logs/register?') && !r.url().includes('config=1'));
    await page.getByTestId('print-register').click();
    const res = await response;
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control']).toBe('private, no-store');
    await expect.poll(() => prints(page)).toBe(1);
    const reg = page.getByTestId('collection-register-print');
    await expect(reg).toBeHidden(); // print media only
    await page.emulateMedia({ media: 'print' });
    await expect(reg).toBeVisible();
    await expect(reg.getByRole('heading', { name: 'Physical Ticket Collection Register' })).toBeVisible();
    await expect(reg).toContainText('Ganabhawan Auditorium · 17–18 Dec 2026 · Bring photo ID');
    await expect(reg).toContainText('Complete register (no filters)');
    for (const label of ['Booking lines', 'Eligible tickets', 'Amount paid', 'Handed over', 'Remaining', 'Fully collected lines', 'Partially collected lines', 'Uncollected lines']) {
      await expect(reg).toContainText(label);
    }
    const body = await res.json() as { lines: { name: string; seq: number }[] };
    expect(body.lines.length).toBeGreaterThan(0);
    await expect(reg.locator('tbody tr')).toHaveCount(body.lines.length); // every line, never a page
    const names = body.lines.map((l) => l.name);
    expect(names).toEqual([...names].sort((a, b) => new Intl.Collator(['en-IN', 'bn-IN'], { sensitivity: 'base', numeric: true, ignorePunctuation: true }).compare(a, b)));
    // Black-and-white marks, no emoji.
    expect(await reg.locator('.cr-mark').count()).toBeGreaterThan(body.lines.length);
    expect(await reg.innerText()).not.toMatch(/[\u{1F300}-\u{1FAFF}✅❌]/u);
    // Only the register prints.
    for (const sel of ['header.site-header, header', 'nav', '.admin__panel form']) {
      const el = page.locator(sel).first();
      if (await el.count()) await expect(el).toBeHidden();
    }
    await page.emulateMedia({ media: 'screen' });
    await page.getByRole('tab', { name: 'Activity log' }).click();
    await expect(page.getByRole('button', { name: /Print Logs/ })).toBeVisible();
  });

  test('filters are printed; no matching lines prints nothing and says so', async ({ page }) => {
    await collectionReport(page);
    await filterSelect(page, 'Collection').selectOption('PARTIAL');
    await filterSelect(page, 'Type').selectOption('DAILY');
    await page.getByTestId('print-register').click();
    await expect.poll(async () => (await prints(page)) > 0 || await page.getByTestId('register-empty').isVisible()).toBe(true);
    if (await prints(page)) {
      await page.emulateMedia({ media: 'print' });
      await expect(page.getByTestId('collection-register-print')).toContainText('Collection: Partially collected');
      await expect(page.getByTestId('collection-register-print')).toContainText('Type: Daily');
      await page.emulateMedia({ media: 'screen' });
    }
    await page.getByLabel('Customer (name, email, mobile or booking)').fill('no-such-person-zz');
    const before = await prints(page);
    await page.getByTestId('print-register').click();
    await expect(page.getByTestId('register-empty')).toBeVisible();
    expect(await prints(page)).toBe(before);
  });

  test('a failure shows a reason and Try again; double clicks send one request', async ({ page }) => {
    await collectionReport(page);
    let calls = 0;
    await page.route('**/api/admin/handover-logs/register?*', async (route) => {
      if (route.request().url().includes('config=1')) return route.continue();
      calls += 1;
      await new Promise((r) => setTimeout(r, 400));
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'The service is temporarily unavailable. Nothing was saved. Please try again in a moment.' }) });
    });
    const button = page.getByTestId('print-register');
    await button.click();
    await expect(button).toBeDisabled();
    await expect(button).toHaveText('Preparing register…');
    await button.click({ force: true }).catch(() => undefined);
    await expect(page.getByTestId('register-failed')).toContainText('temporarily unavailable');
    expect(calls).toBe(1);
    expect(await prints(page)).toBe(0);
    await page.unroute('**/api/admin/handover-logs/register?*');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => prints(page)).toBe(1);
  });
});

test.describe('Admin reliability', () => {
  test('Scanner Management fails closed: a failed refresh marks the state not current and locks the switch', async ({ page }) => {
    await page.clock.install();
    await adminTab(page, 'Scanner Management');
    await expect(page.getByRole('heading', { name: 'Physical Ticket Scanning' })).toBeVisible();
    await expect(page.locator('button', { hasText: /physical ticket scanning/ })).toBeEnabled();
    await page.route('**/api/admin/scanner', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"The service is temporarily unavailable."}' }));
    await page.clock.runFor(31_000);
    await page.clock.runFor(3_000); // the one bounded retry
    await expect(page.getByTestId('scanner-stale')).toContainText('Not current');
    await expect(page.locator('button', { hasText: /physical ticket scanning/ })).toBeDisabled();
    await expect(page.locator('.ho-cards--stale')).toBeVisible();
    await page.unroute('**/api/admin/scanner');
    await page.getByTestId('scanner-stale').getByRole('button', { name: 'Retry now' }).click();
    await expect(page.getByTestId('scanner-stale')).toBeHidden();
    await expect(page.locator('button', { hasText: /physical ticket scanning/ })).toBeEnabled();
  });

  test('Scanner Management never shows a switch state it could not load', async ({ page }) => {
    await page.route('**/api/admin/scanner', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"The service is temporarily unavailable."}' }));
    await adminTab(page, 'Scanner Management');
    await expect(page.getByText(/Could not load scanner settings/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/^(Enabled|Disabled)$/)).toHaveCount(0);
  });

  test('auto-refresh never overlaps and retries reads at most once; the records still load', async ({ page }) => {
    // Count the page's own summary requests in flight (an aborted one ends when it is aborted).
    await page.addInitScript(() => {
      const w = window as unknown as { __sum: { active: number; max: number; total: number } };
      w.__sum = { active: 0, max: 0, total: 0 };
      const original = window.fetch.bind(window);
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input instanceof Request ? input.url : input).includes('/api/handover/summary')) return original(input, init);
        w.__sum.active += 1; w.__sum.total += 1; w.__sum.max = Math.max(w.__sum.max, w.__sum.active);
        return original(input, init).finally(() => { w.__sum.active -= 1; });
      };
    });
    await page.clock.install();
    // The summary never answers (a stalled database); the records answer normally.
    await page.route('**/api/handover/summary*', () => undefined);
    await adminTab(page, 'Scan & Handover Logs');
    await expect(page.getByText(/records/).first()).toBeVisible({ timeout: 15_000 });
    for (let i = 0; i < 150; i += 1) await page.clock.runFor(1000); // 2.5 minutes
    const sum = await page.evaluate(() => (window as unknown as { __sum: { active: number; max: number; total: number } }).__sum);
    expect(sum.max).toBe(1); // never two at once
    // Initial load + ≤ 5 ticks, each at most one try and one retry.
    expect(sum.total).toBeLessThanOrEqual(12);
    await expect(page.getByTestId('summary-stale')).toBeVisible();
    await expect(page.getByText(/records/).first()).toBeVisible();
  });

  test('a catalogue failure stays on the catalogue tabs; Scanner Management and the logs still load', async ({ page }) => {
    await page.route('**/api/admin/shows', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
    await adminTab(page, 'Dramas');
    await expect(page.getByTestId('catalogue-error')).toContainText('Could not load admin catalogue (programmes)');
    await page.getByRole('button', { name: 'Scanner Management' }).or(page.getByRole('tab', { name: 'Scanner Management' })).first().click();
    await expect(page.getByTestId('catalogue-error')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Physical Ticket Scanning' })).toBeVisible();
    await page.unroute('**/api/admin/shows');
    await page.getByRole('button', { name: 'Dramas' }).or(page.getByRole('tab', { name: 'Dramas' })).first().click();
    await page.getByTestId('catalogue-error').getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('catalogue-error')).toHaveCount(0);
  });

  test('the service worker does not handle admin API requests', async ({ page }) => {
    await adminTab(page, 'Scanner Management');
    await expect(page.getByRole('heading', { name: 'Physical Ticket Scanning' })).toBeVisible();
    // Reload with the worker installed and in control, then watch the panel's own request.
    const next = page.waitForResponse((r) => r.url().endsWith('/api/admin/scanner'));
    await page.reload();
    await page.getByRole('button', { name: 'Scanner Management' }).or(page.getByRole('tab', { name: 'Scanner Management' })).first().click();
    const res = await next;
    expect(res.fromServiceWorker()).toBe(false);
    expect(res.headers()['cache-control']).toBe('private, no-store');
  });
});
