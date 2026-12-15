/**
 * Shared set-up for the browser specs that run against a locally started server.
 *
 * NOTE: playwright.config.ts starts `npm run dev`, which reads .env.local — and .env.local may
 * point at a shared (staging) database. Specs that CHANGE data (programme-content.spec.ts) refuse
 * to run unless E2E_LOCAL_DATABASE=yes confirms the server at BASE_URL uses a local database and
 * BASE_URL is a loopback address. Read-only specs (language-switcher.spec.ts) only browse.
 *
 *   E2E_CLERK_PLACEHOLDER=1  the server runs with a placeholder Clerk test key (no Clerk instance
 *                            for localhost): pages then skip Clerk's development handshake and the
 *                            visitor is simply signed out of Clerk. Staff sign-in is unaffected.
 */
import { expect, type BrowserContext, type Page } from '@playwright/test';

export const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

export function isLoopbackUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

/** Data-changing specs run only when the operator confirms a local database behind a loopback BASE_URL. */
export const LOCAL_DATA_RUN = process.env.E2E_LOCAL_DATABASE === 'yes' && isLoopbackUrl(BASE_URL);

/** Every new context: Clerk placeholder (if configured) and the cookie banner answered ("necessary only"). */
export async function prepareContext(context: BrowserContext) {
  if (process.env.E2E_CLERK_PLACEHOLDER) {
    // Clerk's development handshake runs when its "dev browser" cookie is missing
    // (__clerk_hs_reason=dev-browser-missing); a placeholder value means "signed out of Clerk".
    await context.addCookies([{ name: '__clerk_db_jwt', value: 'e2e-placeholder', domain: new URL(BASE_URL).hostname, path: '/' }]);
    // The placeholder key names no real Clerk instance: Clerk's browser script would fail its
    // handshake and reload the page in a loop. Without it the site runs as when Clerk is
    // unavailable (supported: the header keeps its own sign-in link).
    await context.route(/^https:\/\/[^/]*clerk\.accounts\.dev\//, (route) => route.abort());
  }
  await context.addInitScript(() => {
    try { window.localStorage.setItem('samatat-cookie-consent', 'declined'); } catch { /* ignore */ }
  });
}

/** Choose a language with the site header's switcher (the only language control on public pages). */
export async function setLanguage(page: Page, lang: 'en' | 'bn') {
  const button = page.locator('.site-header .locale-toggle').getByRole('button', { name: lang === 'en' ? 'EN' : 'বাং' });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
}

export async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'no horizontal scrolling').toBeLessThanOrEqual(1);
}

export type CatalogueShow = {
  id: string; title: string; title_bn: string; starts_at: string;
  synopsis: string; synopsis_bn: string;
  programme_content?: { subtitle?: { en: string; bn: string }; synopsis?: { en: string; bn: string } };
};

/** What the page must show for a programme in a language: that language's text, else the other one. */
export function expectedText(value: { en: string; bn: string } | undefined, lang: 'en' | 'bn'): string {
  if (!value) return '';
  const other = lang === 'en' ? 'bn' : 'en';
  return value[lang]?.trim() ? value[lang] : value[other] ?? '';
}

/** What seed-e2e.ts created for one spec file (synthetic, local database only). */
export type E2ESeed = {
  stamp: string;
  scanner: { email: string; password: string };
  gateShow: { id: string; title: string };
  saleProduct: { id: string; showTitle: string; price: number };
  ticket: { id: string; bookingId: string; token: string };
};

/**
 * Runs tests/e2e/support/seed-e2e.ts in a separate Node process (the app's own purchase code with
 * the Razorpay stand-in) and returns what it made. Only for LOCAL_DATA_RUN; the script refuses a
 * non-loopback DATABASE_URL by itself as well. The environment must match the server's
 * (DATABASE_URL, CREDENTIAL_KEY, RAZORPAY_KEY_ID): start both from the same shell settings.
 */
export async function seedLocal(): Promise<E2ESeed> {
  const { execFileSync } = await import('node:child_process');
  const { resolve } = await import('node:path');
  const root = process.cwd(); // Playwright runs from the repository root
  const out = execFileSync(process.execPath, [resolve(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), resolve(root, 'tests', 'e2e', 'support', 'seed-e2e.ts')], { cwd: root, env: process.env, encoding: 'utf8', timeout: 180_000 });
  return JSON.parse(out.trim().split('\n').pop()!) as E2ESeed;
}

/** Staff sign-in through the real form (password sign-in is rate limited: reuse the cookie). */
export async function staffSignIn(page: Page, portal: 'gate' | 'admin', email: string, password: string) {
  await page.goto(`/${portal}/login`);
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 60_000 });
  return (await page.context().cookies()).filter((c) => c.name === 'festival_session');
}
