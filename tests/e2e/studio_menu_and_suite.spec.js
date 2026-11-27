import { test, expect } from '@playwright/test';
import { loginAndUnlock } from './auth_helper.js';

test.describe('Standalone Yamanaka Creative Studio Menu, Beta Badge & CPU/iGPU Suite', () => {
  test('Sidebar Yamanaka entry + Beta badge, 3 generator tabs, Storyboard -> 2D Anime handoff, CPU/iGPU switch, mobile reflow', async ({ page }) => {
    test.setTimeout(90000);
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await loginAndUnlock(page);

    // Standalone Yamanaka menu entry with prominent Beta badge is visible in desktop sidebar
    const navItem = page.getByTestId('nav-item-yamanaka');
    await expect(navItem).toBeVisible({ timeout: 15000 });
    await expect(navItem).toContainText('Yamanaka');
    const navBetaBadge = page.getByTestId('nav-badge-yamanaka');
    await expect(navBetaBadge).toBeVisible();
    await expect(navBetaBadge).toHaveText('Beta');

    // Navigate directly via sidebar link
    await navItem.click();
    await expect(page).toHaveURL(/\/yamanaka$/, { timeout: 15000 });
    await expect(page.getByTestId('yamanaka-studio-page')).toBeVisible({ timeout: 15000 });

    // View header Beta badge and live host hardware summary
    await expect(page.getByTestId('yamanaka-beta-badge')).toHaveText('Beta');
    await expect(page.getByTestId('yamanaka-hardware-summary')).toContainText('Host worker:');
    await expect(page.getByTestId('yamanaka-compute-bar')).toBeVisible();

    // Switch compute modes (iGPU -> CPU Software) and confirm fallback viewport renders cleanly
    await page.getByTestId('yamanaka-compute-igpu').click();
    await expect(page.getByTestId('yamanaka-compute-igpu')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('yamanaka-compute-cpu').click();
    await expect(page.getByTestId('yamanaka-compute-cpu')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('viewport-cpu-fallback')).toBeVisible({ timeout: 10000 });

    // Storyboard Generator tab: empty state -> negative empty submit validation -> real API compile -> panels -> send to 2D Anime
    const storyboardTab = page.getByTestId('yamanaka-tab-storyboard');
    await storyboardTab.click();
    await expect(page.getByTestId('yamanaka-storyboard-workspace')).toBeVisible();
    await expect(page.getByTestId('storyboard-empty-state')).toBeVisible();

    // Negative check: empty prompt shows explicit validation error
    await page.getByTestId('storyboard-generate-btn').click();
    await expect(page.locator('[role="alert"]')).toContainText('Enter a story prompt');

    // Fill prompt and compile live via POST /api/v1/yamanaka/storyboard/generate
    await page.getByTestId('storyboard-prompt-input').fill(
      'Two couriers pause on a cedar village bridge at sunset while cherry petals drift across the river.'
    );
    await page.getByTestId('storyboard-generate-btn').click();
    await expect(page.getByTestId('storyboard-panels-grid')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('storyboard-panels-grid').locator('article')).toHaveCount(4);

    // Hand off compiled storyboard to 2D Anime Generator tab
    await page.getByTestId('storyboard-send-to-anime').click();
    await expect(page.getByTestId('yamanaka-anime-workspace')).toBeVisible();
    await expect(page.getByTestId('anime-canvas-cpu-stage')).toBeVisible({ timeout: 10000 });

    // Verify interactive transport controls work on CPU 2D Canvas renderer
    const playToggle = page.getByTestId('anime-play-toggle');
    await expect(playToggle).toHaveText('Pause');
    await playToggle.click();
    await expect(playToggle).toHaveText('Play');

    // Verify Toolchain & Hardware tab mounts cleanly
    await page.getByTestId('yamanaka-tab-setup').click();
    await expect(page.getByText('Hardware Acceleration & Compute Engine')).toBeVisible({ timeout: 10000 });

    // Verify mobile viewport (390px) reflow with zero horizontal overflow & BottomDock entry
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('yamanaka-tab-storyboard').click();
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    );
    expect(hasOverflow).toBe(false);
    await expect(page.getByTestId('dock-item-yamanaka')).toBeVisible();

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
