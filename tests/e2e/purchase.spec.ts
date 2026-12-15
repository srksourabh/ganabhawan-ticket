/**
 * Buying a ticket as a guest, end to end against the real server: the real product page, the
 * browser cart, guest checkout (/api/auth/guest), the server-priced cart checkout, the payment
 * order and its confirmation, and the thank-you page. Nothing is mocked; the server's
 * DEVELOPMENT payment adapter stands in for Razorpay (a local server never takes real money,
 * and the resulting booking is an internal test booking that the door and desk refuse).
 *
 * It CREATES bookings, so it runs only against a server on a LOCAL database:
 *   E2E_LOCAL_DATABASE=yes BASE_URL=http://localhost:3312 E2E_CLERK_PLACEHOLDER=1 npx playwright test tests/e2e/purchase.spec.ts
 * (server: APP_MODE=development, PAYMENT_PROVIDER=development, localhost APP_URL, local database).
 */
import { expect, test } from '@playwright/test';
import { BookingPage } from './pages/BookingPage';
import { CartPage } from './pages/CartPage';
import { LOCAL_DATA_RUN, prepareContext, seedLocal, type E2ESeed } from './support/local';

test.describe.configure({ mode: 'serial' });
test.skip(!LOCAL_DATA_RUN, 'Creates bookings: set E2E_LOCAL_DATABASE=yes and a loopback BASE_URL for a server on a local database.');

let seed: E2ESeed;
test.beforeAll(async () => { seed = await seedLocal(); });
test.beforeEach(async ({ context }) => { await prepareContext(context); });

const buyer = () => ({ name: 'Sourav Kumar', email: `buyer-${seed.stamp}@example.test`, phone: '9876543210' });

test.describe('Ticket Purchase & Checkout Flow', () => {
  test('select a ticket, enter buyer details and add it to the cart', async ({ page }) => {
    const booking = new BookingPage(page);
    await booking.goto(seed.saleProduct.id);
    await expect(page.locator('.book-plan__show')).toContainText(seed.saleProduct.showTitle);
    const b = buyer();
    await booking.fillBuyerDetails(b.name, b.email, b.phone, 2);
    await booking.addToCart();
    await expect(booking.successBanner).toBeVisible();
    await expect(booking.reserveButton).toBeVisible();

    const cart = new CartPage(page);
    await booking.reserveButton.click();
    await page.waitForURL('**/cart');
    await expect(cart.cartItems).toHaveCount(1);
    await expect(cart.cartItems.first()).toContainText(seed.saleProduct.showTitle);
    await expect(cart.totalDisplay).toContainText(`₹${((seed.saleProduct.price * 2) / 100).toLocaleString('en-IN')}`);
  });

  test('check out the cart as a guest and pay: the server confirms and shows the thank-you page', async ({ page }) => {
    const booking = new BookingPage(page);
    await booking.goto(seed.saleProduct.id);
    const b = buyer();
    await booking.fillBuyerDetails(b.name, b.email, b.phone, 1);
    await booking.addToCart();
    await booking.reserveButton.click();
    await page.waitForURL('**/cart');
    await new CartPage(page).proceedToCheckout();

    await expect(page.locator('article', { hasText: seed.saleProduct.showTitle })).toBeVisible();
    await page.locator('input[name="buyerName"]').fill(b.name);
    const email = page.locator('input[name="buyerEmail"]');
    if (await email.isEditable()) await email.fill(b.email);
    await page.locator('input[name="buyerPhone"]').fill(b.phone);
    const pay = page.locator('form button[type="submit"].btn--primary');
    await expect(pay).toContainText(/Pay|পেমেন্ট/);
    await pay.click();

    await page.waitForURL(/\/thank-you\?checkout=/, { timeout: 60_000 });
    await expect(page.getByRole('heading', { name: 'Thank you' })).toBeVisible();
    // The paid line left the cart.
    await page.goto('/cart');
    await expect(new CartPage(page).emptyNotice).toBeVisible();
  });
});
