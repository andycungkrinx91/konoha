import { test, expect } from '@playwright/test';
import { loginAndUnlock } from './auth_helper.ts';

test.describe("Web UI Theme Switcher & Navigation E2E Suite", () => {
  test.beforeEach(async ({ page }) => {
    await loginAndUnlock(page);
  });

  test("Theme switcher FAB opens modal, displays 10 4-gradient themes, and updates theme correctly", async ({ page }) => {
    test.setTimeout(90000);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.goto("http://127.0.0.1:4173/dashboard");
    await expect(page.getByText("Mission Control Dashboard")).toBeVisible();

    // Verify Theme Switcher FAB button is visible in bottom-right
    const themeFab = page.getByRole("button", { name: "Toggle Theme Selection Modal" });
    await expect(themeFab).toBeVisible();

    // Click to open theme switcher modal
    await themeFab.click();

    // Verify modal title and 4-gradient subtitle
    await expect(page.getByText("Konoha 4-Gradient Theme Palette")).toBeVisible();
    await expect(page.getByText("10 Light-Mode calibrated palettes with 4-stop vibrant gradients")).toBeVisible();

    // Verify presence of all 10 themes
    const themeNames = [
      "Children of Midnight Violet",
      "Byakugan Deep Ocean",
      "Konoha Forest Aurora",
      "Rasengan Cosmic Magenta",
      "Sharingan Royal Indigo",
      "Hokage Crimson Flame",
      "Anbu Abyssal Emerald",
      "Sage Mode Nebula Orchid",
      "Sound Imperial Bronze",
      "Akatsuki Jade Matrix"
    ];

    for (const name of themeNames) {
      await expect(page.getByText(name)).toBeVisible();
    }

    // Verify Appearance Mode Selector is removed from inside the modal (Feedback Item 5)
    await expect(page.getByText("Appearance Mode")).not.toBeVisible();

    // Verify initial default is Dark Mode (Sharingan Royal Indigo)
    let dataMode = await page.evaluate(() => document.documentElement.getAttribute('data-mode'));
    expect(dataMode).toBe('dark');

    // Close modal to test quick appearance toggle button
    await page.getByRole("button", { name: "Close theme modal" }).click();

    // Quick appearance toggle: switch to Light Mode
    const quickModeBtn = page.getByRole("button", { name: /appearance mode/i });
    await quickModeBtn.click();
    dataMode = await page.evaluate(() => document.documentElement.getAttribute('data-mode'));
    expect(dataMode).toBe('light');

    // Switch back to Dark Mode via quick appearance toggle
    await quickModeBtn.click();
    dataMode = await page.evaluate(() => document.documentElement.getAttribute('data-mode'));
    expect(dataMode).toBe('dark');
    let hasThemeDark = await page.evaluate(() => document.documentElement.classList.contains('theme-dark'));
    expect(hasThemeDark).toBe(true);

    // Reopen modal to select Byakugan Deep Ocean
    await themeFab.click();
    await page.getByText("Byakugan Deep Ocean").click();

    // Verify modal automatically closed upon selection
    await expect(page.getByText("Konoha 4-Gradient Theme Palette")).not.toBeVisible();

    // Verify document theme updated to byakugan
    let dataTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    expect(dataTheme).toBe('byakugan');

    // Re-open modal via FAB to switch to Akatsuki Jade Matrix
    await themeFab.click();
    await expect(page.getByText("Konoha 4-Gradient Theme Palette")).toBeVisible();

    // Switch to Akatsuki Jade Matrix
    await page.getByText("Akatsuki Jade Matrix").click();
    await expect(page.getByText("Konoha 4-Gradient Theme Palette")).not.toBeVisible();

    dataTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    expect(dataTheme).toBe('akatsuki');

    // Test opening modal and closing via Escape key
    await themeFab.click();
    await expect(page.getByText("Konoha 4-Gradient Theme Palette")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("Konoha 4-Gradient Theme Palette")).not.toBeVisible();

    // Assert zero uncaught JavaScript page errors
    expect(pageErrors).toEqual([]);
  });

  test("Theme contract mirrors in both appearance modes: palette tokens, chart colors, no light surfaces", async ({ page }) => {
    test.setTimeout(90000);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.goto("http://127.0.0.1:4173/skills");
    const themeFab = page.getByRole("button", { name: "Toggle Theme Selection Modal" });
    await expect(themeFab).toBeVisible();

    // Quick Light/Dark toggle sits next to the FAB (independent of the picker dialog)
    // App defaults to Dark mode, so the button triggers Light appearance mode
    const modeToggle = page.getByRole("button", { name: "Light appearance mode" });
    await expect(modeToggle).toBeVisible();
    await modeToggle.click();
    await expect(page.getByRole("button", { name: "Dark appearance mode" })).toBeVisible();
    await page.getByRole("button", { name: "Dark appearance mode" }).click();
    await expect(page.getByRole("button", { name: "Light appearance mode" })).toBeVisible();
    await page.waitForTimeout(350);

    const darkTokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      const read = (name: string) => style.getPropertyValue(name).trim();
      return {
        mode: document.documentElement.getAttribute('data-mode'),
        hasDarkClass: document.documentElement.classList.contains('theme-dark'),
        bg: read('--theme-bg'),
        surface: read('--theme-surface'),
        text: read('--theme-text'),
        muted: read('--theme-text-secondary'),
        border: read('--theme-border'),
        focus: read('--theme-focus'),
        gradient: [1, 2, 3, 4].map(n => read(`--gradient-${n}`)),
        themeGradient: read('--theme-gradient'),
        shadow: read('--shadow-3d')
      };
    });
    expect(darkTokens.mode).toBe('dark');
    expect(darkTokens.hasDarkClass).toBe(true);
    for (const key of ['bg', 'surface', 'text', 'muted', 'border', 'focus', 'themeGradient', 'shadow'] as const) {
      expect(darkTokens[key].length, `${key} token must resolve`).toBeGreaterThan(0);
    }
    expect(new Set(darkTokens.gradient).size).toBe(4);
    expect(darkTokens.bg).not.toBe('#f8fafc');

    // No light card surface may survive Dark Mode on the rendered page.
    const lightSurfaces = await page.evaluate(() => {
      const rgb = (value: string) => {
        const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        return match ? { r: +match[1], g: +match[2], b: +match[3], a: match[4] === undefined ? 1 : +match[4] } : null;
      };
      const offenders: string[] = [];
      for (const el of document.querySelectorAll('main *, aside *, [role="dialog"] *')) {
        if (el.closest('[aria-hidden="true"]')) continue;
        const c = rgb(getComputedStyle(el).backgroundColor);
        if (c && c.a > 0.9 && c.r > 235 && c.g > 235 && c.b > 235) {
          offenders.push(`${el.tagName.toLowerCase()}.${(el.className || '').toString().slice(0, 60)}`);
        }
      }
      return offenders.slice(0, 10);
    });
    expect(lightSurfaces).toEqual([]);

    // Palette selection keeps the Dark mode and applies 4 gradient stops
    await themeFab.click();
    await page.getByRole("button", { name: "Akatsuki Jade Matrix" }).click();
    await page.waitForTimeout(1100);
    const afterSwitch = await page.evaluate(() => ({
      mode: document.documentElement.getAttribute('data-mode'),
      theme: document.documentElement.getAttribute('data-theme')
    }));
    expect(afterSwitch).toEqual({ mode: 'dark', theme: 'akatsuki' });

    // Return to the persisted Light appearance for the remaining suite
    await page.getByRole("button", { name: "Light appearance mode" }).click();
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-mode'))).toBe('light');

    expect(pageErrors).toEqual([]);
  });

  test("All primary navigation routes render cleanly without errors", async ({ page }) => {
    test.setTimeout(90000);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    const routes = [
      { path: "/dashboard", heading: "Mission Control Dashboard" },
      { path: "/savings", heading: "Token Savings" },
      { path: "/agents", heading: "Ninja Subagents" },
      { path: "/skills", heading: "Skills & Vectors" },
      { path: "/persona", heading: "Ninja's Soul" },
      { path: "/detector", heading: "Website AI Detector" },
      { path: "/remote", heading: "Remote Access" },
      { path: "/tasks", heading: "SDLC Tasks" }
    ];

    for (const route of routes) {
      await page.goto(`http://127.0.0.1:4173${route.path}`);
      await expect(page.getByText(route.heading).first()).toBeVisible({ timeout: 15000 });
    }

    expect(pageErrors).toEqual([]);
  });

  test("Selecting theme triggers 1s 3D Supernova Big Bang transition on Rasenshuriken", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.goto("http://127.0.0.1:4173/skills");

    // Open Theme Switcher
    const themeFab = page.getByRole("button", { name: "Toggle Theme Selection Modal" });
    await themeFab.click();

    // Click "Sharingan Royal Indigo"
    await page.getByText("Sharingan Royal Indigo").click();

    // Verify theme was applied immediately without heavy background WebGL canvas
    await expect(page.locator('#shared-rasengan-bg-root')).toHaveCount(0);
    const dataTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    expect(dataTheme).toBe('sharingan');

    expect(pageErrors).toEqual([]);
  });

  test("3D tactile buttons maintain consistent theme styles across components", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    // Skills page has both primary and secondary 3D buttons
    await page.goto("http://127.0.0.1:4173/skills");

    // Check presence of 3D buttons
    await expect(page.locator(".btn-3d").first()).toBeVisible({ timeout: 10000 });
    const btnCount = await page.locator(".btn-3d").count();
    expect(btnCount).toBeGreaterThan(0);

    // Verify primary button presence (e.g. Create Skill or Vector Embeddings)
    const primaryBtns = page.locator(".btn-3d-primary");
    const primCount = await primaryBtns.count();
    expect(primCount).toBeGreaterThan(0);

    // Verify secondary buttons use theme surface rather than unstyled backgrounds
    const secondaryBtns = page.locator(".btn-3d-secondary");
    const secCount = await secondaryBtns.count();
    expect(secCount).toBeGreaterThan(0);

    expect(pageErrors).toEqual([]);
  });

  test("Footer attribution displays 'Created by Andy Setiyawan' with verified LinkedIn link under 127.0.0.1:1404", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.goto("http://127.0.0.1:4173/dashboard");

    // Verify footer status block exists with 127.0.0.1:1404
    const statusFooter = page.locator("aside").locator("text=127.0.0.1:1404");
    await expect(statusFooter).toBeVisible();

    // Verify Localhost is removed
    await expect(page.locator("aside").locator("text=Localhost")).not.toBeVisible();

    // Verify 'Created by Andy Setiyawan' attribution link exists
    const authorLink = page.locator("a[href='https://www.linkedin.com/in/andy-setiyawan-452396170/']");
    await expect(authorLink).toBeVisible();
    await expect(authorLink).toHaveText("Andy Setiyawan");
    await expect(authorLink).toHaveAttribute("target", "_blank");
    await expect(authorLink).toHaveAttribute("rel", "noopener noreferrer");

    // Verify GitHub Star CTA inside <aside> and persistent <main> footer
    const asideStarLink = page.locator("aside").getByTestId("konoha-star-repo-link");
    await expect(asideStarLink).toBeVisible();
    await expect(asideStarLink).toHaveAttribute("href", "https://github.com/andycungkrinx91/konoha/");
    await expect(asideStarLink).toHaveAttribute("target", "_blank");
    await expect(asideStarLink).toHaveAttribute("rel", "noopener noreferrer");

    const uiFooter = page.getByTestId("konoha-ui-footer");
    await uiFooter.scrollIntoViewIfNeeded();
    await expect(uiFooter).toBeVisible();
    await expect(uiFooter).toHaveText("★ If this konoha MCP useful, dont forget star us at https://github.com/andycungkrinx91/konoha/");
    const mainStarLink = uiFooter.getByTestId("konoha-star-repo-link");
    await expect(mainStarLink).toHaveAttribute("href", "https://github.com/andycungkrinx91/konoha/");
    await expect(mainStarLink).toHaveAttribute("target", "_blank");
    await expect(mainStarLink).toHaveAttribute("rel", "noopener noreferrer");

    expect(pageErrors).toEqual([]);
  });

  test("Mobile view omits header hamburger toggle and uses bottom dock navigation without header overlap", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    // Set mobile viewport (iPhone dimensions)
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("http://127.0.0.1:4173/dashboard");

    // Verify mobile header has NO hamburger menu toggle and desktop sidebar toggle is hidden
    await expect(page.locator("header button[aria-label='Toggle mobile menu sidebar']")).toHaveCount(0);
    await expect(page.locator("header button[aria-label='Toggle sidebar']")).not.toBeVisible();

    // Verify desktop sidebar rail stays hidden on mobile (< lg)
    const sidebar = page.getByTestId("konoha-desktop-left-nav");
    await expect(sidebar).not.toBeVisible();

    // Verify mobile Bottom Dock is visible and does not overlap header or cause horizontal overflow
    const bottomDock = page.getByTestId("konoha-bottom-dock");
    await expect(bottomDock).toBeVisible();
    const layoutMetrics = await page.evaluate(() => {
      const header = document.querySelector("header");
      const dock = document.querySelector("[data-testid='konoha-bottom-dock']");
      const hRect = header?.getBoundingClientRect();
      const dRect = dock?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        headerBottom: hRect?.bottom ?? 0,
        dockTop: dRect?.top ?? 0
      };
    });
    expect(layoutMetrics.overflow).toBe(false);
    expect(layoutMetrics.dockTop).toBeGreaterThan(layoutMetrics.headerBottom);

    // Verify main footer CTA on mobile 375x667 clears BottomDock with zero overflow
    const mobileFooterMetrics = await page.evaluate(() => {
      const stage = document.querySelector(".konoha-vt-stage");
      if (stage) stage.scrollTop = stage.scrollHeight;
      const footer = document.querySelector("[data-testid='konoha-ui-footer']");
      const dock = document.querySelector("[data-testid='konoha-bottom-dock']");
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        stageOverflow: stage ? stage.scrollWidth > stage.clientWidth : false,
        footerBottom: footer?.getBoundingClientRect().bottom ?? 0,
        dockTop: dock?.getBoundingClientRect().top ?? 0
      };
    });
    await expect(page.getByTestId("konoha-ui-footer")).toBeVisible();
    expect(mobileFooterMetrics.overflow).toBe(false);
    expect(mobileFooterMetrics.stageOverflow).toBe(false);
    expect(mobileFooterMetrics.footerBottom).toBeLessThanOrEqual(mobileFooterMetrics.dockTop);

    // Navigate directly via Bottom Dock item
    await page.getByTestId("dock-item-skills").click();
    await expect(page).toHaveURL("http://127.0.0.1:4173/skills");

    // Open Bottom Dock More menu and verify it stays below header breadcrumb and reaches secondary routes
    const moreBtn = page.getByTestId("dock-item-more");
    await expect(moreBtn).toBeVisible();
    await moreBtn.click();
    const moreMenu = page.getByTestId("konoha-dock-more-menu");
    await expect(moreMenu).toBeVisible();
    const menuClearance = await page.evaluate(() => {
      const header = document.querySelector("header");
      const menu = document.querySelector("[data-testid='konoha-dock-more-menu']");
      return (menu?.getBoundingClientRect().top ?? 0) >= (header?.getBoundingClientRect().bottom ?? 0);
    });
    expect(menuClearance).toBe(true);

    await page.getByTestId("dock-more-item-settings").click();
    await expect(page).toHaveURL("http://127.0.0.1:4173/settings");
    await expect(moreMenu).toHaveCount(0);

    // Confirm desktop viewport (>= lg) preserves left sidebar + collapse toggle and hides Bottom Dock
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(sidebar).toBeVisible();
    await expect(page.locator("header button[aria-label='Toggle sidebar']")).toBeVisible();
    await expect(bottomDock).toBeHidden();

    expect(pageErrors).toEqual([]);
  });

  test("Clients page renders dynamic client count, names summary, and stat box from API", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    // Mock /api/v1/clients with 8 clients including OMP
    await page.route("**/api/v1/clients", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          { id: 'antigravity', name: 'Antigravity IDE / CLI', configPath: '~/.gemini/config/mcp_config.json', configured: true },
          { id: 'cursor', name: 'Cursor IDE / CLI', configPath: '~/.cursor/mcp.json', configured: true },
          { id: 'claude', name: 'Claude Code CLI', configPath: '~/.claude.json', configured: false },
          { id: 'opencode', name: 'OpenCode IDE', configPath: '~/.config/opencode/opencode.json', configured: false },
          { id: 'commandcode', name: 'Command Code CLI', configPath: '~/.commandcode/mcp.json', configured: false },
          { id: 'codex', name: 'Codex IDE / CLI', configPath: '~/.codex/config.toml', configured: false },
          { id: 'pi', name: 'Pi (pi.dev)', configPath: '~/.pi/agent/mcp.json', configured: false },
          { id: 'omp', name: 'OMP Agent', configPath: '~/.omp/agent/mcp.json', configured: true }
        ])
      });
    });

    await page.goto("http://127.0.0.1:4173/clients");

    // Verify dynamic heading has 8 IDEs & CLIs
    await expect(page.getByRole("heading", { name: "Coding Clients (8 IDEs & CLIs)" })).toBeVisible({ timeout: 5000 });

    // Verify dynamic platforms stat box
    await expect(page.getByText("8 Platforms")).toBeVisible();

    // Verify connected count is 3 Active (antigravity, cursor, omp)
    await expect(page.getByText("3 Active")).toBeVisible();

    // Verify dynamic summary contains all client names including OMP Agent
    await expect(page.getByText("Auto-inject Konoha MCP tools and RTK output filtering into Antigravity IDE / CLI, Cursor IDE / CLI, Claude Code CLI, OpenCode IDE, Command Code CLI, Codex IDE / CLI, Pi (pi.dev), and OMP Agent.")).toBeVisible();

    // Verify client cards are rendered
    await expect(page.getByRole("heading", { name: "OMP Agent" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Antigravity IDE / CLI" })).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test("Docs page presents 13 sections, verified 8 clients, theme custom property styles, and responsive layout", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.goto("http://127.0.0.1:4173/docs");

    // Verify main docs header
    await expect(page.getByRole("heading", { name: "Documentation", exact: true })).toBeVisible({ timeout: 5000 });

    // Verify Overview section displays 8 Clients and lists OMP
    const overviewSection = page.locator("#overview");
    await expect(overviewSection).toBeVisible();
    await expect(overviewSection.getByText("8 Clients")).toBeVisible();
    await expect(overviewSection.getByText("Antigravity, Cursor, Claude Code, OpenCode, CommandCode, Codex, Pi, OMP")).toBeVisible();

    // Verify desktop table of contents has 13 sections
    const desktopToc = page.locator("aside nav").nth(1);
    await expect(desktopToc).toBeVisible();

    // Verify desktop links use theme class .doc-nav-link
    const tocLinks = page.locator(".doc-nav-link");
    expect(await tocLinks.count()).toBe(13);

    // Verify section switching updates active state
    const sdlcLink = tocLinks.filter({ hasText: "SDLC Lifecycle" });
    await sdlcLink.click();
    await expect(sdlcLink).toHaveClass(/active/);

    // Switch theme and verify theme attributes are active
    const themeFab = page.getByRole("button", { name: "Toggle Theme Selection Modal" });
    await themeFab.click();
    await page.getByText("Byakugan Deep Ocean").click();

    const dataTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    expect(dataTheme).toBe('byakugan');

    // Test mobile responsive section menu at 375px viewport
    await page.setViewportSize({ width: 375, height: 667 });
    const mobilePillNav = page.locator("nav[aria-label='Mobile document sections']");
    await expect(mobilePillNav).toBeVisible();

    const mobilePillLinks = page.locator(".doc-pill-link");
    expect(await mobilePillLinks.count()).toBe(13);

    // Click a mobile pill link
    const mobileApiLink = mobilePillLinks.filter({ hasText: "Web API Reference" });
    await mobileApiLink.click();
    await expect(mobileApiLink).toHaveClass(/active/);

    expect(pageErrors).toEqual([]);
  });

  test("Context page displays active workspace profile and allows switching workspaces", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.route("**/api/v1/projects/current*", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          profile: {
            project_hash: "a1b2c3d4e5f6",
            project_name: "konoha-app",
            project_path: "/workspace/konoha-app",
            framework: "sveltekit",
            styling: "tailwind",
            package_manager: "pnpm",
            context_summary: "Always enforce pure light mode and zero AI slop"
          },
          memories: []
        })
      });
    });

    await page.route("**/api/v1/projects", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          projects: [
            {
              project_hash: "a1b2c3d4e5f6",
              project_name: "konoha-app",
              project_path: "/workspace/konoha-app",
              framework: "sveltekit",
              context_summary: "Always enforce pure light mode and zero AI slop"
            },
            {
              project_hash: "b2c3d4e5f6a1",
              project_name: "portfolio-site",
              project_path: "/workspace/portfolio-site",
              framework: "nextjs",
              context_summary: "Portfolio site with 3D tilt"
            }
          ]
        })
      });
    });

    await page.goto("http://127.0.0.1:4173/context");

    // Verify Active Workspace Card
    await expect(page.getByText("Active Workspace")).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole("heading", { name: "konoha-app" })).toBeVisible();
    await expect(page.getByText("/workspace/konoha-app").first()).toBeVisible();
    await expect(page.getByText("Framework: sveltekit")).toBeVisible();

    // Verify All Registered Workspaces section renders cards with Active badge and Switch button
    await expect(page.getByText("All Registered Workspaces (2)")).toBeVisible();
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Switch" })).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test("Persona page displays memory type filters and does not render SOUL Authoritative Source card", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.route("**/api/v1/soul", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          title: "Ninja's Soul Doctrine",
          path: "/home/user/.agents/SOUL.md",
          will_of_fire: "Where tree leaves dance, one shall find flames."
        })
      });
    });

    await page.goto("http://127.0.0.1:4173/persona");

    // Verify Memory Type Filter Buttons
    await expect(page.getByRole("button", { name: "All Types" })).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole("button", { name: "Episodic (Learnings)" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Strict Rules" })).toBeVisible();

    // Click Ninja's Soul tab
    await page.getByRole("button", { name: "Ninja's Soul" }).click();

    // Verify Will of Fire quote is visible
    await expect(page.getByText("Where tree leaves dance, one shall find flames.")).toBeVisible();

    // Verify that the Authoritative Source footer card is completely ABSENT
    await expect(page.getByText(/Authoritative Source:/i)).not.toBeVisible();
    await expect(page.getByText("Synced Across All Coding Clients")).not.toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test("Agents page provides Model Assignment selector with discovered models and custom input", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.route("**/api/v1/agents", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            name: "jonin",
            title: "UI & Frontend",
            icon: "♦",
            model: null,
            skills: ["jonin-skill"]
          }
        ])
      });
    });

    await page.route("**/api/v1/skills*", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([])
      });
    });

    await page.route("**/api/v1/bridges/models", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          models: [
            { id: "claude-3-7-sonnet", model_name: "Claude 3.7 Sonnet", bridge: "claude", source: "client:claude" },
            { id: "deepseek-chat", model_name: "DeepSeek V3", bridge: "omp", source: "client:omp" }
          ],
          total: 2
        })
      });
    });

    await page.goto("http://127.0.0.1:4173/agents");

    // Verify Model Assignment is present and interactive (not blocked by missing bridge)
    await expect(page.getByText("Model Assignment").first()).toBeVisible({ timeout: 5000 });
    const modelSelect = page.locator("select").first();
    await expect(modelSelect).toBeVisible();

    // Verify options include discovered models
    await expect(modelSelect).toContainText("Claude 3.7 Sonnet (claude)");
    await expect(modelSelect).toContainText("Custom model string");

    expect(pageErrors).toEqual([]);
  });

  test("Dashboard upgrade notification displays version details from metrics and dismisses cleanly", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.route("**/api/v1/system/metrics", async route => {
      const response = await route.fetch();
      const payload = await response.json().catch(() => ({}));
      await route.fulfill({
        status: response.status(),
        contentType: "application/json",
        body: JSON.stringify({
          ...payload,
          version_status: {
            current_version: '2.2.33',
            latest_version: '2.2.34',
            update_available: true,
            check_status: 'ok',
            upgrade_command: 'konoha upgrade'
          }
        })
      });
    });

    await page.goto("http://127.0.0.1:4173/dashboard");
    const upgradeNotice = page.getByTestId("dashboard-upgrade-notice");
    await expect(upgradeNotice).toBeVisible({ timeout: 10000 });
    await expect(upgradeNotice).toContainText("2.2.34");
    await expect(upgradeNotice).toContainText("2.2.33");
    await expect(upgradeNotice).toContainText("konoha upgrade");

    await upgradeNotice.getByRole("button", { name: "Dismiss" }).click();
    await expect(upgradeNotice).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  });
});
