<script lang="ts">
  import { themeState } from '#lib/state/themeState.svelte.ts';
  import {
    ISLAND_BY_ID,
    ISLAND_DEFINITIONS,
    SPLINE_ROUTES,
    STATE_COLORS,
    projectWorldToRadar,
    resolveAgentOperationalState,
    resolveAgentWorldPosition,
    type IslandId
  } from './islandLayout.ts';

  let {
    agentNodes = [] as any[],
    selectedIslandId = null as IslandId | null,
    cameraHeadingRad = 0,
    onSelectIsland = (() => {}) as (id: IslandId) => void,
    onResetOverview = (() => {}) as () => void
  }: {
    agentNodes?: any[];
    selectedIslandId?: IslandId | null;
    cameraHeadingRad?: number;
    onSelectIsland?: (id: IslandId) => void;
    onResetOverview?: () => void;
  } = $props();

  const SIZE = 156;
  const HALF = SIZE / 2;

  const projectedIslands = $derived(
    ISLAND_DEFINITIONS.map((island) => ({
      island,
      pt: projectWorldToRadar(island.position[0], island.position[2], SIZE, 78)
    }))
  );

  const projectedRoutes = $derived(
    SPLINE_ROUTES.map((route) => {
      const a = ISLAND_BY_ID[route.from];
      const b = ISLAND_BY_ID[route.to];
      return {
        id: route.id,
        accent: route.accent,
        p1: projectWorldToRadar(a.position[0], a.position[2], SIZE, 78),
        p2: projectWorldToRadar(b.position[0], b.position[2], SIZE, 78)
      };
    })
  );

  const projectedAgents = $derived(
    agentNodes
      .filter((n) => n && n.type === 'agent')
      .map((node) => {
        const world = resolveAgentWorldPosition(node.key || node.id, node.island || node.squad);
        const pt = projectWorldToRadar(world[0], world[2], SIZE, 78);
        const state = resolveAgentOperationalState(node);
        return {
          id: node.id,
          label: node.label || `@${node.key}`,
          color: STATE_COLORS[state],
          working: state === 'working',
          pt
        };
      })
  );

  const headingDeg = $derived((cameraHeadingRad * 180) / Math.PI);
  const isDark = $derived(themeState.currentMode === 'dark');
</script>

<div
  class="pointer-events-auto rounded-full p-1.5 border shadow-2xl select-none"
  style="background: var(--am-glass-card-bg, var(--color-surface)); border-color: var(--color-border);"
  data-testid="activity-radar-minimap"
>
  <svg
    width={SIZE}
    height={SIZE}
    viewBox="0 0 {SIZE} {SIZE}"
    role="region"
    aria-label="Village Island Radar Minimap"
    class="block overflow-visible"
  >
    <defs>
      <radialGradient id="konoha-radar-bg" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color={isDark ? '#0f172a' : '#f8fafc'} stop-opacity="0.96" />
        <stop offset="100%" stop-color={isDark ? '#050811' : '#e2e8f0'} stop-opacity="0.98" />
      </radialGradient>
    </defs>

    <!-- Radar Disc & Concentric Range Rings -->
    <circle cx={HALF} cy={HALF} r={HALF - 2} fill="url(#konoha-radar-bg)" stroke={isDark ? '#334155' : '#94a3b8'} stroke-width="1.2" />
    <circle cx={HALF} cy={HALF} r={HALF * 0.66} fill="none" stroke={isDark ? '#1e293b' : '#cbd5e1'} stroke-width="1" stroke-dasharray="3 3" />
    <circle cx={HALF} cy={HALF} r={HALF * 0.34} fill="none" stroke={isDark ? '#1e293b' : '#cbd5e1'} stroke-width="1" stroke-dasharray="3 3" />
    <line x1={HALF} y1="8" x2={HALF} y2={SIZE - 8} stroke={isDark ? '#1e293b' : '#cbd5e1'} stroke-width="0.9" />
    <line x1="8" y1={HALF} x2={SIZE - 8} y2={HALF} stroke={isDark ? '#1e293b' : '#cbd5e1'} stroke-width="0.9" />

    <!-- Camera Heading Cone -->
    <g transform="translate({HALF}, {HALF}) rotate({headingDeg})" pointer-events="none">
      <path d="M 0 0 L -16 -56 A 58 58 0 0 1 16 -56 Z" fill="var(--theme-focus, #38bdf8)" fill-opacity="0.16" />
    </g>

    <!-- Inter-Island Spline Links -->
    {#each projectedRoutes as link (link.id)}
      <line
        x1={link.p1.x}
        y1={link.p1.y}
        x2={link.p2.x}
        y2={link.p2.y}
        stroke={link.accent}
        stroke-width="1.2"
        stroke-opacity="0.48"
        stroke-dasharray="3 2"
      />
    {/each}

    <!-- Clickable Floating Island Nodes -->
    {#each projectedIslands as item (item.island.id)}
      {@const isSel = selectedIslandId === item.island.id}
      <g
        transform="translate({item.pt.x}, {item.pt.y})"
        class="cursor-pointer"
        role="button"
        tabindex="0"
        aria-label="Focus {item.island.title}"
        data-testid="radar-island-{item.island.id}"
        onclick={() => onSelectIsland(item.island.id)}
        onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectIsland(item.island.id); } }}
      >
        <circle
          r={item.island.id === 'command' ? 14 : 11.5}
          fill={item.island.accent}
          fill-opacity={isSel ? '0.32' : '0.14'}
          stroke={item.island.accent}
          stroke-width={isSel ? '2' : '1.2'}
        />
        <text
          y={item.island.id === 'security' ? -15 : 21}
          text-anchor="middle"
          font-size="7.5"
          font-weight="800"
          fill="var(--color-text)"
        >
          {item.island.shortLabel}
        </text>
      </g>
    {/each}

    <!-- Live Colored Ninja Dots -->
    {#each projectedAgents as dot (dot.id)}
      <circle
        cx={dot.pt.x}
        cy={dot.pt.y}
        r={dot.working ? 3.5 : 2.6}
        fill={dot.color}
        stroke={isDark ? '#020617' : '#ffffff'}
        stroke-width="0.9"
        pointer-events="none"
      >
        <title>{dot.label}</title>
      </circle>
    {/each}

    <!-- Compass Reset Button (N) -->
    <g
      transform="translate({HALF}, 12)"
      class="cursor-pointer"
      role="button"
      tabindex="0"
      aria-label="Reset camera to Village Overview"
      data-testid="radar-reset-overview"
      onclick={onResetOverview}
      onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onResetOverview(); } }}
    >
      <text text-anchor="middle" font-size="8.5" font-weight="900" fill="var(--theme-focus, #38bdf8)">N</text>
    </g>
  </svg>
</div>
