import { test, expect } from '@playwright/test';
import { loginAndUnlock, resetAuthToCustomPassword } from './auth_helper.js';

const BASE_URL = 'http://127.0.0.1:4173';

test.describe('Animated Error Experience & Routing', () => {
  test('404 Page: renders inside app layout with radar animation and readable breadcrumb', async ({ page }) => {
    await loginAndUnlock(page);

    // Navigate to unknown route
    await page.goto(`${BASE_URL}/this-route-does-not-exist`);
    await page.waitForTimeout(500);

    // Header and sidebar stay present (rendered inside app layout)
    await expect(page.locator('#konoha-app-root')).toBeVisible();

    // Breadcrumb displays "Not Found", NEVER raw route segment
    const breadcrumb = page.locator('header .font-extrabold');
    await expect(breadcrumb).toContainText('Not Found');

    // Status 404 tag and title
    await expect(page.locator('text=STATUS 404')).toBeVisible();
    await expect(page.locator('h2', { hasText: 'Page Not Found' })).toBeVisible();

    // Animated SVG radar
    const radar = page.locator('.radar-sweep');
    await expect(radar).toBeVisible();

    // Action buttons
    const dashboardBtn = page.locator('button, a', { hasText: 'Go to Dashboard' });
    await expect(dashboardBtn).toBeVisible();
  });

  test('/skill redirect: navigating to /skill redirects to /skills cleanly', async ({ page }) => {
    await page.goto(`${BASE_URL}/skill`);
    await page.waitForTimeout(800);

    // Verify redirected URL is /skills
    expect(page.url()).toContain('/skills');
  });

  test('Sanitized Copy Error Details button', async ({ page }) => {
    await loginAndUnlock(page);
    await page.goto(`${BASE_URL}/unknown-error-test-path`);
    await page.waitForTimeout(500);

    const copyBtn = page.locator('button', { hasText: 'Copy Details' });
    await expect(copyBtn).toBeVisible();

    // Grant clipboard permissions
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);

    await copyBtn.click();
    await page.waitForTimeout(300);

    // Verify toast feedback
    const toastHost = page.locator('aside[aria-label="Notifications"]');
    await expect(toastHost).toContainText('Sanitized error details copied');

    // Read clipboard content
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    const parsed = JSON.parse(clipboardText);

    expect(parsed.status).toBe(404);
    expect(parsed.path).toBe('/unknown-error-test-path');
    expect(parsed.error_id).toBeTruthy();
    // Invariant: no stack traces, file paths, or credentials in copied details
    expect(parsed.stack).toBeUndefined();
  });

  test('Unknown /api/* route returns structured JSON 404 (never HTML)', async ({ request }) => {
    // Reads now require a credential, and an unauthenticated caller is answered 401 before
    // routing so a probe cannot enumerate which routes exist. The shape guarantee below
    // (JSON, never HTML) still applies to both answers.
    const unauthenticated = await request.get(`${BASE_URL}/api/v1/nonexistent-test-route`, {
      headers: { 'User-Agent': 'Konoha-CLI/2.2.0' }
    });
    expect(unauthenticated.status()).toBe(401);
    expect(unauthenticated.headers()['content-type'] || '').toContain('application/json');

    // A CSRF token is not a credential, so it must NOT reach the router: only a real
    // session does. /api/v1/csrf is reachable before login and returns a derived value.
    const csrf = await request.get(`${BASE_URL}/api/v1/csrf`);
    const csrfToken = csrf.ok() ? (await csrf.json()).token : '';
    const withCsrf = await request.get(`${BASE_URL}/api/v1/nonexistent-test-route`, {
      headers: { 'User-Agent': 'Konoha-CLI/2.2.0', 'X-Konoha-Web-Token': csrfToken }
    });
    expect(withCsrf.status()).toBe(401);

    // The suite hardens the store to a known password; logging in with a guess would make
    // this spec depend on whatever a previous spec left behind.
    const e2ePassword = 'secure-shinobi-2026!';
    await resetAuthToCustomPassword(request, e2ePassword);
    const login = await request.post(`${BASE_URL}/api/v1/auth/login`, {
      data: { password: e2ePassword }
    });
    expect(login.ok()).toBeTruthy();
    // Playwright returns `set-cookie` as one joined string, not an array; headersArray is
    // the per-header view. Only the cookie pairs are needed, not their attributes.
    const cookies = login.headersArray()
      .filter((h) => h.name.toLowerCase() === 'set-cookie')
      .map((h) => h.value.split(';')[0])
      .join('; ');
    const res = await request.get(`${BASE_URL}/api/v1/nonexistent-test-route`, {
      headers: { 'User-Agent': 'Konoha-CLI/2.2.0', Cookie: cookies }
    });
    expect(res.status()).toBe(404);

    const contentType = res.headers()['content-type'] || '';
    expect(contentType).toContain('application/json');

    const json = await res.json();
    expect(json.status).toBe(404);
    expect(json.code).toBe('NOT_FOUND');
    expect(json.error_id).toBeTruthy();
  });
});
