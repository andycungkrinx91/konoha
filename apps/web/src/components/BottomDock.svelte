<script lang="ts">
  import { page } from '$app/state';
  import { fade } from 'svelte/transition';
  import { motionDuration, magneticHover } from '#lib/shared/motion/index.ts';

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
    },
    {
      id: 'yamanaka',
      path: '/yamanaka',
      label: 'Yamanaka 2D Studio (Beta)',
      shortLabel: '2D Studio',
      badge: 'Beta',
      iconSvg: 'M4 6a2 2 0 012-2h12a2 2 0 012 2v12a2 2 0 01-2 2H6a2 2 0 01-2-2V6zm4-2v16m8-16v16M4 10h4m8 0h4M4 14h4m8 0h4'
    },
    {
      id: 'yamanaka-3d',
      path: '/3d/maker',
      label: 'Yamanaka 3D Studio (Beta)',
      shortLabel: '3D Studio',
      badge: 'Beta',
      iconSvg: 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4'
    }
  ];

  let hoveredId = $state<string | null>(null);
  let itemRefs = $state<Record<string, HTMLAnchorElement | undefined>>({});

  function focusIndex(idx: number) {
    const wrapped = (idx + DOCK_ITEMS.length) % DOCK_ITEMS.length;
    const target = itemRefs[DOCK_ITEMS[wrapped].id];
    target?.focus();
  }

  function handleDockKeydown(e: KeyboardEvent, idx: number) {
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
      if (e.currentTarget instanceof HTMLElement) e.currentTarget.blur();
    }
  }
</script>

<!-- Atmosphere Tactile Soft-Clay Mobile Bottom Dock -->
<nav
  aria-label="Quick Command Dock"
  data-testid="konoha-bottom-dock"
  class="fixed bottom-3 left-1/2 -translate-x-1/2 z-[90] pointer-events-auto lg:hidden max-w-[calc(100vw-1rem)] konoha-vt-dock"
>
  <div class="glass-dock rounded-[24px] p-1.5 overflow-hidden">
    <ul
      role="list"
      class="flex items-center gap-1.5 overflow-x-auto scrollbar-none px-0.5 py-0.5"
    >
      {#each DOCK_ITEMS as item, idx (item.id)}
        {@const isActive =
          page.url.pathname === item.path ||
          (item.path === '/dashboard' && page.url.pathname === '/') ||
          (item.path === '/yamanaka' && page.url.pathname.startsWith('/yamanaka')) ||
          (item.path === '/3d/maker' && page.url.pathname.startsWith('/3d/'))}
        <li class="relative shrink-0">
          {#if hoveredId === item.id}
            <div
              transition:fade={{ duration: motionDuration(110) }}
              role="tooltip"
              class="glass-overlay hidden sm:block absolute -top-9 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full text-[11px] font-semibold tracking-tight whitespace-nowrap pointer-events-none"
              style="color: var(--am-ink);"
            >
              {item.label}
            </div>
          {/if}

          <a
            bind:this={itemRefs[item.id]}
            use:magneticHover={{ strength: 2, lift: 1 }}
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
            class="dock-nav-item group relative flex flex-col items-center justify-center min-w-[46px] min-h-[46px] sm:min-w-[58px] px-2 py-1.5 rounded-[14px] border transition-all duration-150 cursor-pointer"
            style="
              background: {isActive
                ? 'var(--theme-4gradient)'
                : 'linear-gradient(180deg, var(--am-key-top) 0%, var(--am-key-bottom) 100%)'};
              border-color: {isActive ? 'rgba(255, 255, 255, 0.28)' : 'var(--am-line-strong)'};
              color: {isActive ? '#ffffff' : 'var(--am-ink-2)'};
              box-shadow: {isActive
                ? '0 3px 0 color-mix(in srgb, var(--theme-grad-1) 70%, #0b0e14), 0 8px 16px -4px color-mix(in srgb, var(--theme-grad-2) 50%, transparent), inset 0 1px 0 rgba(255, 255, 255, 0.36)'
                : 'var(--am-key-shadow-sm)'};
            "
          >
            <span class="relative flex items-center justify-center">
              <svg class="w-[18px] h-[18px] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width={isActive ? '2.2' : '1.8'}>
                <path stroke-linecap="round" stroke-linejoin="round" d={item.iconSvg} />
              </svg>
            </span>

            <span class="mt-0.5 text-[10px] leading-none font-semibold tracking-tight hidden sm:inline">
              {item.shortLabel}
            </span>

            <span
              aria-hidden="true"
              class="mt-1 h-[2.5px] rounded-full transition-all duration-150 {isActive ? 'w-4 opacity-100' : 'w-0 opacity-0'}"
              style="background: #ffffff;"
            ></span>
          </a>
        </li>
      {/each}
    </ul>
  </div>
</nav>

<style>
  .dock-nav-item:active {
    transform: translateY(2px);
  }

  .dock-nav-item:focus-visible {
    outline: 2px solid var(--theme-focus);
    outline-offset: 2px;
  }
</style>
