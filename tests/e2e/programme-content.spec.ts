/**
 * Bilingual programme content, end to end in a real browser:
 *   an existing admin edits English and Bengali content → saves → the public programme page
 *   follows the header language switcher, long synopses come back whole, every existing
 *   programme can be opened and saved without changing its data, and nothing else changes.
 *
 * It EDITS programmes, so it runs only against a server that uses a LOCAL, seeded database:
 *   E2E_LOCAL_DATABASE=yes E2E_ADMIN_EMAIL=… E2E_ADMIN_PASSWORD=… BASE_URL=http://localhost:3100 \
 *     npx playwright test tests/e2e/programme-content.spec.ts
 * (The repo's Playwright config starts `npm run dev`, which reads .env.local; do not point this
 * spec at that server unless .env.local names a local database.) See tests/e2e/support/local.ts.
 * Optional: E2E_PROGRAMME (default "Macbeth"), SHOT_DIR (screenshots), E2E_CLERK_PLACEHOLDER=1.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { richTextToPlain, sanitizeRichText } from '../../src/lib/rich-text';
import { SYNOPSIS_TEST_LENGTHS, longSynopsis } from '../helpers/long-synopsis';
import { LOCAL_DATA_RUN, noHorizontalScroll, prepareContext, setLanguage, type CatalogueShow } from './support/local';

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';
const PROGRAMME = process.env.E2E_PROGRAMME ?? 'Macbeth';
const SHOT_DIR = process.env.SHOT_DIR ?? 'test-results/programme-content';
const stamp = Date.now().toString(36);

test.describe.configure({ mode: 'serial' });
test.skip(!LOCAL_DATA_RUN, 'Edits programmes: set E2E_LOCAL_DATABASE=yes and a loopback BASE_URL for a server on a local database.');
test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, 'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD (an admin of the local database).');
test.beforeEach(async ({ context }) => { await prepareContext(context); });

const EN = {
  subtitle: `Ambition and Guilt ${stamp}`,
  source: 'William Shakespeare',
  adaptation: 'Bengali Adaptation',
  director: 'Koushik Sen',
  summary: `A short English summary ${stamp}.`,
  synopsis: `English synopsis ${stamp}: a king, a prophecy, a fall.`,
  cast: ['Koushik Sen', 'Reshmi Sen'],
};
const BN = {
  title: 'ম্যাকবেথ ২.০',
  subtitle: 'স্বপ্নসন্ধানী ও অপরাজিত',
  source: 'উইলিয়াম শেক্সপিয়র',
  adaptation: 'স্বপনবরণ আচার্য',
  director: 'কৌশিক সেন',
  summary: 'বাংলা সংক্ষিপ্তসার।',
  synopsis: `বাংলা কাহিনি ${stamp}: এক রাজা, এক ভবিষ্যদ্বাণী, এক পতন।`,
  cast: ['কৌশিক সেন', 'রেশমী সেন'],
};

type AdminShow = CatalogueShow & { status: string; programme_content: { synopsis: { en: string; bn: string } } };
let showId = '';
/** One sign-in per run: password sign-in is rate limited, so later tests reuse the session cookie. */
let staffCookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];

async function signIn(page: Page) {
  if (staffCookies.length) {
    await page.context().addCookies(staffCookies);
    await page.goto('/admin');
    return;
  }
  await page.goto('/admin/login');
  await page.locator('input[name="email"]').fill(ADMIN_EMAIL);
  await page.locator('input[name="password"]').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  await page.waitForURL(/\/admin(?!\/login)/);
  staffCookies = (await page.context().cookies()).filter((c) => c.name === 'festival_session');
}

/** The drama card whose title contains PROGRAMME, or (exact) whose title is exactly `title`. */
async function openEditor(page: Page, title = PROGRAMME, exact = false) {
  await page.goto('/admin');
  await page.getByRole('tab', { name: 'Dramas' }).click();
  const heading = exact ? page.getByRole('heading', { name: title, exact: true }) : page.locator('h3', { hasText: title });
  const card = page.locator('article', { has: heading }).first();
  await card.getByRole('button', { name: 'Edit' }).click();
  const editor = page.locator('form.pe');
  await expect(editor).toBeVisible();
  return editor;
}

