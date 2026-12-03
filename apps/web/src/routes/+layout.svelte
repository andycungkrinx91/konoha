<script lang="ts">
  import '../app.css';
  import { page, navigating } from '$app/state';
  import { onNavigate } from '$app/navigation';
  import { onMount } from 'svelte';
  import { fade, slide } from 'svelte/transition';
  import { initToken, konohaApi } from '#lib/shared/api/index.ts';
  import { registerViewTransitions, motionDuration, magneticHover } from '#lib/shared/motion/index.ts';
  import { uiState } from '#lib/state/uiState.svelte.ts';
  import { themeState } from '#lib/state/themeState.svelte.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { confirm, formDialog } from '#lib/state/dialog.svelte.ts';
  import { authState } from '#lib/state/authState.svelte.ts';
  import {
    ThemeSwitcher,
    BottomDock,
    ToastHost,
    ConfirmModal,
    FormDialogModal,
    PasswordChangeModal,
    KyubiBackground,
    NinjaLoader,
    NinjaCompanionStage,
    AnimatedNinjaSprite,
    getNavSections,
    getNinjasForRoute
  } from '#lib/shared/ui/index.ts';
  import { Login } from '#lib/features/auth/index.ts';

  let { children } = $props();

  registerViewTransitions(onNavigate);

  let health = $state({ status: 'checking', port: 1404, version: '2.2.26' });
  let yoloMode = $state(false);
  let yoloLoading = $state(false);

  function isNavItemActive(itemPath: string | undefined, pathname: string): boolean {
    if (!itemPath) return false;
    if (pathname === itemPath) return true;
    if (itemPath === '/dashboard' && pathname === '/') return true;
    if (itemPath === '/yamanaka' && pathname.startsWith('/yamanaka')) return true;
    if (itemPath === '/3d/maker' && pathname.startsWith('/3d/')) return true;
    return false;
  }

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
      const msg = err instanceof Error && err.message ? err.message : String(err);
      toast.error('Failed to switch mode: ' + msg);
    } finally {
      yoloLoading = false;
    }
  }

  const navSections = getNavSections();
  const allNavItems = navSections.flatMap((s) => s.items);
  const activeNavItem = $derived(
    allNavItems.find((it) => isNavItemActive(it.path, page.url.pathname))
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
      s.items.some((it) => isNavItemActive(it.path, page.url.pathname))
    );
  });

  const isDashboardRoute = $derived(page.url.pathname === '/dashboard' || page.url.pathname === '/');
  const isDocsRoute = $derived(page.url.pathname === '/docs' || page.url.pathname.startsWith('/docs/'));
  const isChromelessStageRoute = $derived(
    page.url.pathname === '/3d/episode' || page.url.pathname.startsWith('/3d/episode/')
  );
  const isCustomLayoutRoute = $derived(isDashboardRoute || isDocsRoute);
  const railNinja = $derived(getNinjasForRoute(page.url.pathname)[0]);
  const isNavigating = $derived(Boolean(navigating?.to));

  let isSidebarOpen = $state(true);
  let isMobileSidebarOpen = $state(false);
  let openSections = $state(new Set(navSections.map((s) => s.title)));

  function toggleSection(title: string) {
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
      s.items.some((it) => isNavItemActive(it.path, page.url.pathname))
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
    } catch (err) {
      console.warn('[Layout] Health check failed:', err);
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

    return () => {
      clearInterval(interval);
    };
  });

  // Open /api/v1/events only after authentication succeeds so a pre-login 401 never kills SSE
  $effect(() => {
    if (typeof window === 'undefined' || !authState.isAuthenticated) return;
    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource(konohaApi.eventsUrl(), { withCredentials: true });
      eventSource.onopen = () => { uiState.isConnected = true; };
      eventSource.onerror = () => {
        console.warn('[Layout SSE] Event stream interrupted; awaiting reconnect');
        uiState.isConnected = false;
      };
      eventSource.addEventListener('bridge_status', (e) => {
        try {
          const payload = JSON.parse(e.data);
          uiState.addNotification(`Bridge ${payload.name || ''} updated`, 'info');
        } catch (err) {
          console.error('[Layout SSE] Malformed bridge_status payload:', err);
          toast.error('Malformed bridge status update received');
        }
      });
      eventSource.addEventListener('skills_updated', (e) => {
        try {
          const payload = JSON.parse(e.data);
          window.dispatchEvent(new CustomEvent('konoha:skills-updated', { detail: payload }));
        } catch (err) {
          console.error('[Layout SSE] Malformed skills_updated payload:', err);
          toast.error('Malformed skills update event received');
        }
      });
      eventSource.addEventListener('auth_state_changed', async () => {
        try {
          await authState.checkAuth();
          window.dispatchEvent(new CustomEvent('konoha:auth-refreshed'));
        } catch (err) {
          console.error('[Layout SSE] Auth state refresh failed:', err);
          toast.error('Session refresh failed: ' + (err instanceof Error ? err.message : String(err)));
        }
      });
      const forwardSdlcEvent = (eventName: string) => (e: MessageEvent) => {
        try {
          const payload = e.data ? JSON.parse(e.data) : {};
          window.dispatchEvent(new CustomEvent('konoha:sdlc-updated', { detail: { event: eventName, ...payload } }));
        } catch (err) {
          console.error(`[Layout SSE] Malformed ${eventName} payload:`, err);
          toast.error('Malformed SDLC task update event received');
        }
      };
      eventSource.addEventListener('sdlc_tasks_updated', forwardSdlcEvent('sdlc_tasks_updated'));
      eventSource.addEventListener('sdlc_updated', forwardSdlcEvent('sdlc_updated'));
    } catch (err) {
      console.error('[Layout SSE] Failed to initialize event stream:', err);
      uiState.isConnected = false;
      toast.error('Live event stream unavailable: ' + (err instanceof Error ? err.message : String(err)));
    }

    return () => {
      if (eventSource) eventSource.close();
    };
  });
