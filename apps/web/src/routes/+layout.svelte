<script>
  import '../app.css';
  import { page, navigating } from '$app/state';
  import { onNavigate } from '$app/navigation';
  import { onMount } from 'svelte';
  import { fade, slide } from 'svelte/transition';
  import { initToken, konohaApi } from '#lib/shared/api/index.js';
  import { registerViewTransitions, motionDuration, magneticHover } from '#lib/shared/motion/index.js';
  import { uiState } from '#lib/state/uiState.svelte.js';
  import { themeState } from '#lib/state/themeState.svelte.js';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { confirm, formDialog } from '#lib/state/dialog.svelte.ts';
  import { authState } from '#lib/state/authState.svelte.js';
  import {
    ThemeSwitcher,
    BottomDock,
    ToastHost,
    ConfirmModal,
    FormDialogModal,
    PasswordChangeModal,
    SharedRasenganBackground,
    NinjaLoader,
    NinjaCompanionStage,
    NAV_SECTIONS,
    getNinjasForRoute
  } from '#lib/shared/ui/index.js';
  import { Login } from '#lib/features/auth/index.js';

  let { children } = $props();

  registerViewTransitions(onNavigate);

  let health = $state({ status: 'checking', port: 1404, version: '2.2.26' });
  let yoloMode = $state(false);
  let yoloLoading = $state(false);

  async function toggleYoloMode() {
    if (yoloLoading) return;
    yoloLoading = true;
    try {
      const next = yoloMode ? 'enabled' : 'disabled';
      await konohaApi.sdlc.updateConfig({ hitl_mode: next });
      yoloMode = next === 'disabled';
      toast.success(
        yoloMode
          ? 'YOLO mode ON: intent recorded, Gate 1/2 still pause authoritatively'
          : 'HITL mode ON: Gate 1/2 authoritative'
      );
    } catch (err) {
      toast.error('Failed to switch mode: ' + (err.message || err));
    } finally {
      yoloLoading = false;
    }
  }

  const navSections = NAV_SECTIONS;
  const allNavItems = navSections.flatMap((s) => s.items);
  const activeNavItem = $derived(
    allNavItems.find((it) => it.path === page.url.pathname || (it.path === '/dashboard' && page.url.pathname === '/'))
  );
  const breadcrumbLabel = $derived.by(() => {
    if (page.status === 404) return 'Not Found';
    if (page.status === 401) return 'Unauthorized';
    if (page.status === 403) return 'Forbidden';
    if (page.status === 429) return 'Too Many Requests';
    if (page.status >= 500) return 'System Error';
    if (page.status >= 400) return 'Error';
    return activeNavItem?.label || (page.url.pathname.replace('/', '') ? page.url.pathname.replace('/', '') : 'Overview');
  });

  const currentSection = $derived.by(() => {
    if (page.status >= 400) return { title: 'System' };
    return navSections.find((s) =>
      s.items.some((it) => it.path === page.url.pathname || (it.path === '/dashboard' && page.url.pathname === '/'))
    );
  });

  const isDashboardRoute = $derived(page.url.pathname === '/dashboard' || page.url.pathname === '/');
  const isDocsRoute = $derived(page.url.pathname === '/docs' || page.url.pathname.startsWith('/docs/'));
  const isCustomLayoutRoute = $derived(isDashboardRoute || isDocsRoute);
  const railNinja = $derived(getNinjasForRoute(page.url.pathname)[0]);
  const isNavigating = $derived(Boolean(navigating?.to));

  let isSidebarOpen = $state(true);
  let isMobileSidebarOpen = $state(false);
  let openSections = $state(new Set(navSections.map((s) => s.title)));

  function toggleSection(title) {
    if (openSections.has(title)) {
      openSections.delete(title);
    } else {
      openSections.add(title);
    }
    openSections = new Set(openSections);
  }

  function toggleSidebar() { isSidebarOpen = !isSidebarOpen; }
  function toggleMobileSidebar() { isMobileSidebarOpen = !isMobileSidebarOpen; }
  function closeMobileSidebar() { isMobileSidebarOpen = false; }

  $effect(() => {
    if (page.url.pathname) isMobileSidebarOpen = false;
  });

  $effect(() => {
    const activeSection = navSections.find((s) =>
      s.items.some((it) => page.url.pathname === it.path || (it.path === '/dashboard' && page.url.pathname === '/'))
    );
    if (activeSection && !openSections.has(activeSection.title)) {
      openSections.add(activeSection.title);
      openSections = new Set(openSections);
    }
  });

  async function checkHealth() {
    try {
      const data = await konohaApi.health();
      health = data;
      uiState.isConnected = true;
    } catch (_) {
      uiState.isConnected = false;
    }
  }

  onMount(() => {
    if (typeof window !== 'undefined') {
      window.toast = toast;
      window.confirmModal = confirm;
      window.formDialogModal = formDialog;
    }
    themeState.init();
    initToken();
    authState.checkAuth();
    checkHealth();
    const interval = setInterval(checkHealth, 10000);

    let eventSource;
    try {
      eventSource = new EventSource(konohaApi.eventsUrl());
      eventSource.onopen = () => { uiState.isConnected = true; };
      eventSource.onerror = () => { uiState.isConnected = false; };
      eventSource.addEventListener('bridge_status', (e) => {
        try {
          const payload = JSON.parse(e.data);
          uiState.addNotification(`Bridge ${payload.name || ''} updated`, 'info');
        } catch (_) {}
      });
      eventSource.addEventListener('skills_updated', (e) => {
        try {
          const payload = JSON.parse(e.data);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('konoha:skills-updated', { detail: payload }));
          }
        } catch (_) {}
      });
      eventSource.addEventListener('auth_state_changed', async () => {
        try {
          await authState.checkAuth();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('konoha:auth-refreshed'));
          }
        } catch (_) {}
      });
    } catch (_) {}

    return () => {
      clearInterval(interval);
      if (eventSource) eventSource.close();
    };
  });