async function adminShows(page: Page): Promise<AdminShow[]> {
  return (await (await page.request.get('/api/admin/shows')).json()).shows as AdminShow[];
}

async function synopsisEditor(page: Page, lang: 'en' | 'bn') {
  const area = page.locator(`.rte__area[lang="${lang}"]`);
  await area.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  // Start from a plain paragraph (a cleared editor can keep the old first block's heading format).
  await page.getByRole('button', { name: 'Paragraph', exact: true }).click();
  return area;
}

/** A real paste: the editor's paste handler cleans it, then the browser inserts it. */
async function pasteIntoSynopsis(page: Page, lang: 'en' | 'bn', html: string) {
  const area = await synopsisEditor(page, lang);
  await area.evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData('text/html', value);
    data.setData('text/plain', 'plain');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, html);
}

const compact = (text: string) => text.replace(/\s+/g, '');
const countTags = (html: string) =>
  Object.fromEntries(['strong', 'em', 'u', 'li', 'h3', 'h4', 'blockquote', 'a'].map((tag) => [tag, (html.match(new RegExp(`<${tag}[\\s>]`, 'g')) ?? []).length]));

async function save(editor: ReturnType<Page['locator']>) {
  await editor.getByRole('button', { name: /Save/ }).last().click();
  await expect(editor.locator('.banner--ok')).toContainText('Saved', { timeout: 60_000 });
  await expect(editor.locator('.pe-status').first()).toHaveText('All changes saved');
}

test('an existing admin writes English and Bengali content independently; switching language keeps unsaved text', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await signIn(page);
  const editor = await openEditor(page);

  // English
  await editor.getByRole('tab', { name: /English/ }).click();
  await editor.getByLabel('Subtitle / tagline').fill(EN.subtitle);
  await editor.getByLabel('Short summary').fill(EN.summary);
  await editor.getByLabel('Original play / source material').fill(EN.source);
  await editor.getByLabel('Translation / adaptation').fill(EN.adaptation);
  await editor.getByLabel('Director').fill(EN.director);
  for (const [i, name] of EN.cast.entries()) {
    if ((await editor.getByLabel('Performer name').count()) <= i) await editor.getByRole('button', { name: 'Add performer' }).click();
    await editor.getByLabel('Performer name').nth(i).fill(name);
  }
  const en = await synopsisEditor(page, 'en');
  await page.keyboard.type(EN.synopsis);
  await editor.getByRole('button', { name: 'Bold' }).click();
  await page.keyboard.type(' Bold words.');

  // Bengali (independently typed — nothing is copied from English)
  await editor.getByRole('tab', { name: /বাংলা/ }).click();
  await expect(editor.getByLabel('Director')).not.toHaveValue(EN.director);
  await editor.getByLabel('Programme title').fill(BN.title);
  await editor.getByLabel('Subtitle / tagline').fill(BN.subtitle);
  await editor.getByLabel('Short summary').fill(BN.summary);
  await editor.getByLabel('Original play / source material').fill(BN.source);
  await editor.getByLabel('Translation / adaptation').fill(BN.adaptation);
  await editor.getByLabel('Director').fill(BN.director);
  for (const [i, name] of BN.cast.entries()) await editor.getByLabel('Performer name').nth(i).fill(name);
  await synopsisEditor(page, 'bn');
  await page.keyboard.type(BN.synopsis);

  // Back to English: the unsaved English text is all still there.
  await editor.getByRole('tab', { name: /English/ }).click();
  await expect(editor.getByLabel('Director')).toHaveValue(EN.director);
  await expect(editor.getByLabel('Subtitle / tagline')).toHaveValue(EN.subtitle);
  await expect(en).toContainText(EN.synopsis);
  await expect(en.locator('strong, b')).toContainText('Bold words');
  await expect(editor.locator('.pe-status').first()).toHaveText('Unsaved changes');

  // Preview in both languages, desktop and phone width.
  await editor.getByRole('button', { name: 'Show preview' }).click();
  const preview = editor.locator('.pe-preview');
  await editor.getByRole('group', { name: 'Preview language' }).getByRole('button', { name: 'English' }).click();
  await expect(preview.locator('.programme-info')).toContainText(EN.director);
  await expect(preview.locator('.rich-text')).toContainText(EN.synopsis);
  await editor.getByRole('group', { name: 'Preview language' }).getByRole('button', { name: 'বাংলা' }).click();
  await expect(preview.locator('.programme-info')).toContainText(BN.director);
  await expect(preview.locator('.pick__meta h3')).toHaveText(BN.title);
  await editor.getByRole('group', { name: 'Preview width' }).getByRole('button', { name: 'Phone' }).click();
  await page.screenshot({ path: `${SHOT_DIR}/admin-preview-bn-phone.png`, fullPage: false });

  await save(editor);
  showId = (await adminShows(page)).find((s) => s.title.includes(PROGRAMME))!.id;
});

