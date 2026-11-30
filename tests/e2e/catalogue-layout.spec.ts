/**
 * Catalogue layout (read-only): every programme card shows its poster whole; the selected
 * programme's poster is whole and undistorted; cast is named, never counted; on phones the story
 * and the credits show together (no tabs) and the programme and Choose Your Seats share one outer
 * container; desktop keeps its three-column programme layout; the seating map is the approved asset.
 *
 *   BASE_URL=http://localhost:3100 npx playwright test tests/e2e/catalogue-layout.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { AUDITORIUM_HOUSE_CATALOGUE } from '../../src/lib/brand';
import { noHorizontalScroll, prepareContext } from './support/local';

test.beforeEach(async ({ context }) => { await prepareContext(context); });

async function open(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.goto('/catalogue');
  await expect(page.locator('.season-card').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForFunction(() => [...document.querySelectorAll('.show-rail img, .spotlight .pick__poster')].every((i) => (i as HTMLImageElement).complete));
}

/** Rendered box and natural size of an image, and its object-fit. */
async function imageFit(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((images) => images.map((node) => {
    const img = node as HTMLImageElement;
    const box = img.getBoundingClientRect();
    return { fit: getComputedStyle(img).objectFit, w: box.width, h: box.height, nw: img.naturalWidth, nh: img.naturalHeight, src: img.getAttribute('src') };
  }));
}

for (const [width, height] of [[320, 700], [390, 844], [430, 932], [768, 1024], [1280, 800]]) {
  test(`posters are shown whole and cast is named at ${width}px`, async ({ page }) => {
    await open(page, width, height);
    await noHorizontalScroll(page);

    // Carousel: every programme card has its own loaded poster, scaled to fit (never cropped).
    const cards = await imageFit(page, '.show-rail img');
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      expect(card.nw, `${card.src} loaded`).toBeGreaterThan(0);
      expect(card.w * card.h, `${card.src} visible`).toBeGreaterThan(0);
      expect(card.fit, `${card.src} not cropped`).toBe('contain');
    }

    // Selected programme: the poster box has the image's own proportions (whole and undistorted).
    const [poster] = await imageFit(page, '.spotlight .pick__poster');
    expect(poster.fit).toBe('contain');
    expect(Math.abs(poster.w / poster.h - poster.nw / poster.nh), 'poster keeps its proportions').toBeLessThan(0.02);

    // Cast: names, never a head count.
    await expect(page.locator('.spotlight')).not.toContainText(/\d+\s+performers/);

    // The approved seating-map image is the one rendered.
    await expect(page.locator('.seats__map .auditorium__photo')).toHaveAttribute('src', AUDITORIUM_HOUSE_CATALOGUE);
  });
}

for (const [width, height] of [[320, 700], [390, 844], [768, 1024]]) {
  test(`phones and tablets: story and credits together, one container with the seats at ${width}px`, async ({ page }) => {
    await open(page, width, height);
    await expect(page.locator('.spotlight [role="tablist"]')).toHaveCount(0);
    await expect(page.locator('.spotlight__story')).toBeVisible();
    await expect(page.locator('.spotlight__credits')).toBeVisible();
    await expect(page.locator('.spotlight__credits-title')).toBeVisible();
    // Programme and Choose Your Seats share one outer container, programme first.
    const panel = page.locator('.programme-panel');
    await expect(panel).toHaveCount(1);
    await expect(panel.locator('> .spotlight')).toHaveCount(1);
    await expect(panel.locator('> .seats')).toHaveCount(1);
    const order = await panel.evaluate((el) => [...el.children].map((child) => child.className.split(' ').find((c) => c === 'spotlight' || c === 'seats')));
    expect(order).toEqual(['spotlight', 'seats']);
  });
}

for (const [width, height] of [[1024, 768], [1280, 800], [1440, 900], [1920, 1080]]) {
  test(`desktop keeps the three-column programme layout at ${width}px`, async ({ page }) => {
    await open(page, width, height);
    await noHorizontalScroll(page);
    const poster = (await page.locator('.spotlight .pick__poster').boundingBox())!;
    const meta = (await page.locator('.spotlight .pick__meta').boundingBox())!;
    const story = (await page.locator('.spotlight__story').boundingBox())!;
    // poster | title and credits | About the drama, side by side.
    expect(poster.x + poster.width).toBeLessThanOrEqual(meta.x);
    expect(meta.x + meta.width).toBeLessThanOrEqual(story.x);
    expect(Math.abs(poster.y - meta.y)).toBeLessThan(40);
    // Phone-only pieces stay hidden; the seats sit below the programme in the same container.
    await expect(page.locator('.programme-highlights')).toBeHidden();
    await expect(page.locator('.spotlight__credits-title')).toBeHidden();
    const seats = (await page.locator('.programme-panel > .seats').boundingBox())!;
    expect(seats.y).toBeGreaterThan(poster.y + poster.height);
  });
}
