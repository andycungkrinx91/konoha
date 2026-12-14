import { test, expect } from '@playwright/test';
import { loginAndUnlock } from './auth_helper.ts';

test.describe('Standalone Yamanaka Creative Studio Menu, Beta Badge & CPU/iGPU Suite', () => {
  test('Sidebar Yamanaka entry + Beta badge, Preset Deck + Advanced Drawer, Storyboard -> 2D Anime handoff, CPU/iGPU switch, mobile reflow', async ({ page }) => {
    test.setTimeout(90000);
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await loginAndUnlock(page);

    // Keep Storyboard compile deterministic against the real HTTP controller without waiting on external LLM routers
    await page.route('**/api/v1/yamanaka/storyboard/generate', async (route) => {
      const postText = route.request().postData() || '{}';
      try {
        const parsed = JSON.parse(postText) as Record<string, unknown>;
        await route.continue({ postData: JSON.stringify({ ...parsed, use_llm: false }) });
        return;
      } catch {
        // Fall through to default request body if payload is non-JSON
      }
      await route.continue();
    });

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

    // Navigate to 3D Studio + its dedicated Toolchain & Hardware (/3d/setup) route, then switch to 2D Studio
    await nav3d.click();
    await expect(page).toHaveURL(/\/3d\/maker$/, { timeout: 15000 });
    await expect(page.getByTestId('studio3d-subnav')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('yamanaka-threlte-prototype-stage')).toBeVisible({ timeout: 10000 });

    await page.getByTestId('studio3d-nav-setup').click();
    await expect(page).toHaveURL(/\/3d\/setup$/, { timeout: 15000 });
    await expect(page.getByText('Hardware Acceleration & Compute Engine')).toBeVisible({ timeout: 10000 });

    await nav2d.click();
    await expect(page).toHaveURL(/\/yamanaka$/, { timeout: 15000 });
    await expect(page.getByTestId('yamanaka-studio-view')).toBeVisible({ timeout: 15000 });

    // Simple Mode hero, Beta badge, pure-script studio card, and preset deck visibility
    await expect(page.getByTestId('yamanaka-beta-badge')).toHaveText('Beta');
    await expect(page.getByTestId('yamanaka-pure-script-studio')).toBeVisible();

    const presetGrid = page.getByTestId('yamanaka-preset-grid');
    await expect(presetGrid).toBeVisible({ timeout: 10000 });
    for (const presetId of ['product_shot', 'character', 'room', 'logo_3d', 'cinematic']) {
      await expect(presetGrid.getByTestId(`yamanaka-preset-${presetId}`)).toBeVisible();
    }
    await presetGrid.getByTestId('yamanaka-preset-cinematic').click();
    await expect(presetGrid.getByTestId('yamanaka-preset-cinematic')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('yamanaka-quick-prompt')).toBeVisible();
    await expect(page.getByTestId('yamanaka-quick-generate-btn')).toBeVisible();

    // Advanced Settings drawer starts collapsed, then reveals compute, capabilities, and 2D tools
    const advToggle = page.getByTestId('yamanaka-advanced-toggle');
    await expect(advToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('yamanaka-advanced-drawer')).toHaveCount(0);

    await advToggle.click();
    await expect(advToggle).toHaveAttribute('aria-expanded', 'true');
    const advDrawer = page.getByTestId('yamanaka-advanced-drawer');
    await expect(advDrawer).toBeVisible({ timeout: 10000 });

    await expect(advDrawer).toContainText('FFmpeg:', { timeout: 10000 });
    await expect(advDrawer).toContainText('Chromium:', { timeout: 10000 });

    // Switch compute modes (iGPU -> CPU Software)
    await page.getByTestId('yamanaka-compute-igpu').click();
    await expect(page.getByTestId('yamanaka-compute-igpu')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('yamanaka-compute-cpu').click();
    await expect(page.getByTestId('yamanaka-compute-cpu')).toHaveAttribute('aria-pressed', 'true');

    // Storyboard Generator tab: empty state -> negative empty submit validation -> API compile -> panels -> send to 2D Anime
    const storyboardTab = page.getByTestId('yamanaka-tab-storyboard');
    await storyboardTab.click();
    await expect(storyboardTab).toHaveAttribute('aria-selected', 'true');
    const storyboardWorkspace = page.getByTestId('yamanaka-storyboard-workspace');
    await expect(storyboardWorkspace).toBeVisible();
    await expect(page.getByTestId('storyboard-empty-state')).toBeVisible();

    // Negative check: empty prompt shows explicit validation alert
    await page.getByTestId('storyboard-generate-btn').click();
    await expect(storyboardWorkspace.locator('[role="alert"]')).toContainText('Enter a story prompt');

    // Fill prompt and compile live via POST /api/v1/yamanaka/storyboard/generate
    await page.getByTestId('storyboard-prompt-input').fill(
      'Two couriers pause on a cedar village bridge at sunset while cherry petals drift across the river.'
    );
    await page.getByTestId('storyboard-generate-btn').click();
    await expect(page.getByTestId('storyboard-panels-grid')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('storyboard-panels-grid').locator('article')).toHaveCount(4);

    // Hand off compiled storyboard to 2D Anime Generator tab
    await page.getByTestId('storyboard-send-to-anime').click();
    await expect(page.getByTestId('yamanaka-tab-anime')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('yamanaka-anime-workspace')).toBeVisible();
    await expect(page.getByTestId('anime-canvas-cpu-stage')).toBeVisible({ timeout: 10000 });

    // Verify interactive transport controls work on CPU 2D Canvas renderer
    const playToggle = page.getByTestId('anime-play-toggle');
    await expect(playToggle).toHaveText('Pause');
    await playToggle.click();
    await expect(playToggle).toHaveText('Play');

    // Verify mobile viewport (390px) reflow with zero horizontal overflow & BottomDock entry
    await page.setViewportSize({ width: 390, height: 844 });
    await storyboardTab.click();
    await expect(storyboardWorkspace).toBeVisible();
    const layoutMetrics = await page.evaluate(() => {
      const stage = document.querySelector('.konoha-vt-stage');
      return {
        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
        stageOverflow: stage ? stage.scrollWidth > stage.clientWidth + 2 : false
      };
    });
    expect(layoutMetrics.docOverflow).toBe(false);
    expect(layoutMetrics.stageOverflow).toBe(false);
    await expect(page.getByTestId('dock-item-yamanaka')).toBeVisible();
    await expect(page.getByTestId('dock-item-yamanaka-3d')).toBeVisible();

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
