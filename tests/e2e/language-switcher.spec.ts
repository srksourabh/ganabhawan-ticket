/**
 * The site header's EN / বাং switcher (the one language control on public pages), read-only:
 * visible and usable at phone, tablet and desktop widths (no overlap, 44 px touch targets, no
 * horizontal scrolling), it decides the language of every programme's information, and the choice
 * survives refresh, navigation and opening a programme link directly.
 *
 *   BASE_URL=http://localhost:3100 npx playwright test tests/e2e/language-switcher.spec.ts
 * Optional: SHOT_DIR (screenshots). Needs at least one published, upcoming programme.
 */
import { expect, test } from '@playwright/test';
import { expectedText, noHorizontalScroll, prepareContext, setLanguage, type CatalogueShow } from './support/local';

const SHOT_DIR = process.env.SHOT_DIR ?? 'test-results/language-switcher';
const HEADING = { en: 'The programme', bn: 'অনুষ্ঠানসূচি' } as const;

test.beforeEach(async ({ context }) => { await prepareContext(context); });

async function publishedShows(request: import('@playwright/test').APIRequestContext): Promise<CatalogueShow[]> {
  const body = await (await request.get('/api/catalogue')).json();
  // The page lists programmes by start time.
  const shows = [...(body.shows as CatalogueShow[])].sort((a, b) => +new Date(a.starts_at) - +new Date(b.starts_at));
  test.skip(shows.length === 0, 'No published programme to show.');
  return shows;
}

for (const width of [320, 375, 390, 430, 768, 1280]) {
  test(`switcher visible, separate from the logo and menu, and in charge of programme text at ${width}px`, async ({ page, request }) => {
    const [first] = await publishedShows(request);
    await page.setViewportSize({ width, height: width < 700 ? 800 : 900 });
    await page.goto(`/catalogue?show=${first.id}`);
    const toggle = page.locator('.site-header .locale-toggle');
    await expect(toggle).toBeVisible();
    await expect(page.locator('.locale-toggle')).toHaveCount(1); // one switcher, no duplicate
    const box = (await toggle.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const brand = (await page.locator('.site-header__brand').boundingBox())!;
    expect(brand.x + brand.width, 'switcher does not overlap the logo/brand').toBeLessThanOrEqual(box.x + 0.5);
    const hamburger = page.locator('.site-header__hamburger');
    if (await hamburger.isVisible()) {
      const menu = (await hamburger.boundingBox())!;
      expect(box.x + box.width, 'switcher does not overlap the menu button').toBeLessThanOrEqual(menu.x + 0.5);
      for (const name of ['EN', 'বাং']) {
        const b = (await toggle.getByRole('button', { name }).boundingBox())!;
        expect(b.height, `${name} touch target height`).toBeGreaterThanOrEqual(44);
        expect(b.width, `${name} touch target width`).toBeGreaterThanOrEqual(40);
      }
    }
    for (const lang of ['bn', 'en'] as const) {
      await setLanguage(page, lang);
      await expect(page.locator('h1')).toHaveText(HEADING[lang]);
      await expect(page.locator('.pick__meta h3')).toHaveText(expectedText({ en: first.title, bn: first.title_bn }, lang));
      const subtitle = expectedText(first.programme_content?.subtitle, lang);
      if (subtitle) await expect(page.locator('.pick__subtitle')).toHaveText(subtitle);
      await noHorizontalScroll(page);
      await page.screenshot({ path: `${SHOT_DIR}/catalogue-${lang}-${width}.png`, fullPage: false });
    }
    if (await hamburger.isVisible()) {
      await hamburger.click();
      await expect(page.locator('#site-header-nav')).toBeVisible();
      await expect(toggle).toBeVisible(); // still reachable with the menu open
      await page.screenshot({ path: `${SHOT_DIR}/menu-open-${width}.png`, fullPage: false });
      await page.keyboard.press('Escape');
    }
  });
}

test('every programme is shown in the language chosen in the header', async ({ page, request }) => {
  const shows = await publishedShows(request);
  await page.goto(`/catalogue?show=${shows[0].id}`);
  for (const lang of ['bn', 'en'] as const) {
    await setLanguage(page, lang);
    const rail = page.locator('.show-rail');
    await expect(rail).toHaveCount(shows.length);
    for (const [index, show] of shows.entries()) {
      await rail.nth(index).click();
      const title = expectedText({ en: show.title, bn: show.title_bn }, lang);
      await expect(rail.nth(index).locator('.show-rail__title')).toHaveText(title);
      await expect(page.locator('.pick__meta h3')).toHaveText(title);
      await expect(page).toHaveURL(new RegExp(`[?&]show=${show.id}`));
    }
  }
});

test('the chosen language survives refresh, navigation and opening a programme link directly', async ({ page, context, request }) => {
  const shows = await publishedShows(request);
  const last = shows[shows.length - 1];
  await page.goto('/catalogue');
  await setLanguage(page, 'bn');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await expect(page.locator('h1')).toHaveText(HEADING.bn);
  await page.goto('/cart');
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  const direct = await context.newPage();
  await direct.goto(`/catalogue?show=${last.id}`);
  await expect(direct.locator('html')).toHaveAttribute('lang', 'bn');
  await expect(direct.locator('.pick__meta h3')).toHaveText(expectedText({ en: last.title, bn: last.title_bn }, 'bn'));
  await setLanguage(direct, 'en');
  await expect(direct.locator('.pick__meta h3')).toHaveText(last.title);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