</script>

{#if isChromelessStageRoute}
  <div id="konoha-stage-root" data-testid="chromeless-stage-root" class="fixed inset-0 w-screen h-screen bg-black overflow-hidden">
    {@render children()}
  </div>
{:else}
<KyubiBackground />
<ToastHost />
<ConfirmModal />
<FormDialogModal />

{#if authState.isChecking}
  <NinjaLoader fullscreen={true} message="SYNCHRONIZING WITH KONOHA GATEWAY…" />
{:else if !authState.isAuthenticated}
  <Login />
  <ThemeSwitcher />
{:else}
<div id="konoha-app-root" class="relative z-10 flex h-[100dvh] overflow-hidden transition-colors duration-200" style="background-color: transparent; color: var(--am-ink);">
  {#if isMobileSidebarOpen}
    <div
      transition:fade={{ duration: motionDuration(180) }}
      class="fixed inset-0 z-40 bg-black/50 backdrop-blur-xs lg:hidden"
      onclick={closeMobileSidebar}
      role="button"
      tabindex="-1"
      aria-label="Close mobile navigation sidebar"
      onkeydown={(e) => { if (e.key === 'Escape') closeMobileSidebar(); }}
    ></div>
  {/if}

  <!-- Atmosphere Floating Sculptural Clay LEFT Navigation Rail (exact 256px total desktop footprint: 14px margin + 242px rail) -->
  <aside
    data-testid="konoha-desktop-left-nav"
    class="glass-frost flex-col shrink-0 transition-all duration-300 ease-in-out overflow-hidden {isMobileSidebarOpen ? 'fixed inset-y-0 left-0 z-50 w-64 flex shadow-2xl konoha-drawer-enter border-r lg:static lg:z-auto lg:my-3.5 lg:ml-[14px] lg:w-[242px] lg:rounded-[26px] lg:border' : 'hidden lg:flex lg:rounded-[26px] lg:border'} {isSidebarOpen ? 'lg:w-[242px] lg:my-3.5 lg:ml-[14px] lg:opacity-100' : 'lg:w-0 lg:my-0 lg:ml-0 lg:border-0 lg:opacity-0 lg:pointer-events-none'}"
    style="background: var(--theme-sidebar-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
  >
    <div class="flex-1 overflow-y-auto scrollbar-thin w-full">
      <!-- Atmosphere Brand Keycap Header -->
      <div class="px-3.5 py-3.5 border-b flex items-center justify-between sticky top-0 z-10" style="border-color: var(--am-line); background: var(--theme-sidebar-header-bg);">
        <a href="/dashboard" class="flex items-center gap-3 min-w-0 group">
          <div
            class="w-10 h-10 rounded-[14px] overflow-hidden flex items-center justify-center shrink-0 p-[2px] transition-transform duration-150 group-hover:-translate-y-0.5"
            style="background: var(--theme-4gradient); box-shadow: 0 3px 0 color-mix(in srgb, var(--theme-grad-1) 68%, #0b0e14), 0 8px 18px -4px color-mix(in srgb, var(--theme-grad-2) 50%, transparent);"
          >
            <div class="w-full h-full rounded-[11px] flex items-center justify-center overflow-hidden p-0.5" style="background: var(--am-well-bg);">
              <picture>
                <source srcset="/fox_kyubi_logo.webp" type="image/webp" />
                <img src="/fox_kyubi_192.png" alt="Konoha Kyubi logo" class="w-full h-full object-contain drop-shadow-[0_2px_6px_rgba(255,90,18,0.45)]" width="36" height="36" loading="eager" />
              </picture>
            </div>
          </div>
          <div class="min-w-0">
            <h1 class="font-display text-base font-extrabold tracking-tight flex items-center gap-1.5" style="color: var(--am-ink);">
              Konoha
              <span class="text-[9.5px] px-1.5 py-0.5 rounded-full font-mono font-bold gradient-badge">
                v{health.version ? String(health.version).replace(/^v+/, '') : '--'}
              </span>
            </h1>
            <p class="text-[10.5px] font-medium truncate" style="color: var(--am-ink-3);">Konoha MCP Orchestrator</p>
          </div>
        </a>
        <button
          type="button"
          onclick={() => { if (isMobileSidebarOpen) closeMobileSidebar(); else toggleSidebar(); }}
          class="btn-3d w-8 h-8 rounded-[10px] flex items-center justify-center text-xs cursor-pointer shrink-0"
          title={isMobileSidebarOpen ? 'Close mobile menu' : 'Collapse sidebar'}
          aria-label={isMobileSidebarOpen ? 'Close mobile menu' : 'Collapse sidebar'}
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            {#if isMobileSidebarOpen}
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
            {:else}
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
            {/if}
          </svg>
        </button>
      </div>

      <!-- Tactile Clay Grouped Navigation -->
      <nav class="p-3 space-y-2" aria-label="Primary Console Navigation">
        {#each navSections as section}
          {@const isExpanded = openSections.has(section.title)}
          {@const hasActiveChild = section.items.some((it) => isNavItemActive(it.path, page.url.pathname))}
          <div
            data-testid={section.id ? `nav-section-${section.id}` : undefined}
            class="rounded-[16px] overflow-hidden transition-all duration-200 {hasActiveChild ? 'am-well p-1' : 'px-0.5'}"
          >
            <button
              type="button"
              onclick={() => toggleSection(section.title)}
              class="w-full flex items-center justify-between px-2.5 py-1.5 text-[10.5px] font-bold uppercase tracking-wider select-none rounded-[10px] transition-colors cursor-pointer text-left hover-bg-muted"
              style="color: {hasActiveChild ? 'var(--theme-focus)' : 'var(--am-ink-3)'};"
              aria-expanded={isExpanded}
            >
              <div class="flex items-center gap-2 min-w-0">
                <span class="truncate">{section.title}</span>
                {#if section.badge}
                  <span
                    data-testid={section.id ? `nav-section-badge-${section.id}` : undefined}
                    class="px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold shrink-0 normal-case tracking-normal {section.badgeTone === 'beta' ? 'badge-status badge-status-warning border' : 'badge-status badge-status-success border'}"
                  >{section.badge}</span>
                {/if}
              </div>
              <svg class="w-3.5 h-3.5 shrink-0 transition-transform duration-200 {isExpanded ? 'rotate-90' : 'rotate-0'}" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7" />
              </svg>
            </button>

            {#if isExpanded}
              <div transition:slide={{ duration: motionDuration(180) }} class="space-y-1 pt-1 pb-0.5">
                {#each section.items as item}
                  {#if item.action === 'logout'}
                    <button
                      type="button"
                      onclick={() => { closeMobileSidebar(); authState.logout(); }}
                      class="nav-depth gradient-sidemenu-item w-full flex items-center justify-between px-3 py-2 text-[12.5px] font-semibold cursor-pointer text-status-danger"
                    >
                      <div class="flex items-center gap-2.5 min-w-0">
                        <svg class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d={item.iconSvg} />
                        </svg>
                        <span class="truncate">{item.label}</span>
                      </div>
                      {#if item.badge}
                        <span class="px-2 py-0.5 rounded-full text-[9.5px] font-mono shrink-0 bg-status-danger-soft text-status-danger border border-status-danger-soft">{item.badge}</span>
                      {/if}
                    </button>
                  {:else}
                    {@const isActive = isNavItemActive(item.path, page.url.pathname)}
                    <a
                      href={item.path}
                      onclick={closeMobileSidebar}
                      data-testid="nav-item-{item.id}"
                      class="nav-depth gradient-sidemenu-item flex items-center justify-between px-3 py-2 text-[12.5px] font-semibold {isActive ? 'gradient-sidemenu-active' : ''}"
                      style="{isActive ? '' : 'color: var(--am-ink-2);'}"
                    >
                      <div class="flex items-center gap-2.5 min-w-0">
                        <svg class="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d={item.iconSvg} />
                        </svg>
                        <span class="truncate">{item.label}</span>
                      </div>
                      {#if item.badge}
                        <span
                          data-testid="nav-badge-{item.id}"
                          class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold shrink-0 {isActive ? 'active-sidemenu-neon-badge' : item.badgeTone === 'beta' ? 'badge-status badge-status-warning border' : 'badge-status badge-status-success border'}"
                        >{item.badge}</span>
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

    <!-- Active route Shinobi Sentry + Gateway Footer -->
    <div class="p-3 border-t shrink-0 transition-colors duration-200 w-full" style="border-color: var(--am-line); background: var(--theme-sidebar-footer-bg);">
      <div class="am-well flex items-center gap-2.5 mb-3 px-2.5 py-2">
        <AnimatedNinjaSprite
          src={railNinja.frontSrc}
          alt="{railNinja.name} sentry"
          phaseIndex={1}
          wrapperClass="shrink-0"
          imgClass="h-11 w-auto object-contain drop-shadow-[0_4px_8px_rgba(0,0,0,0.35)]"
          loading="lazy"
        />
        <div class="min-w-0">
          <div class="text-[10.5px] font-mono font-bold uppercase tracking-wider truncate" style="color: var(--theme-focus);">{railNinja.name}</div>
          <div class="text-[11px] font-medium truncate" style="color: var(--am-ink-2);">{railNinja.role}</div>
        </div>
      </div>

      <div class="flex items-center justify-between gap-2 text-xs mb-2" style="color: var(--am-ink-2);">
        <span class="text-[11.5px] font-medium font-mono">127.0.0.1:1404</span>
        {#if !uiState.isConnected}
          <span class="text-[10px] font-mono font-bold text-status-danger">Offline</span>
        {/if}
      </div>
      <div class="text-[10.5px] flex items-center justify-between pt-2 border-t" style="border-color: var(--am-line); color: var(--am-ink-3);">
        <span>Created by</span>
        <a
          href="https://www.linkedin.com/in/andy-setiyawan-452396170/"
          target="_blank"
          rel="noopener noreferrer"
          class="font-semibold transition-colors hover:underline"
          style="color: var(--theme-link);"
        >
          Andy Setiyawan
        </a>
      </div>
    </div>
  </aside>

  <!-- Main Workspace Stage -->
  <main class="flex-1 flex flex-col overflow-hidden transition-all duration-300 ease-in-out" style="background-color: transparent; color: var(--am-ink);">
    <header class="konoha-vt-header h-14 px-4 lg:px-8 pt-2.5 flex items-center justify-between shrink-0 transition-all duration-200" style="background: transparent;">
      <div class="flex items-center gap-3 min-w-0">
        <!-- Mobile Drawer Keycap -->
        <button
          type="button"
          onclick={toggleMobileSidebar}
          class="btn-3d lg:hidden flex w-9 h-9 rounded-[12px] items-center justify-center text-xs cursor-pointer shrink-0"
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

        <!-- Desktop Left Sidebar Collapse Keycap -->
        <button
          type="button"
          use:magneticHover={{ strength: 2, lift: 1 }}
          onclick={toggleSidebar}
          class="btn-3d hidden lg:flex w-9 h-9 rounded-[12px] items-center justify-center text-xs cursor-pointer shrink-0"
          title={isSidebarOpen ? 'Collapse left navigation rail' : 'Open left navigation rail'}
          aria-label="Toggle sidebar"
        >
          <svg class="w-4 h-4 transition-transform duration-200 {isSidebarOpen ? '' : 'rotate-180'}" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h10M4 18h16" />
          </svg>
        </button>

        <!-- Atmosphere Breadcrumb Trail -->
        <div class="flex items-center gap-2 text-xs truncate">
          <span class="hidden sm:inline font-medium" style="color: var(--theme-crumb-parent);">Konoha</span>
          <span class="hidden sm:inline text-[11px]" style="color: var(--theme-crumb-separator);">›</span>
          {#if currentSection}
            <span class="font-medium truncate" style="color: var(--theme-crumb-parent);">{currentSection.title}</span>
            <span class="text-[11px]" style="color: var(--theme-crumb-separator);">›</span>
          {/if}
          <span class="font-extrabold capitalize text-[13px] truncate" style="color: var(--theme-crumb-active);">{breadcrumbLabel}</span>
        </div>
      </div>

      <div class="flex items-center gap-3 shrink-0">
        {#if isCustomLayoutRoute}
          <div class="hidden md:block">
            <NinjaCompanionStage compact={true} />
          </div>
        {/if}

        <!-- Atmosphere Carved-Well YOLO Switch -->
        <div class="am-well-pill flex items-center gap-2.5 pl-3 pr-1.5 py-1">
          <span class="hidden sm:inline uppercase tracking-wider text-[10px] font-bold" style="color: var(--am-ink-2);">YOLO Mode</span>
          <button
            type="button"
            role="switch"
            aria-checked={yoloMode}
            aria-label="YOLO Mode"
            title={yoloMode ? 'YOLO intent ON (gates still pause)' : 'HITL gates authoritative'}
            onclick={toggleYoloMode}
            disabled={yoloLoading}
            class="relative w-11 h-6 rounded-full transition-all cursor-pointer disabled:opacity-50"
            style="background: {yoloMode ? 'var(--theme-4gradient)' : 'var(--am-surface-bottom)'}; box-shadow: var(--am-well-sm);"
          >
            <span
              class="absolute top-0.5 w-5 h-5 rounded-full transition-all"
              style="left: {yoloMode ? '22px' : '2px'}; background: linear-gradient(180deg, var(--am-key-top), var(--am-key-bottom)); box-shadow: 0 2px 5px rgba(0,0,0,0.35), inset 0 1px 0 var(--am-gloss);"
            ></span>
          </button>
        </div>
      </div>
    </header>

    <div class="konoha-vt-stage relative flex-1 overflow-y-auto py-5 pb-28 lg:py-7 lg:pb-20 transition-colors duration-200 perspective-container" style="background-color: transparent;">
      {#if isNavigating}
        <div class="fixed inset-x-0 top-16 bottom-0 z-40 flex items-center justify-center p-6 pointer-events-none">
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
{/if}
