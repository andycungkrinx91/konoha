import { test, expect } from '@playwright/test';
import { loginAndUnlock } from './auth_helper.ts';

test.describe('Standalone Yamanaka Creative Studio Menu, Beta Badge & CPU/iGPU Suite', () => {
  test('Sidebar Yamanaka entry + Beta badge, 3 generator tabs, Storyboard -> 2D Anime handoff, CPU/iGPU switch, mobile reflow', async ({ page }) => {
    test.setTimeout(90000);
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await loginAndUnlock(page);

    // Unified Yamanaka Studio main menu section with Beta badge and 2D Studio + 3D Studio submenus
    const studioSection = page.getByTestId('nav-section-yamanaka-studio');
    await expect(studioSection).toBeVisible({ timeout: 15000 });
    await expect(studioSection).toContainText('Yamanaka Studio');
    await expect(page.getByTestId('nav-section-badge-yamanaka-studio')).toHaveText('Beta');

    const nav2d = page.getByTestId('nav-item-yamanaka');
    await expect(nav2d).toBeVisible({ timeout: 15000 });
    await expect(nav2d).toContainText('2D Studio');
    await expect(page.getByTestId('nav-badge-yamanaka')).toHaveText('Beta');

    const nav3d = page.getByTestId('nav-item-yamanaka-3d');
    await expect(nav3d).toBeVisible({ timeout: 15000 });
    await expect(nav3d).toContainText('3D Studio');
    await expect(page.getByTestId('nav-badge-yamanaka-3d')).toHaveText('Beta');

    // Navigate to 3D Studio submenu first, then switch to 2D Studio submenu
    await nav3d.click();
    await expect(page).toHaveURL(/\/3d\/maker$/, { timeout: 15000 });

    await nav2d.click();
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
    await expect(page.getByTestId('dock-item-yamanaka-3d')).toBeVisible();

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