test('validation and network errors are shown and keep the draft', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await signIn(page);
  const editor = await openEditor(page);
  await editor.getByRole('tab', { name: /বাংলা/ }).click();
  await editor.getByLabel('Programme title').fill('');
  await editor.getByRole('tab', { name: /English/ }).click();
  await editor.getByRole('button', { name: /Save/ }).last().click();
  await expect(editor.locator('.banner--err')).toContainText('Enter the programme title in Bengali', { timeout: 10_000 });
  await expect(editor.getByRole('tab', { name: /বাংলা/ })).toHaveAttribute('aria-selected', 'true');
  await editor.getByLabel('Programme title').fill(BN.title);

  await page.route('**/api/admin/shows/**', (route) => route.abort());
  await editor.getByLabel('Director').fill('Unsaved draft value');
  await editor.getByRole('button', { name: /Save/ }).last().click();
  await expect(editor.locator('.banner--err')).toContainText('Network problem', { timeout: 30_000 });
  await expect(editor.getByLabel('Director')).toHaveValue('Unsaved draft value');
  await page.unroute('**/api/admin/shows/**');
});

test('the public programme page follows the header language switcher, across refresh and navigation', async ({ page }) => {
  const before = await (await page.request.get('/api/catalogue')).json();
  await page.goto(`/catalogue?show=${showId}`);
  await setLanguage(page, 'en');
  const info = page.locator('.spotlight'); // credits and story are two .programme-info blocks inside the spotlight
  await expect(page.locator('.pick__meta h3')).toContainText(PROGRAMME);
  await expect(page.locator('.pick__subtitle')).toHaveText(EN.subtitle);
  for (const text of [EN.summary, EN.source, EN.adaptation, EN.director, ...EN.cast, EN.synopsis]) await expect(info).toContainText(text);
  await page.screenshot({ path: `${SHOT_DIR}/public-en-desktop.png`, fullPage: true });

  await setLanguage(page, 'bn');
  await expect(page.locator('.pick__meta h3')).toHaveText(BN.title);
  await expect(page.locator('.pick__subtitle')).toHaveText(BN.subtitle);
  for (const text of [BN.summary, BN.source, BN.adaptation, BN.director, ...BN.cast, BN.synopsis]) await expect(info).toContainText(text);
  await expect(info).not.toContainText(EN.synopsis);
  await page.screenshot({ path: `${SHOT_DIR}/public-bn-desktop.png`, fullPage: true });

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await expect(page.locator('.pick__meta h3')).toHaveText(BN.title);

  // Another programme, still in Bengali.
  const other = page.locator('.show-rail:not(.show-rail--on)').first();
  const otherTitle = (await other.locator('.show-rail__title').textContent())!.trim();
  await other.click();
  await expect(page.locator('.pick__meta h3')).toHaveText(otherTitle);
  expect(otherTitle).toMatch(/[ঀ-৿]/);

  await setLanguage(page, 'en');
  await page.goto(`/catalogue?show=${showId}`);
  await expect(page.locator('.pick__meta h3')).toContainText(PROGRAMME);
  await expect(info).toContainText(EN.synopsis);

  // Ticket products, prices and availability are what they were.
  const after = await (await page.request.get('/api/catalogue')).json();
  const sale = (c: { products: { id: string; price: number; available: number; state: string }[] }) => c.products.map(({ id, price, available, state }) => ({ id, price, available, state }));
  expect(sale(after)).toEqual(sale(before));
});

