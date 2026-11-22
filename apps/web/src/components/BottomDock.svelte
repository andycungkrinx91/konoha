<script>
  import { page } from '$app/state';
  import { fade } from 'svelte/transition';
  import { motionDuration, magneticHover } from '#lib/shared/motion/index.js';

  const DOCK_ITEMS = [
    {
      id: 'dashboard',
      path: '/dashboard',
      label: 'Dashboard',
      shortLabel: 'Home',
      iconSvg: 'M3 3v7h7M21 21v-7h-7M3 10a9 9 0 0115-5.7L21 8M21 14a9 9 0 01-15 5.7L3 16'
    },
    {
      id: 'activity',
      path: '/activity',
      label: 'Agent Activity',
      shortLabel: 'Activity',
      badge: 'Live',
      iconSvg: 'M13 10V3L4 14h7v7l9-11h-7z'
    },
    {
      id: 'agents',
      path: '/agents',
      label: 'Ninja Agents',
      shortLabel: 'Agents',
      iconSvg: 'M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z'
    },
    {
      id: 'skills',
      path: '/skills',
      label: 'Skills & Vectors',
      shortLabel: 'Skills',
      iconSvg: 'M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253'
    },
    {
      id: 'tasks',
      path: '/tasks',
      label: 'SDLC Tasks',
      shortLabel: 'Tasks',
      iconSvg: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4'
    },
    {
      id: 'savings',
      path: '/savings',
      label: 'Token Savings',
      shortLabel: 'Savings',
      iconSvg: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z'
    },
    {
      id: 'clients',
      path: '/clients',
      label: 'Client IDEs',
      shortLabel: 'Clients',
      iconSvg: 'M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z'
    }
  ];

  let hoveredId = $state(null);
  let itemRefs = $state({});

  function focusIndex(idx) {
    const wrapped = (idx + DOCK_ITEMS.length) % DOCK_ITEMS.length;
    const target = itemRefs[DOCK_ITEMS[wrapped].id];
    target?.focus();
  }

  function handleDockKeydown(e, idx) {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      focusIndex(idx + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      focusIndex(idx - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusIndex(DOCK_ITEMS.length - 1);
    } else if (e.key === 'Escape') {
      hoveredId = null;
      e.currentTarget?.blur?.();
    }
  }
</script>

<nav
  aria-label="Quick Command Dock"
  data-testid="konoha-bottom-dock"
  class="fixed bottom-3 sm:bottom-4 left-1/2 -translate-x-1/2 z-[90] pointer-events-auto lg:hidden max-w-[calc(100vw-1rem)] konoha-vt-dock"
>
  <div class="relative rounded-xl overflow-hidden">
    <div class="h-[2px] w-full animate-gradient-flow" style="background: var(--theme-4gradient-bar);" aria-hidden="true"></div>
    <ul
      role="list"
      class="glass-dock flex items-center gap-0.5 sm:gap-1 px-1.5 py-1.5 rounded-b-xl border-x border-b overflow-x-auto scrollbar-none"
      style="border-color: color-mix(in srgb, var(--theme-grad-2) 45%, var(--color-border)); box-shadow: 0 12px 32px -8px rgba(15, 23, 42, 0.36), var(--glass-highlight);"
    >
      {#each DOCK_ITEMS as item, idx (item.id)}
        {@const isActive = page.url.pathname === item.path || (item.path === '/dashboard' && page.url.pathname === '/')}
        <li class="relative shrink-0">
          {#if hoveredId === item.id}
            <div
              transition:fade={{ duration: motionDuration(110) }}
              role="tooltip"
              class="glass-overlay hidden sm:block absolute -top-9 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-[4px] text-[11px] font-medium tracking-tight whitespace-nowrap border pointer-events-none"
              style="border-color: color-mix(in srgb, var(--theme-grad-2) 48%, var(--color-border)); color: var(--color-text);"
            >
              {item.label}
            </div>
          {/if}

          <a
            bind:this={itemRefs[item.id]}
            use:magneticHover={{ strength: 2, lift: 2 }}
            href={item.path}
            aria-label={item.label}
            aria-current={isActive ? 'page' : undefined}
            data-testid="dock-item-{item.id}"
            data-active={isActive ? 'true' : 'false'}
            onpointerenter={() => { hoveredId = item.id; }}
            onpointerleave={() => { if (hoveredId === item.id) hoveredId = null; }}
            onfocus={() => { hoveredId = item.id; }}
            onblur={() => { if (hoveredId === item.id) hoveredId = null; }}
            onkeydown={(e) => handleDockKeydown(e, idx)}
            class="dock-nav-item group relative flex flex-col items-center justify-center min-w-[44px] min-h-[44px] sm:min-w-[56px] px-2 py-1.5 rounded-lg border transition-all duration-150 active:scale-[0.96] cursor-pointer"
            style="
              background: {isActive ? 'var(--theme-4gradient)' : 'transparent'};
              border-color: {isActive ? 'rgba(255, 255, 255, 0.28)' : 'transparent'};
              color: {isActive ? '#ffffff' : 'var(--color-text-muted)'};
              box-shadow: {isActive ? '0 6px 16px -4px color-mix(in srgb, var(--theme-grad-1) 55%, transparent)' : 'none'};
            "
          >
            <span class="relative flex items-center justify-center">
              <svg class="w-[18px] h-[18px] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width={isActive ? '2.2' : '1.8'}>
                <path stroke-linecap="round" stroke-linejoin="round" d={item.iconSvg} />
              </svg>
              {#if item.badge}
                <span
                  class="absolute -top-0.5 -right-1 w-1.5 h-1.5 rounded-full"
                  style="background: var(--theme-success);"
                  aria-hidden="true"
                ></span>
              {/if}
            </span>

            <span class="mt-0.5 text-[10px] leading-none font-semibold tracking-tight hidden sm:inline">
              {item.shortLabel}
            </span>

            <span
              aria-hidden="true"
              class="mt-1 h-[2px] rounded-full transition-all duration-150 {isActive ? 'w-4 opacity-100' : 'w-0 opacity-0'}"
              style="background: {isActive ? '#ffffff' : 'var(--theme-4gradient-bar)'};"
            ></span>
          </a>
        </li>
      {/each}
    </ul>
  </div>
</nav>

<style>
  .dock-nav-item:hover:not([data-active='true']) {
    background: var(--theme-4gradient-subtle) !important;
    color: var(--color-text) !important;
    border-color: color-mix(in srgb, var(--theme-grad-2) 38%, transparent) !important;
  }

  .dock-nav-item:focus-visible {
    outline: 2px solid var(--theme-focus);
    outline-offset: 2px;
  }
</style>
