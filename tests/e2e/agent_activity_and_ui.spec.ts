import { test, expect } from '@playwright/test';
import { loginAndUnlock } from './auth_helper.ts';

interface WindowWithThemeState extends Window {
  __themeState?: {
    applyTheme: (theme: string, mode?: 'light' | 'dark') => void;
  };
}

test.describe('Konoha 2D Village Agent Activity, Weapons, Bottom Dock & Hidden Menus', () => {
  test('Overview -> 2D Konoha Village visualization, combat formation, zoom/pan, node inspection, Bottom Dock, and hidden Yamanaka/3D Studio menus', async ({ page }) => {
    test.setTimeout(120000);
    await loginAndUnlock(page);

    // Overview has zero debug LIVE / Pulse Active slop badges or pulsing dots
    await expect(page.locator('.telemetry-lamp-beacon')).toHaveCount(0);
    await expect(page.getByText('Pulse Active')).toHaveCount(0);
    await expect(page.getByText('Live SSE')).toHaveCount(0);

    // Verify Yamanaka & 3D Studio remain hidden in the sidebar menu while Agent Activity is visible under Overview
    const sidebar = page.locator('aside');
    await expect(sidebar.getByText('Agent Activity')).toBeVisible();
    await expect(sidebar.getByText('Yamanaka 3D Studio')).toHaveCount(0);
    await expect(sidebar.getByText('3D Model Maker')).toHaveCount(0);

    // Bottom Dock is mobile-only by design (`lg:hidden`): hidden at desktop width, mounted below `lg`
    const dock = page.getByTestId('konoha-bottom-dock');
    await expect(dock).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(dock).toBeVisible();
    const dockActivityBtn = page.getByTestId('dock-item-activity');
    await expect(dockActivityBtn).toBeVisible();

    // Navigate to Agent Activity via Bottom Dock (defaults to 3D Floating-Island Village Vista)
    await dockActivityBtn.click();
    await expect(page).toHaveURL(/\/activity$/, { timeout: 15000 });
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.getByTestId('agent-activity-page')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('floating-village-stage')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('floating-village-stage')).toHaveAttribute('data-camera-preset', 'overview');

    // Switch to 2D Konoha Village view to exercise 2D SVG sprites, combat formation, zoom/pan & fullscreen
    await page.getByTestId('view-mode-spider').click();
    const villageSvg = page.getByTestId('agent-activity-spider-svg');
    await expect(villageSvg).toBeVisible();
    await expect(villageSvg).toHaveAttribute('data-village-mode', 'konoha-2d');
    await expect(page.getByTestId('activity-node-agent:sannin')).toBeVisible();

    const sanninSprite = page.getByTestId('ninja-sprite-sannin');
    await expect(sanninSprite).toBeVisible();
    const initialHref = await sanninSprite.getAttribute('href');
    expect(initialHref).toMatch(/\/ninjas\/01_sannin_(front|q34|walk|crouch|jump|fall|dash|work|ult)\.webp$/);

    // Verify Threlte 2D anime ninja stage renders in the inspector and supports continuous physics modes (Idle, Run, Jump/Fall, Dash)
    const threlteStage = page.getByTestId('threlte-ninja-2d-stage').first();
    await expect(threlteStage).toBeVisible();
    await page.getByTestId('threlte-mode-combat').first().click();
    await expect(threlteStage).toHaveAttribute('data-threlte-mode', 'combat');
    await page.getByTestId('threlte-mode-jump').first().click();
    await expect(threlteStage).toHaveAttribute('data-threlte-mode', 'jump');
    await page.getByTestId('threlte-mode-run').first().click();
    await expect(threlteStage).toHaveAttribute('data-threlte-mode', 'run');
    await page.getByTestId('threlte-mode-idle').first().click();
    await expect(threlteStage).toHaveAttribute('data-threlte-mode', 'idle');

    // Verify Konoha Village interactive continuous motion switcher (Jump -> Auto)
    await page.getByTestId('village-motion-jump').click();
    await expect(page.getByTestId('activity-node-agent:sannin')).toHaveAttribute('data-ninja-motion', 'jump');
    await page.getByTestId('village-motion-auto').click();

    // Verify clicking Combat Formation toggles battle-ready 2D weapon stances & preserves village state
    const formationStatus = page.getByTestId('spider-flip-status');
    await expect(formationStatus).toContainText('VILLAGE PATROL');

    const formationBtn = page.getByTestId('spider-flip-btn');
    await formationBtn.click();
    await expect(formationStatus).toContainText('COMBAT DRILL');
    await expect(formationStatus).toContainText('Shifts: 1');
    const combatHref = await sanninSprite.getAttribute('href');
    expect(combatHref).toMatch(/\/ninjas\/01_sannin_(work|ult|q34|dash)\.webp$/);
    await expect(page.getByTestId('ninja-vfx-sannin')).toBeVisible();

    // Click the central Hokage Leaf Crest directly on the SVG canvas to return to Village Patrol
    const hokageCrest = page.getByTestId('interactive-spider-core');
    await hokageCrest.click({ force: true });
    await expect(formationStatus).toContainText('VILLAGE PATROL');
    await expect(formationStatus).toContainText('Shifts: 2');

    // Verify Zoom In / Zoom Out / Reset View controls
    const zoomLabel = page.getByTestId('spider-zoom-level');
    await expect(zoomLabel).toHaveText('100%');
    await page.getByTestId('spider-zoom-in').click();
    await expect(zoomLabel).toHaveText('120%');
    await page.getByTestId('spider-zoom-out').click();
    await expect(zoomLabel).toHaveText('100%');
    await page.getByTestId('spider-zoom-in').click();
    await page.getByTestId('spider-reset-view').click();
    await expect(zoomLabel).toHaveText('100%');

    // Verify Fullscreen Konoha Village modal & zoom controls
    await page.getByTestId('activity-fullscreen-btn').click();
    await expect(page.getByTestId('activity-fullscreen-modal')).toBeVisible();
    await expect(page.getByTestId('agent-activity-spider-svg-fullscreen')).toHaveAttribute('data-village-mode', 'konoha-2d');
    await page.getByTestId('fullscreen-zoom-in').click();
    await expect(page.getByTestId('fullscreen-zoom-level')).toHaveText('120%');
    await page.getByTestId('fullscreen-zoom-reset').click();
    await expect(page.getByTestId('fullscreen-zoom-level')).toHaveText('100%');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('activity-fullscreen-modal')).toHaveCount(0);

    // Verify Node Inspection Drawer updates with 2D ninja portrait when clicking an agent station
    const kageNode = page.getByTestId('activity-node-agent:kage');
    if (await kageNode.count() > 0) {
      await kageNode.click({ force: true });
      await expect(page.getByTestId('inspector-node-label')).toContainText('@kage');
      await expect(page.getByTestId('inspector-ninja-portrait')).toBeVisible();
    }

    // Verify Accessible Table toggle works
    await page.getByTestId('view-mode-table').click();
    await expect(page.getByTestId('activity-accessible-table')).toBeVisible();
    await page.getByTestId('view-mode-spider').click();
    await expect(villageSvg).toBeVisible();

    // Verify Ninja Agents page renders living animated 2D portraits across roster including @sannin, @kage, and @yamanaka
    await page.goto('http://127.0.0.1:4173/agents', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('@sannin').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('@kage').first()).toBeVisible();
    await expect(page.getByTestId('agent-avatar-2d-sannin')).toBeVisible();
    await expect(page.getByTestId('agent-avatar-2d-sannin').locator('[data-ninja-alive="true"]')).toHaveCount(1);
    await expect(page.getByTestId('agent-avatar-2d-yamanaka')).toBeVisible();
    await expect(page.getByTestId('agent-avatar-2d-yamanaka').locator('[data-ninja-alive="true"]')).toHaveCount(1);
  });

  test('Realtime active agent renders 2D combat working pose, VFX aura, and weapon-anchored MCP tools', async ({ page }) => {
    test.setTimeout(60000);
    await loginAndUnlock(page);

    // Keep SSE deterministic for this mocked 3D HUD/navigation scenario so live idle heartbeats don't overwrite mocked counts
    await page.route('**/api/v1/events**', async (route) => {
      const payload = JSON.stringify({
        seq: 101,
        timestamp: new Date().toISOString(),
        operations: { working: 2, waiting_for_user: 1, needs_look: 1, standby: 5, team_load: 4, total_agents: 9 },
        server: { cpu_pct: 17.6, delay_ms: 1.9, rss_mb: 164, heap_mb: 88, active_connections: 4 }
      });
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `event: connected\ndata: ${payload}\n\nevent: server_metrics_updated\ndata: ${payload}\n\n`
      });
    });

    await page.route('**/api/v1/activity/live**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          seq: 42,
          timestamp: new Date().toISOString(),
          summary: {
            runtime_state: 'executing',
            active_agents: 2,
            total_agents: 8,
            active_tools: 2,
            total_tools: 3,
            connected_clients: 1,
            total_clients: 8,
            active_edges: 3,
            recent_calls_count: 4,
            recent_tokens_saved: 12450,
            spider_leg_count: 8,
            state_counts: { queued: 0, running: 2, completed: 1, failed: 0, paused: 6, 'awaiting-approval': 0 }
          },
          graph: {
            hub_id: 'agent:sannin',
            nodes: [
              { id: 'agent:sannin', key: 'sannin', type: 'agent', label: '@sannin', role: 'MCP Router', status: 'executing', execution_status: 'running', active: true, call_count: 3, tokens_saved: 4200 },
              { id: 'agent:jonin', key: 'jonin', type: 'agent', label: '@jonin', role: 'UI Specialist', status: 'executing', execution_status: 'running', active: true, call_count: 5, tokens_saved: 6100 },
              { id: 'agent:kage', key: 'kage', type: 'agent', label: '@kage', role: 'Chief Architect', status: 'standby', execution_status: 'paused', active: false, call_count: 0, tokens_saved: 0 },
              { id: 'client:antigravity', key: 'antigravity', type: 'client', label: 'Antigravity', status: 'executing', active: true, configured: true },
              { id: 'tool:code_search', key: 'code_search', type: 'tool', label: 'code_search', status: 'executing', active: true, call_count: 4, tokens_saved: 3200 },
              { id: 'tool:anti_slop', key: 'anti_slop', type: 'tool', label: 'anti_slop', status: 'executing', active: true, call_count: 2, tokens_saved: 1100 },
              { id: 'tool:find_skill', key: 'find_skill', type: 'tool', label: 'find_skill', status: 'standby', active: false, call_count: 1, tokens_saved: 800 }
            ],
            edges: [
              { id: 'client:antigravity->agent:sannin', source: 'client:antigravity', target: 'agent:sannin', active: true },
              { id: 'agent:sannin->agent:jonin', source: 'agent:sannin', target: 'agent:jonin', active: true },
              { id: 'agent:jonin->tool:code_search', source: 'agent:jonin', target: 'tool:code_search', active: true }
            ]
          },
          clients: [],
          tasks: [],
          recent_calls: [
            { id: 1, agent: 'jonin', tool: 'code_search', client: 'antigravity', query: 'SpiderCanvas', tokens_saved: 3200 }
          ]
        })
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('http://127.0.0.1:4173/activity');
    await expect(page.getByTestId('floating-village-stage')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('view-mode-spider').click();
    await expect(page.getByTestId('agent-activity-spider-svg')).toBeVisible({ timeout: 15000 });

    // Active working ninja (@jonin) completes its 0.5s arrival dash then renders 2D combat working pose + VFX aura
    const joninNode = page.getByTestId('activity-node-agent:jonin');
    await expect(joninNode).toHaveAttribute('data-ninja-working', 'true');
    await expect(joninNode).toHaveAttribute('data-ninja-pose', 'work');
    await expect(joninNode).toHaveAttribute('data-ninja-dashing', 'false', { timeout: 15000 });
    const joninHref = await page.getByTestId('ninja-sprite-jonin').getAttribute('href');
    expect(joninHref).toMatch(/\/ninjas\/06_jonin_(work|ult|q34|dash)\.webp$/);
    await expect(page.getByTestId('ninja-vfx-jonin')).toBeVisible();

    // Standby ninja (@kage) stays in standing/patrol 2D anime pose
    const kageNode = page.getByTestId('activity-node-agent:kage');
    await expect(kageNode).toHaveAttribute('data-ninja-working', 'false');
    await expect(kageNode).toHaveAttribute('data-ninja-pose', 'idle');
    const kageHref = await page.getByTestId('ninja-sprite-kage').getAttribute('href');
    expect(kageHref).toMatch(/\/ninjas\/03_kage_(front|walk|q34)\.webp$/);

    // MCP Tools render as distinct classified ninja weapon nodes
    await expect(page.getByTestId('activity-node-tool:code_search')).toHaveAttribute('data-weapon-type', 'shuriken');
    await expect(page.getByTestId('activity-node-tool:anti_slop')).toHaveAttribute('data-weapon-type', 'seal');
    await expect(page.getByTestId('activity-node-tool:find_skill')).toHaveAttribute('data-weapon-type', 'scroll');
  });

  test('Fullscreen Night Mission Village: 100vw/100vh coverage, atmosphere, working desk reactions, dash trail, token burst, camera zoom & hover glow', async ({ page }) => {
    test.setTimeout(60000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await loginAndUnlock(page);

    let phase = 0;
    await page.route('**/api/v1/activity/live**', async (route) => {
      const isSecondPhase = phase >= 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          seq: isSecondPhase ? 88 : 87,
          timestamp: new Date().toISOString(),
          summary: {
            runtime_state: 'executing',
            active_agents: 1,
            active_live_agents: 1,
            total_agents: 8,
            active_tools: 1,
            total_tools: 2,
            connected_clients: 1,
            total_clients: 8,
            active_edges: 2,
            recent_calls_count: isSecondPhase ? 6 : 4,
            recent_tokens_saved: isSecondPhase ? 16800 : 12000,
            spider_leg_count: 8,
            state_counts: { queued: 0, running: 1, completed: 1, failed: 0, paused: 7, 'awaiting-approval': 0 }
          },
          graph: {
            hub_id: 'agent:sannin',
            nodes: [
              { id: 'agent:sannin', key: 'sannin', type: 'agent', label: '@sannin', role: 'MCP Router', status: 'standby', active: false, working: false, call_count: 2, tokens_saved: 3000 },
              { id: 'agent:jonin', key: 'jonin', type: 'agent', label: '@jonin', role: 'UI Specialist', status: isSecondPhase ? 'standby' : 'executing', active: !isSecondPhase, working: !isSecondPhase, call_count: 5, tokens_saved: 6000 },
              { id: 'agent:anbu', key: 'anbu', type: 'agent', label: '@anbu', role: 'Backend Ops', status: isSecondPhase ? 'executing' : 'standby', active: isSecondPhase, working: isSecondPhase, call_count: isSecondPhase ? 4 : 1, tokens_saved: isSecondPhase ? 7800 : 3000 },
              { id: 'agent:kage', key: 'kage', type: 'agent', label: '@kage', role: 'Chief Architect', status: 'standby', active: false, working: false, call_count: 1, tokens_saved: 0 },
              { id: 'agent:akatsuki', key: 'akatsuki', type: 'agent', label: '@akatsuki', role: 'Security Auditor', status: 'standby', active: false, working: false, call_count: 0, tokens_saved: 0 },
              { id: 'agent:tokubetsu-jonin', key: 'tokubetsu-jonin', type: 'agent', label: '@tokubetsu-jonin', role: 'Technical Scribe', status: 'standby', active: false, working: false, call_count: 0, tokens_saved: 0 },
              { id: 'agent:yamanaka', key: 'yamanaka', type: 'agent', label: '@yamanaka', role: 'Spatial Artist', status: 'standby', active: false, working: false, call_count: 0, tokens_saved: 0 },
              { id: 'client:antigravity', key: 'antigravity', type: 'client', label: 'Antigravity', status: 'executing', active: true, configured: true },
              { id: 'tool:code_search', key: 'code_search', type: 'tool', label: 'code_search', status: 'executing', active: true, call_count: 4, tokens_saved: 3200 }
            ],
            edges: [
              { id: 'client:antigravity->agent:sannin', source: 'client:antigravity', target: 'agent:sannin', active: true },
              { id: 'agent:sannin->agent:jonin', source: 'agent:sannin', target: 'agent:jonin', active: !isSecondPhase },
              { id: 'agent:sannin->agent:anbu', source: 'agent:sannin', target: 'agent:anbu', active: isSecondPhase }
            ]
          },
          clients: [],
          tasks: [],
          recent_calls: [
            { id: 1, agent: isSecondPhase ? 'anbu' : 'jonin', tool: 'code_search', client: 'antigravity', query: 'SpiderFullscreenModal', tokens_saved: 4800 }
          ]
        })
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('http://127.0.0.1:4173/activity');
    await expect(page.getByTestId('floating-village-stage')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('view-mode-spider').click();
    await expect(page.getByTestId('agent-activity-spider-svg')).toBeVisible({ timeout: 15000 });

    // Open true 100vw/100vh fullscreen night mission village
    await page.getByTestId('activity-fullscreen-btn').click();
    const modal = page.getByTestId('activity-fullscreen-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toHaveAttribute('data-night-atmosphere', 'true');

    // Verify 100vw/100vh exact viewport coverage, portaled directly to document.body, zero scrollbars
    const layoutMetrics = await modal.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        parentTag: el.parentElement?.tagName || '',
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        modalScrollX: el.scrollWidth - el.clientWidth,
        modalScrollY: el.scrollHeight - el.clientHeight,
        docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    expect(layoutMetrics.parentTag).toBe('BODY');
    expect(layoutMetrics.left).toBe(0);
    expect(layoutMetrics.top).toBe(0);
    expect(layoutMetrics.width).toBe(layoutMetrics.innerWidth);
    expect(layoutMetrics.height).toBe(layoutMetrics.innerHeight);
    expect(layoutMetrics.modalScrollX).toBeLessThanOrEqual(0);
    expect(layoutMetrics.modalScrollY).toBeLessThanOrEqual(0);
    expect(layoutMetrics.docOverflowX).toBeLessThanOrEqual(0);
    const closeBox = await page.getByTestId('activity-fullscreen-close').boundingBox();
    expect(closeBox).not.toBeNull();
    if (!closeBox) throw new Error('Expected activity-fullscreen-close boundingBox');
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(layoutMetrics.innerWidth);

    // Clean header & counters: zero pulsing/status dots, zero debug LIVE/Live SSE text, clean Ninjas/Weapons/Clients/Saved counters
    await expect(modal.locator('.animate-ping')).toHaveCount(0);
    await expect(modal.getByText('Live SSE')).toHaveCount(0);
    const counters = page.getByTestId('fullscreen-clean-counters');
    await expect(counters).toContainText('Ninjas:');
    await expect(counters).toContainText('Weapons:');
    await expect(counters).toContainText('Clients:');
    await expect(counters).toContainText('Saved:');

    // Night mission atmosphere & environmental micro-motion elements
    await expect(page.getByTestId('village-night-vignette')).toBeVisible();
    await expect(page.getByTestId('fullscreen-village-depth-fog')).toBeVisible();
    await expect(page.getByTestId('fullscreen-ambient-particles')).toBeVisible();
    expect(await modal.locator('[data-village-tree-sway="true"]').count()).toBeGreaterThanOrEqual(9);
    expect(await modal.locator('[data-village-lamp="true"]').count()).toBeGreaterThanOrEqual(8);

    // WORKING status reactions on @jonin: internal desk glow, yellow pulsing ring, circling foot dust & breathing + 5s blink
    const fsJonin = page.getByTestId('fullscreen-activity-node-agent:jonin');
    await expect(fsJonin).toHaveAttribute('data-ninja-working', 'true');
    await expect(fsJonin).toHaveAttribute('data-ninja-breathing', 'true');
    await expect(fsJonin).toHaveAttribute('data-ninja-blink-cycle', '5s');
    await expect(page.getByTestId('fullscreen-desk-glow-jonin')).toBeVisible();
    await expect(page.getByTestId('fullscreen-working-ring-jonin')).toBeVisible();
    await expect(page.getByTestId('fullscreen-working-foot-dust-jonin')).toBeVisible();

    // IDLE ninja (@kage) never freezes: breathing & 5s blink remain active, hover illuminates nameplate
    const fsKage = page.getByTestId('fullscreen-activity-node-agent:kage');
    await expect(fsKage).toHaveAttribute('data-ninja-breathing', 'true');
    await expect(fsKage).toHaveAttribute('data-ninja-blink-cycle', '5s');
    const kageNameplate = page.getByTestId('fullscreen-nameplate-agent:kage');
    await expect(kageNameplate).toHaveAttribute('data-nameplate-glow', 'false');
    await fsKage.hover({ force: true });
    await expect(kageNameplate).toHaveAttribute('data-nameplate-glow', 'true');

    // @yamanaka aligns on the South perimeter arc below @akatsuki & @tokubetsu-jonin, clear of the Hokage Leaf Seal and neighboring nameplates
    const sealBox = await page.getByTestId('fullscreen-interactive-spider-core').boundingBox();
    const yamanakaPlate = await page.getByTestId('fullscreen-nameplate-agent:yamanaka').boundingBox();
    const akatsukiPlate = await page.getByTestId('fullscreen-nameplate-agent:akatsuki').boundingBox();
    const tokubetsuPlate = await page.getByTestId('fullscreen-nameplate-agent:tokubetsu-jonin').boundingBox();
    expect(sealBox && yamanakaPlate && akatsukiPlate && tokubetsuPlate).toBeTruthy();
    if (!sealBox || !yamanakaPlate || !akatsukiPlate || !tokubetsuPlate) {
      throw new Error('Expected fullscreen village bounding boxes to be non-null');
    }
    expect(yamanakaPlate.y).toBeGreaterThan(akatsukiPlate.y);
    expect(yamanakaPlate.y).toBeGreaterThan(tokubetsuPlate.y);
    expect(yamanakaPlate.y).toBeGreaterThan(sealBox.y + sealBox.height + 80);
    expect(akatsukiPlate.x + akatsukiPlate.width).toBeLessThan(yamanakaPlate.x);
    expect(yamanakaPlate.x + yamanakaPlate.width).toBeLessThan(tokubetsuPlate.x);

    // Character click: smooth camera zoom-in + slide-in detail card
    const detailCard = page.getByTestId('fullscreen-detail-card');
    await expect(detailCard).toHaveAttribute('data-open', 'false');
    await fsKage.click({ force: true });
    await expect(page.getByTestId('fullscreen-zoom-level')).toHaveText('165%');
    await expect(detailCard).toHaveAttribute('data-open', 'true');
    await expect(detailCard.getByTestId('inspector-node-label')).toContainText('@kage');

    // Ground click: zoom back out & slide detail card closed (open upper-left night terrain)
    const fsSvg = page.getByTestId('agent-activity-spider-svg-fullscreen');
    await fsSvg.click({ position: { x: 240, y: 200 } });
    await expect(page.getByTestId('fullscreen-zoom-level')).toHaveText('100%');
    await expect(detailCard).toHaveAttribute('data-open', 'false');

    // Active agent shift & token saved increase -> physical dash trail + token particle burst
    phase = 1;
    await page.getByTestId('fullscreen-spider-flip-btn').click();
    await expect(page.getByTestId('fullscreen-village-dash-trail')).toBeVisible({ timeout: 3000 });
    await expect(page.getByTestId('fullscreen-token-burst-layer')).toBeVisible({ timeout: 8000 });

    // Choosing a Light Mode theme updates 2D full screen live instead of forcing dark mode
    await page.evaluate(() => { (window as WindowWithThemeState).__themeState?.applyTheme('hokage-gold', 'light'); });
    await expect(modal).toHaveAttribute('data-theme-mode', 'light');
    await expect(modal).toHaveAttribute('data-night-atmosphere', 'false');
    await expect(modal).toHaveAttribute('data-active-theme', 'hokage-gold');
    const fsLightBg = await modal.evaluate((el) => window.getComputedStyle(el).backgroundColor);
    expect(fsLightBg).not.toBe('rgb(5, 8, 17)');
    await page.evaluate(() => { (window as WindowWithThemeState).__themeState?.applyTheme('sharingan', 'dark'); });

    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);

    expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Unexpected page errors: ${pageErrors.join('; ')}`).toEqual([]);
  });

  test('3D Floating-Island Ninja Village: overview vista, Operations & Server HUD, Radar Minimap, Division Quick-Jump & CPU fallback', async ({ page }) => {
    test.setTimeout(60000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await loginAndUnlock(page);

    // Keep SSE deterministic for this mocked 3D HUD/navigation scenario so live idle heartbeats don't overwrite mocked counts
    await page.route('**/api/v1/events**', async (route) => {
      const payload = JSON.stringify({
        seq: 101,
        timestamp: new Date().toISOString(),
        operations: { working: 2, waiting_for_user: 1, needs_look: 1, standby: 5, team_load: 4, total_agents: 9 },
        server: { cpu_pct: 17.6, delay_ms: 1.9, rss_mb: 164, heap_mb: 88, active_connections: 4 }
      });
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `event: connected\ndata: ${payload}\n\nevent: server_metrics_updated\ndata: ${payload}\n\n`
      });
    });

    await page.route('**/api/v1/activity/live**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          seq: 101,
          timestamp: new Date().toISOString(),
          operations: {
            working: 2,
            waiting_for_user: 1,
            needs_look: 1,
            standby: 5,
            team_load: 4,
            total_agents: 9
          },
          server: {
            cpu_pct: 17.6,
            delay_ms: 1.9,
            rss_mb: 164,
            heap_mb: 88,
            active_connections: 4
          },
          handoffs: [
            { from_agent: 'sannin', to_agent: 'jonin', tool: 'code_search', timestamp: new Date().toISOString() }
          ],
          summary: {
            runtime_state: 'executing',
            active_agents: 2,
            active_live_agents: 2,
            total_agents: 9,
            active_tools: 1,
            total_tools: 2,
            connected_clients: 1,
            total_clients: 8,
            active_edges: 2,
            recent_calls_count: 5,
            recent_tokens_saved: 14200,
            spider_leg_count: 8,
            state_counts: { queued: 0, running: 2, completed: 1, failed: 1, paused: 4, 'awaiting-approval': 1 }
          },
          graph: {
            hub_id: 'agent:sannin',
            nodes: [
              { id: 'agent:sannin', key: 'sannin', type: 'agent', label: '@sannin', squad: 'command', status: 'standby', active: false, working: false },
              { id: 'agent:kage', key: 'kage', type: 'agent', label: '@kage', squad: 'command', status: 'standby', active: false, working: false, execution_status: 'awaiting-approval' },
              { id: 'agent:jonin', key: 'jonin', type: 'agent', label: '@jonin', squad: 'engineering', status: 'executing', active: true, working: true, last_tool: 'code_search' },
              { id: 'agent:anbu', key: 'anbu', type: 'agent', label: '@anbu', squad: 'engineering', status: 'executing', active: true, working: true, last_tool: 'lint' },
              { id: 'agent:yamanaka', key: 'yamanaka', type: 'agent', label: '@yamanaka', squad: 'engineering', status: 'standby', active: false, working: false },
              { id: 'agent:chunin', key: 'chunin', type: 'agent', label: '@chunin', squad: 'intel', status: 'standby', active: false, working: false },
              { id: 'agent:genin', key: 'genin', type: 'agent', label: '@genin', squad: 'intel', status: 'standby', active: false, working: false },
              { id: 'agent:tokubetsu-jonin', key: 'tokubetsu-jonin', type: 'agent', label: '@tokubetsu-jonin', squad: 'command', status: 'standby', active: false, working: false },
              { id: 'agent:akatsuki', key: 'akatsuki', type: 'agent', label: '@akatsuki', squad: 'security', status: 'failed', active: false, working: false, execution_status: 'failed' },
              { id: 'client:antigravity', key: 'antigravity', type: 'client', label: 'Antigravity', status: 'executing', active: true, configured: true },
              { id: 'tool:code_search', key: 'code_search', type: 'tool', label: 'code_search', status: 'executing', active: true }
            ],
            edges: [
              { id: 'e1', source: 'agent:sannin', target: 'agent:jonin', active: true }
            ]
          },
          clients: [],
          tasks: [],
          recent_calls: []
        })
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('http://127.0.0.1:4173/activity');

    // Default view is the 3D Floating-Island Vista at Overview preset
    const stage = page.getByTestId('floating-village-stage');
    await expect(stage).toBeVisible({ timeout: 15000 });
    await expect(stage).toHaveAttribute('data-camera-preset', 'overview');

    // Top Status Bar & Left Glass HUD display live Operations + Office Server metrics
    await expect(page.getByTestId('activity-top-bar')).toContainText('Konoha Village');
    await expect(page.getByTestId('activity-top-active-count')).toContainText('Active 2/9');
    await expect(page.getByTestId('hud-ops-working')).toHaveText('2');
    await expect(page.getByTestId('hud-ops-waiting')).toHaveText('1');
    await expect(page.getByTestId('hud-ops-needs-look')).toHaveText('1');
    await expect(page.getByTestId('hud-ops-standby')).toHaveText('5');
    await expect(page.getByTestId('hud-ops-team-load')).toHaveText('4/9');
    await expect(page.getByTestId('hud-server-cpu')).toHaveText('17.6%');
    await expect(page.getByTestId('hud-server-delay')).toHaveText('1.9 ms');
    await expect(page.getByTestId('hud-server-mem')).toHaveText('164 MB');

    // Radar Minimap island click flies camera to Engineering & opens detail card
    await expect(page.getByTestId('activity-radar-minimap')).toBeVisible();
    await page.getByTestId('radar-island-engineering').click();
    await expect(stage).toHaveAttribute('data-camera-preset', 'engineering');
    await expect(page.getByTestId('floating-detail-card')).toBeVisible();

    // Bottom Division Quick-Jump Bar switches islands & Overview zooms back out
    await page.getByTestId('team-jump-security').click();
    await expect(stage).toHaveAttribute('data-camera-preset', 'security');
    await page.getByTestId('team-jump-overview').click();
    await expect(stage).toHaveAttribute('data-camera-preset', 'overview');
    await expect(page.getByTestId('floating-detail-card')).toHaveCount(0);

    // Mount live 3D WebGL Threlte <Canvas> via iGPU profile (catches any Svelte 5 / Three.js runtime errors)
    await page.getByTestId('activity-3d-render-mode').selectOption('igpu');
    await expect(stage).toHaveAttribute('data-render-engine', 'threlte-igpu');
    await expect(stage.locator('canvas').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('hud-perf-fps')).toContainText('fps', { timeout: 10000 });
    await expect(page.getByTestId('hud-perf-3d-load')).toContainText('dc', { timeout: 10000 });

    // Explicit CPU fallback renders 2D Village cleanly without errors, and view switcher toggles 3D <-> 2D <-> Table
    await page.getByTestId('activity-3d-render-mode').selectOption('cpu');
    await expect(stage).toHaveAttribute('data-render-engine', 'canvas-2d-cpu');
    await expect(page.getByTestId('floating-village-2d-fallback')).toBeVisible();

    await page.getByTestId('view-mode-spider').click();
    await expect(page.getByTestId('agent-activity-spider-svg')).toBeVisible();
    await page.getByTestId('view-mode-table').click();
    await expect(page.getByTestId('activity-accessible-table')).toBeVisible();
    await page.getByTestId('view-mode-3d').click();
    await expect(stage).toBeVisible();

    expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Unexpected page errors: ${pageErrors.join('; ')}`).toEqual([]);
  });
});