test('admin updates only the English synopsis, then only the Bengali one; the public page shows each', async ({ page, browser }) => {
  page.on('dialog', (dialog) => dialog.accept());
  const catalogueBefore = await (await page.request.get('/api/catalogue')).json();
  await signIn(page);
  let editor = await openEditor(page);
  await editor.getByRole('tab', { name: /English/ }).click();
  await synopsisEditor(page, 'en');
  await page.keyboard.type(`Updated English ${stamp}.`);
  await save(editor);

  const visitorContext = await browser.newContext();
  await prepareContext(visitorContext);
  const visitor = await visitorContext.newPage();
  await visitor.goto(`/catalogue?show=${showId}`);
  await setLanguage(visitor, 'en');
  await expect(visitor.locator('.spotlight')).toContainText(`Updated English ${stamp}.`);
  await setLanguage(visitor, 'bn');
  await expect(visitor.locator('.spotlight')).toContainText(BN.synopsis);

  editor = await openEditor(page);
  await editor.getByRole('tab', { name: /বাংলা/ }).click();
  await synopsisEditor(page, 'bn');
  await page.keyboard.type(`হালনাগাদ বাংলা ${stamp}।`);
  await save(editor);

  await visitor.reload();
  await expect(visitor.locator('html')).toHaveAttribute('lang', 'bn');
  await expect(visitor.locator('.spotlight')).toContainText(`হালনাগাদ বাংলা ${stamp}।`);
  await setLanguage(visitor, 'en');
  await expect(visitor.locator('.spotlight')).toContainText(`Updated English ${stamp}.`);

  // Every other programme's content, and all ticket products, are unchanged.
  const catalogueAfter = await (await page.request.get('/api/catalogue')).json();
  const others = (c: { shows: CatalogueShow[] }) => c.shows.filter((s) => s.id !== showId);
  expect(others(catalogueAfter)).toEqual(others(catalogueBefore));
  expect(catalogueAfter.products).toEqual(catalogueBefore.products);
  await visitorContext.close();
});

