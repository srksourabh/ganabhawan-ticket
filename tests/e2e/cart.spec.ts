/**
 * The guest cart (/cart), against the real server and the real catalogue. The cart is built the
 * way a customer builds it: "Add daily" on two zones of a programme in /catalogue, then the
 * header's cart link (client-side navigation). A guest cart is deliberately NOT restored from
 * browser storage on a fresh page load (CartProvider: a new guest session starts empty), so the
 * old approach of pre-filling localStorage no longer describes the app.
 * Read-only for the server. Needs a programme with at least two daily zones on sale (any seeded
 * local database); the run fails, not skips, when there is none.
 */
import { test, expect, type Page } from '@playwright/test';
import { CartPage } from './pages/CartPage';
import { prepareContext } from './support/local';

test.beforeEach(async ({ context }) => {
  await prepareContext(context);
  await context.addInitScript(() => { try { window.localStorage.setItem('samatat-locale', 'en'); } catch { /* ignore */ } });
});

const paise = (text: string) => Math.round(Number(text.replace(/[^0-9.]/g, '')) * 100);

/** Picks the first programme with two daily zones on sale and adds the first zone `firstQty` times, the second once. */
async function fillCart(page: Page, firstQty = 2) {
  const cart = new CartPage(page);
  await page.goto('/catalogue');
  const add = page.locator('.zone-row button.btn--primary:not([disabled])');
  const tabs = page.locator('.pick-rail [role="tab"]');
  await expect(tabs.first()).toBeVisible({ timeout: 60_000 });
  const count = await tabs.count();
  for (let i = 0; i < count && (await add.count()) < 2; i += 1) {
    await tabs.nth(i).click();
    await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
  }
  await expect(add.nth(1), 'a programme with two daily zones on sale').toBeVisible();
  for (let i = 0; i < firstQty; i += 1) await add.nth(0).click();
  await add.nth(1).click();
  await page.locator('header a[href="/cart"]').first().click(); // client-side navigation keeps the guest cart
  await page.waitForURL('**/cart');
  await expect(cart.cartItems).toHaveCount(2);
  const price = async (i: number) => paise((await cart.cartItems.nth(i).locator('strong').last().textContent()) ?? '');
  return { cart, unit: [await price(0), await price(1)] };
}
const total = async (cart: CartPage) => paise((await cart.totalDisplay.locator('span').last().textContent()) ?? '');
const qty = (cart: CartPage, i: number) => cart.cartItems.nth(i).locator('.qty-stepper span');

test.describe('Cart Operations', () => {
  test('should render empty cart notice when the cart is empty', async ({ page }) => {
    const cartPage = new CartPage(page);
    await cartPage.goto();
    await expect(cartPage.emptyNotice).toBeVisible();
  });

  test('should show the added items and their total', async ({ page }) => {
    const { cart, unit } = await fillCart(page);
    await expect(qty(cart, 0)).toHaveText('2');
    await expect(qty(cart, 1)).toHaveText('1');
    expect(await total(cart)).toBe(2 * unit[0] + unit[1]);
  });

  test('should increase item quantity with stepper and update total', async ({ page }) => {
    const { cart, unit } = await fillCart(page);
    await cart.clickIncrease(1);
    await expect(qty(cart, 1)).toHaveText('2');
    await expect.poll(() => total(cart)).toBe(2 * unit[0] + 2 * unit[1]);
  });

  test('should enforce max tickets cap (6 tickets)', async ({ page }) => {
    const { cart } = await fillCart(page); // 3 tickets
    await cart.clickIncrease(1); // 4
    await cart.clickIncrease(1); // 5
    await cart.clickIncrease(1); // 6
    await expect(qty(cart, 1)).toHaveText('4');
    await expect(page.locator('p[role="alert"]')).toHaveCount(0);
    await cart.clickIncrease(1); // 7 → refused
    await expect(page.locator('p[role="alert"]')).toContainText(/up to 6 tickets/);
    await expect(qty(cart, 1)).toHaveText('4');
  });

  test('should remove item and update cart accordingly', async ({ page }) => {
    const { cart, unit } = await fillCart(page);
    await cart.removeItem(0);
    await expect(cart.cartItems).toHaveCount(1);
    await expect.poll(() => total(cart)).toBe(unit[1]);
  });
});