</script>

<SharedRasenganBackground />
<ToastHost />
<ConfirmModal />
<FormDialogModal />

{#if authState.isChecking}
  <NinjaLoader fullscreen={true} message="SYNCHRONIZING WITH KONOHA GATEWAY…" />
{:else if !authState.isAuthenticated}
  <Login />
  <ThemeSwitcher />
{:else}
<div id="konoha-app-root" class="relative z-10 flex h-screen overflow-hidden font-sans transition-colors duration-200" style="background-color: transparent; color: var(--color-text);">
  {#if isMobileSidebarOpen}
    <div
      transition:fade={{ duration: motionDuration(180) }}
      class="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs lg:hidden"
      onclick={closeMobileSidebar}
      role="button"
      tabindex="-1"
      aria-label="Close mobile navigation sidebar"
      onkeydown={(e) => { if (e.key === 'Escape') closeMobileSidebar(); }}
    ></div>
  {/if}

  <!-- Desktop RIGHT-SIDE navigation rail (lg:order-2); mobile slide drawer preserves accessible toggle -->
  <aside
    data-testid="konoha-desktop-right-nav"
    class="glass-frost flex-col shrink-0 transition-all duration-300 ease-in-out overflow-hidden lg:order-2 lg:border-l lg:border-r-0 border-r {isMobileSidebarOpen ? 'fixed inset-y-0 left-0 z-50 w-64 flex shadow-2xl konoha-drawer-enter lg:static lg:z-auto lg:shadow-none' : 'hidden lg:flex'} {isSidebarOpen ? 'lg:w-64 lg:opacity-100' : 'lg:w-0 lg:border-l-0 lg:opacity-0 lg:pointer-events-none'}"
    style="background: var(--theme-sidebar-bg); border-color: color-mix(in srgb, var(--theme-grad-2) 32%, var(--color-border)); color: var(--color-text);"
  >
    <div class="h-1 w-full shrink-0 animate-gradient-flow" style="background: var(--theme-4gradient-bar);" aria-hidden="true"></div>

    <div class="flex-1 overflow-y-auto scrollbar-thin w-64">
      <div class="p-4 border-b flex items-center justify-between sticky top-0 z-10 glass-frost" style="border-color: color-mix(in srgb, var(--theme-grad-2) 25%, var(--color-border)); background: var(--theme-sidebar-header-bg);">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-9 h-9 rounded-[5px] overflow-hidden flex items-center justify-center shadow-md border theme-bg-surface shrink-0 p-[1px]" style="background: var(--theme-4gradient); border-color: transparent;">
            <img src="/fox_kyubi_192.png" alt="Konoha Kyubi logo" class="w-full h-full object-cover rounded-[4px]" width="36" height="36" loading="eager" />
          </div>
          <div class="min-w-0">
            <h1 class="text-sm font-extrabold tracking-tight flex items-center gap-1.5" style="color: var(--color-text);">
              Konoha <span class="text-[9px] px-1.5 py-0.5 rounded-[5px] font-mono border font-bold gradient-badge">v{health.version ? String(health.version).replace(/^v+/, '') : '—'}</span>
            </h1>
            <p class="text-[10px] font-medium truncate" style="color: var(--color-text-muted);">Konoha MCP Orchestrator</p>
          </div>
        </div>
        <button
          type="button"
          onclick={() => { if (isMobileSidebarOpen) closeMobileSidebar(); else toggleSidebar(); }}
          class="w-7 h-7 rounded-[5px] border flex items-center justify-center text-xs transition-colors hover-bg-subtle cursor-pointer shrink-0 theme-bg-surface"
          style="border-color: color-mix(in srgb, var(--theme-grad-2) 34%, var(--color-border)); color: var(--color-text-muted);"
          title={isMobileSidebarOpen ? 'Close mobile menu' : 'Collapse sidebar'}
          aria-label={isMobileSidebarOpen ? 'Close mobile menu' : 'Collapse sidebar'}
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            {#if isMobileSidebarOpen}
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
            {:else}
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 5l7 7-7 7M5 5l7 7-7 7" />
            {/if}
          </svg>
        </button>
      </div>

      <nav class="p-2.5 space-y-1.5" aria-label="Primary Console Navigation">
        {#each navSections as section}
          {@const isExpanded = openSections.has(section.title)}
          {@const hasActiveChild = section.items.some((it) => page.url.pathname === it.path || (it.path === '/dashboard' && page.url.pathname === '/'))}
          <div
            class="rounded-[5px] overflow-hidden border transition-all duration-200 {hasActiveChild ? 'shadow-xs' : 'border-transparent'}"
            style="{hasActiveChild ? 'border-color: color-mix(in srgb, var(--theme-grad-2) 55%, var(--color-border)); background: linear-gradient(135deg, color-mix(in srgb, var(--theme-grad-1) 14%, transparent) 0%, color-mix(in srgb, var(--theme-grad-3) 8%, transparent) 60%, color-mix(in srgb, var(--theme-grad-4) 12%, transparent) 100%);' : ''}"
          >
            <button
              type="button"
              onclick={() => toggleSection(section.title)}
              class="w-full flex items-center justify-between px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider select-none hover-bg-muted rounded-[5px] transition-colors cursor-pointer text-left"
              style="color: {hasActiveChild ? 'var(--theme-focus)' : 'var(--color-text-muted)'};"
              aria-expanded={isExpanded}
            >
              <div class="flex items-center gap-1.5 ml-1 text-left justify-start">
                <span class="w-1.5 h-1.5 rounded-full shrink-0 {hasActiveChild ? 'shadow-xs' : 'bg-current opacity-40'}" style="{hasActiveChild ? 'background: var(--theme-4gradient);' : ''}"></span>
                <span class="text-left">{section.title}</span>
              </div>
              <svg class="w-3.5 h-3.5 transition-transform duration-200 {isExpanded ? 'rotate-90' : 'rotate-0'}" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
              </svg>
            </button>

            {#if isExpanded}
              <div transition:slide={{ duration: motionDuration(180) }} class="space-y-0.5 pt-0.5 pb-1 pl-1">
                {#each section.items as item}
                  {#if item.action === 'logout'}
                    <button
                      type="button"
                      onclick={() => { closeMobileSidebar(); authState.logout(); }}
                      class="nav-depth gradient-sidemenu-item w-full flex items-center justify-between px-2.5 py-1.5 rounded-[5px] text-xs font-semibold transition-all duration-150 cursor-pointer text-status-danger hover:text-status-danger hover:bg-status-danger-soft"
                    >
                      <div class="flex items-center gap-2 min-w-0">
                        <svg class="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d={item.iconSvg} />
                        </svg>
                        <span class="truncate">{item.label}</span>
                      </div>
                      {#if item.badge}
                        <span class="px-1.5 py-0.5 rounded-[5px] text-[9px] font-mono shrink-0 bg-status-danger-soft text-status-danger border-status-danger-soft">{item.badge}</span>
                      {/if}
                    </button>
                  {:else}
                    {@const isActive = page.url.pathname === item.path || (item.path === '/dashboard' && page.url.pathname === '/')}
                    <a
                      href={item.path}
                      onclick={closeMobileSidebar}
                      class="nav-depth gradient-sidemenu-item flex items-center justify-between px-2.5 py-1.5 rounded-[5px] text-xs font-semibold transition-all duration-150 {isActive ? 'gradient-sidemenu-active' : ''}"
                      style="{isActive ? '' : 'color: var(--color-text-muted);'}"
                    >
                      <div class="flex items-center gap-2 min-w-0">
                        <svg class="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d={item.iconSvg} />
                        </svg>
                        <span class="truncate">{item.label}</span>
                      </div>
                      {#if item.badge}
                        <span class="px-1.5 py-0.5 rounded-[5px] text-[9px] font-mono shrink-0 {isActive ? 'active-sidemenu-neon-badge' : 'bg-status-success-soft text-status-success border-status-success-soft'}">{item.badge}</span>
                      {/if}
                    </a>
                  {/if}
                {/each}
              </div>
            {/if}
          </div>
        {/each}
      </nav>
    </div>

    <!-- Active route ninja sentry + gateway footer -->
    <div class="p-3.5 border-t shrink-0 transition-colors duration-200 w-64" style="border-color: color-mix(in srgb, var(--theme-grad-2) 25%, var(--color-border)); background: var(--theme-sidebar-footer-bg);">
      <div class="flex items-center gap-2.5 mb-2.5 p-2 rounded-[5px] border" style="background: var(--theme-4gradient-subtle); border-color: color-mix(in srgb, var(--theme-grad-2) 35%, var(--color-border));">
        <img
          src={railNinja.frontSrc}
          alt="{railNinja.name} sentry"
          class="h-11 w-auto object-contain ninja-float-kinetic shrink-0 drop-shadow-[0_4px_8px_rgba(0,0,0,0.4)]"
          loading="lazy"
        />
        <div class="min-w-0">
          <div class="text-[10px] font-mono font-bold uppercase tracking-wider truncate" style="color: var(--theme-focus);">{railNinja.name}</div>
          <div class="text-[10px] font-medium truncate" style="color: var(--color-text-muted);">{railNinja.role}</div>
        </div>
      </div>

      <div class="flex items-center gap-2 text-xs mb-2" style="color: var(--color-text-muted);">
        <span class="w-2 h-2 rounded-full {uiState.isConnected ? 'bg-status-success shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-status-danger-soft'}"></span>
        <span class="text-xs font-medium">Listen on 127.0.0.1:1404</span>
      </div>
      <div class="text-[10px] flex items-center justify-between pt-1.5 border-t mt-1.5" style="border-color: color-mix(in srgb, var(--theme-grad-2) 15%, var(--color-border)); color: var(--color-text-muted);">
        <span>Created by</span>
        <a
          href="https://www.linkedin.com/in/andy-setiyawan-452396170/"
          target="_blank"
          rel="noopener noreferrer"
          class="font-semibold transition-colors hover:underline"
          style="color: var(--color-primary);"
        >
          Andy Setiyawan
        </a>
      </div>
    </div>
  </aside>

  <main class="flex-1 flex flex-col overflow-hidden transition-all duration-300 ease-in-out lg:order-1" style="background-color: transparent; color: var(--color-text);">
    <div class="h-1 w-full shrink-0 animate-gradient-flow" style="background: var(--theme-4gradient-bar);"></div>

    <header class="glass-frost konoha-vt-header h-14 border-b px-4 lg:px-6 flex items-center justify-between shrink-0 transition-all duration-200" style="background: var(--theme-header-bg); border-color: color-mix(in srgb, var(--theme-grad-3) 28%, var(--color-border)); box-shadow: 0 4px 20px -6px color-mix(in srgb, var(--theme-grad-1) 16%, transparent);">
      <div class="flex items-center gap-2.5">
        <button
          type="button"
          onclick={toggleMobileSidebar}
          class="lg:hidden flex w-8 h-8 rounded-[5px] border items-center justify-center text-xs transition-all hover:scale-105 cursor-pointer shrink-0"
          style="border-color: color-mix(in srgb, var(--theme-grad-2) 35%, var(--color-border)); background-color: var(--color-surface); color: var(--color-text);"
          title={isMobileSidebarOpen ? 'Close mobile menu' : 'Open mobile menu'}
          aria-label="Toggle mobile menu sidebar"
        >
          <svg class="w-4 h-4 transition-transform duration-200 {isMobileSidebarOpen ? 'rotate-90' : ''}" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            {#if isMobileSidebarOpen}
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
            {:else}
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16" />
            {/if}
          </svg>
        </button>

        <div class="flex items-center gap-2 text-xs">
          {#if currentSection}
            <span class="uppercase tracking-widest text-[10px] font-bold" style="color: var(--theme-crumb-parent, var(--color-text-muted));">{currentSection.title}</span>
            <span class="font-bold text-[11px]" style="color: var(--theme-crumb-separator, var(--color-border));">/</span>
          {/if}
          <span class="font-extrabold capitalize text-xs" style="color: var(--theme-crumb-active, var(--color-text));">{breadcrumbLabel}</span>
        </div>
      </div>

      <div class="flex items-center gap-2.5 shrink-0">
        {#if isCustomLayoutRoute}
          <div class="hidden md:block">
            <NinjaCompanionStage compact={true} />
          </div>
        {/if}

        <span class="hidden sm:inline uppercase tracking-widest text-[10px] font-bold" style="color: var(--color-text-muted);">YOLO Mode</span>
        <button
          type="button"
          role="switch"
          aria-checked={yoloMode}
          aria-label="YOLO Mode"
          title={yoloMode ? 'YOLO intent ON (gates still pause)' : 'HITL gates authoritative'}
          onclick={toggleYoloMode}
          disabled={yoloLoading}
          class="relative w-11 h-6 rounded-full border transition-all cursor-pointer disabled:opacity-50"
          style="border-color: color-mix(in srgb, var(--theme-grad-2) 45%, var(--color-border)); background-color: {yoloMode ? 'var(--theme-grad-1)' : 'var(--color-surface)'};"
        >
          <span class="absolute top-0.5 w-5 h-5 rounded-full transition-all" style="left: {yoloMode ? '22px' : '2px'}; background: var(--theme-4gradient-bar);"></span>
        </button>

        <button
          type="button"
          use:magneticHover={{ strength: 2, lift: 1 }}
          onclick={toggleSidebar}
          class="hidden lg:flex w-8 h-8 rounded-[5px] border items-center justify-center text-xs transition-all cursor-pointer shrink-0"
          style="border-color: color-mix(in srgb, var(--theme-grad-2) 38%, var(--color-border)); background: var(--theme-4gradient-subtle); color: var(--color-text);"
          title={isSidebarOpen ? 'Collapse right navigation rail' : 'Open right navigation rail'}
          aria-label="Toggle sidebar"
        >
          <svg class="w-4 h-4 transition-transform duration-200 {isSidebarOpen ? '' : 'rotate-180'}" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M13 18h7" />
          </svg>
        </button>
      </div>
    </header>

    <div class="konoha-vt-stage relative flex-1 overflow-y-auto py-4 pb-24 lg:py-8 lg:pb-20 transition-colors duration-200 perspective-container" style="background-color: transparent;">
      {#if isNavigating}
        <div class="fixed inset-x-0 top-14 bottom-0 z-40 flex items-center justify-center p-6 pointer-events-none">
          <NinjaLoader compact={true} message="Transitioning to {navigating?.to?.url?.pathname || 'next scroll'}…" />
        </div>
      {/if}

      {#if isCustomLayoutRoute}
        <div class="w-full px-4 lg:px-8">
          {@render children()}
        </div>
      {:else}
        <div class="console-content-container mx-auto w-full">
          {@render children()}
        </div>
      {/if}
    </div>
  </main>

  <BottomDock />
  <ThemeSwitcher />
  <PasswordChangeModal />
</div>
{/if}