test('long synopses (500 to 20,000 characters) paste, save, reload and publish whole in both languages', async ({ page, browser }) => {
  test.setTimeout(600_000);
  page.on('dialog', (dialog) => dialog.accept());
  await signIn(page);
  const visitorContext = await browser.newContext();
  await prepareContext(visitorContext);
  const visitor = await visitorContext.newPage();
  for (const target of SYNOPSIS_TEST_LENGTHS) {
    for (const lang of ['en', 'bn'] as const) {
      const other = lang === 'en' ? 'bn' : 'en';
      const long = longSynopsis(lang, target);
      const before = (await adminShows(page)).find((s) => s.id === showId)!;
      let editor = await openEditor(page);
      await editor.getByRole('tab', { name: lang === 'en' ? /English/ : /বাংলা/ }).click();
      await pasteIntoSynopsis(page, lang, long.html);
      await expect(editor.locator('.pe-count')).toContainText('no length limit');
      await save(editor);

      // Stored: the whole text, every character, the same formatting; the other language untouched.
      const saved = (await adminShows(page)).find((s) => s.id === showId)!;
      const stored = saved.programme_content.synopsis[lang];
      expect(compact(richTextToPlain(stored)), `${lang} ${target}: text`).toBe(compact(long.plain));
      expect(countTags(stored), `${lang} ${target}: formatting`).toEqual(countTags(long.html));
      expect(stored.endsWith(`${long.endMarker}</p>`)).toBe(true);
      expect(saved.programme_content.synopsis[other]).toBe(before.programme_content.synopsis[other]);
      expect([saved.title, saved.title_bn, saved.synopsis, saved.synopsis_bn]).toEqual([before.title, before.title_bn, before.synopsis, before.synopsis_bn]);

      // Reloaded editor shows exactly what was stored, with nothing pending.
      await page.reload();
      editor = await openEditor(page);
      await editor.getByRole('tab', { name: lang === 'en' ? /English/ : /বাংলা/ }).click();
      const shown = await page.locator(`.rte__area[lang="${lang}"]`).evaluate((element) => element.innerHTML);
      expect(sanitizeRichText(shown), `${lang} ${target}: editor round trip`).toBe(stored);
      await expect(editor.locator('.pe-status').first()).toHaveText('All changes saved');

      // Public page: the complete synopsis, in the visitor's language.
      await visitor.goto(`/catalogue?show=${showId}`);
      await setLanguage(visitor, lang);
      const more = visitor.getByRole('button', { name: lang === 'en' ? 'Read the full synopsis' : 'সম্পূর্ণ কাহিনি পড়ুন' });
      if (await more.isVisible()) await more.click();
      const synopsis = visitor.locator('.programme-info__synopsis');
      await expect(synopsis).toContainText(long.endMarker);
      expect(compact((await synopsis.textContent()) ?? '')).toBe(compact(richTextToPlain(stored)));
    }
  }
  await visitorContext.close();
});

test('every existing programme opens for its admin and saves without changing its data', async ({ page }) => {
  test.setTimeout(600_000);
  page.on('dialog', (dialog) => dialog.accept());
  await signIn(page);
  const shows = (await adminShows(page)).filter((s) => s.status !== 'CANCELLED');
  const productsBefore = (await (await page.request.get('/api/catalogue')).json()).products;
  for (const show of shows) {
    const editor = await openEditor(page, show.title, true);
    await expect(editor.getByRole('tab', { name: /English/ })).toHaveAttribute('aria-selected', 'true');
    await expect(editor.getByLabel('Programme title')).toHaveValue(show.title);
    await expect(editor.locator('.pe-status').first()).toHaveText('All changes saved'); // nothing pending on open
    await save(editor);
    const after = (await adminShows(page)).find((s) => s.id === show.id)!;
    expect([after.title, after.title_bn, after.synopsis, after.synopsis_bn], show.title).toEqual([show.title, show.title_bn, show.synopsis, show.synopsis_bn]);
  }
  const productsAfter = (await (await page.request.get('/api/catalogue')).json()).products;
  const sale = (products: { id: string; price: number; available: number; state: string; enabled: boolean }[]) =>
    products.map(({ id, price, available, state, enabled }) => ({ id, price, available, state, enabled }));
  expect(sale(productsAfter)).toEqual(sale(productsBefore));
});

test('admin editor works at phone width without horizontal scrolling', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  const editor = await openEditor(page);
  await noHorizontalScroll(page);
  await editor.getByRole('tab', { name: /বাংলা/ }).click();
  await expect(editor.getByLabel('Director')).toHaveValue(BN.director);
  await noHorizontalScroll(page);
  await page.screenshot({ path: `${SHOT_DIR}/admin-editor-375.png`, fullPage: false });
  // Reorder performers on a phone.
  await editor.getByRole('button', { name: 'Move performer 2 up' }).click();
  await expect(editor.getByLabel('Performer name').first()).toHaveValue(BN.cast[1]);
  await editor.getByRole('button', { name: 'Move performer 1 down' }).click();
  await expect(editor.getByLabel('Performer name').first()).toHaveValue(BN.cast[0]);
  await expect(editor.locator('.pe-status').first()).toHaveText('All changes saved');
});
