import { test, expect } from '../../fixtures/test';

/**
 * Smoke test: with a reused authenticated session, the app shell loads at the
 * root and produces no uncaught console/page errors. This is the minimal
 * end-to-end signal that auth + app rendering work together.
 */
/** How Chromium words a report-only violation, in its older and its newer versions. */
const REPORT_ONLY = /\[Report Only\]|policy is report-only/i;

test.describe('App smoke', () => {
  test('home loads authenticated with no console errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      // The content security policy is report-only (B1-1880): the browser logs what it would
      // have blocked as an error and blocks nothing. That is a note for whoever tightens the
      // policy, which the app server's log keeps, not a failure of this page.
      if (msg.type() === 'error' && !REPORT_ONLY.test(msg.text())) errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForLoadState('networkidle');

    // We must not have been bounced back to the sign-in screen.
    await expect(page).not.toHaveURL(/\/sign-in/);
    // The app shell rendered something.
    await expect(page.locator('body')).toBeVisible();

    expect(errors, `Console/page errors:\n${errors.join('\n')}`).toEqual([]);
  });
});
