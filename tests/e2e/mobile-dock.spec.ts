/**
 * The mobile bottom navigation (dock) and the cookie banner, read-only, on public routes at phone
 * widths: the dock links are unchanged, nothing on the page ends up under the dock, the cookie
 * banner (shown before a choice is made) sits fully above the dock with both choices tappable,
 * and no page scrolls sideways.
 *
 *   BASE_URL=http://localhost:3100 npx playwright test tests/e2e/mobile-dock.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { noHorizontalScroll, prepareContext } from './support/local';

const ROUTES = ['/', '/catalogue', '/cart', '/login'];
const WIDTHS = [320, 390, 430];

async function dockTop(page: Page) {
  const dock = page.locator('.mobile-bottom-dock');
  await expect(dock).toBeVisible();
  return (await dock.boundingBox())!.y;
}

test.describe('with the cookie choice already made', () => {
  test.beforeEach(async ({ context }) => { await prepareContext(context); });

  for (const width of WIDTHS) {
    test(`dock links and page end above the dock at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 760 });
      for (const route of ROUTES) {
        await page.goto(route);
        await page.waitForLoadState('networkidle');
        // Guest dock: the same four destinations as before the redesign.
        const hrefs = await page.locator('.mobile-bottom-dock a').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
        expect(hrefs, route).toEqual(['/', '/catalogue', '/cart', '/tickets']);
        await noHorizontalScroll(page);
        // Scrolled to the end, the page's last content is above the dock (body padding = dock height).
        await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
        const top = await dockTop(page);
        const lastBottom = await page.evaluate(() => {
          const last = document.querySelector('footer') ?? document.querySelector('main');
          return last ? last.getBoundingClientRect().bottom : 0;
        });
        expect(lastBottom, `${route}: page content ends above the dock`).toBeLessThanOrEqual(top + 1);
      }
    });
  }
});

test.describe('before the cookie choice', () => {
  test.beforeEach(async ({ context }) => {
    await prepareContext(context);
    // Undo the "declined" answer prepareContext stores, so the banner shows.
    await context.addInitScript(() => { try { window.localStorage.removeItem('samatat-cookie-consent'); } catch { /* ignore */ } });
  });

  for (const width of WIDTHS) {
    test(`cookie banner sits above the dock with both choices tappable at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 760 });
      for (const route of ['/', '/catalogue']) {
        await page.goto(route);
        const banner = page.locator('.cookie-banner');
        await expect(banner).toBeVisible();
        const top = await dockTop(page);
        const box = (await banner.boundingBox())!;
        expect(box.y + box.height, `${route}: banner ends above the dock`).toBeLessThanOrEqual(top + 1);
        for (const button of await banner.getByRole('button').all()) {
          const b = (await button.boundingBox())!;
          expect(b.y + b.height, `${route}: "${await button.textContent()}" is not under the dock`).toBeLessThanOrEqual(top + 1);
        }
      }
    });
  }
});
