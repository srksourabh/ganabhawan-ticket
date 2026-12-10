import { Page, Locator } from '@playwright/test';

/** /book/<productId>: buyer details, quantity and "Add to cart" (payment happens at /cart/checkout). */
export class BookingPage {
  readonly page: Page;
  readonly nameInput: Locator;
  readonly emailInput: Locator;
  readonly phoneInput: Locator;
  readonly qtySelect: Locator;
  readonly addToCartButton: Locator;
  readonly reserveButton: Locator;
  readonly errorMessage: Locator;
  readonly successBanner: Locator;

  constructor(page: Page) {
    this.page = page;
    this.nameInput = page.locator('#buyer-name');
    this.emailInput = page.locator('#buyer-email');
    this.phoneInput = page.locator('#buyer-phone');
    this.qtySelect = page.locator('#qty');
    this.addToCartButton = page.locator('button', { hasText: /Add to cart|কার্টে যোগ করুন/i });
    this.reserveButton = page.locator('a[href="/cart"]', { hasText: /Continue to payment|পেমেন্ট/i });
    this.errorMessage = page.locator('p[role="alert"]');
    this.successBanner = page.locator('.banner--ok');
  }

  async goto(productId: string) {
    await this.page.context().addCookies([
      { name: 'samatat-locale', value: 'en', domain: 'localhost', path: '/' },
    ]);
    await this.page.goto(`/book/${productId}`);
    await this.page.waitForLoadState('domcontentloaded');
  }

  async fillBuyerDetails(name: string, email: string, phone: string, quantity = 1) {
    await this.nameInput.waitFor({ state: 'visible' });
    await this.nameInput.fill(name);
    await this.emailInput.fill(email);
    await this.phoneInput.fill(phone);
    await this.qtySelect.selectOption(`${quantity}`);
  }

  async addToCart() {
    await this.addToCartButton.click();
  }
}
