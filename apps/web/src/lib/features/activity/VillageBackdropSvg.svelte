<script lang="ts">
  import { VIEW_W, VIEW_H, CENTER_X, CENTER_Y, VILLAGE_RING, VILLAGE_STATIONS } from './spiderLayout.ts';
  import {
    createAmbientMoteSeeds,
    evaluateAmbientMotes,
    evaluateLampFlicker,
    evaluateTreeSwayDeg
  } from './villageDynamics.ts';
  import VillageDistrictBuildings from './VillageDistrictBuildings.svelte';

  let {
    gradSuffix = 'main',
    activeAgentsCount = 0,
    nightMode = false,
    workingAgentSlugs = [],
    villageTime = 0,
    reducedMotion = false
  }: {
    gradSuffix?: string;
    activeAgentsCount?: number;
    nightMode?: boolean;
    workingAgentSlugs?: string[];
    villageTime?: number;
    reducedMotion?: boolean;
  } = $props();

  const stationPads = [
    VILLAGE_STATIONS.kage,
    VILLAGE_STATIONS.anbu,
    VILLAGE_STATIONS.jonin,
    VILLAGE_STATIONS.genin,
    VILLAGE_STATIONS.chunin,
    VILLAGE_STATIONS.akatsuki,
    VILLAGE_STATIONS['tokubetsu-jonin'],
    VILLAGE_STATIONS.yamanaka
  ];

  const pineTrees = [
    { x: 252, y: 122, s: 1.02, kind: 'pine' as const },
    { x: 288, y: 138, s: 0.84, kind: 'sakura' as const },
    { x: 332, y: 118, s: 0.92, kind: 'pine' as const },
    { x: 942, y: 122, s: 0.96, kind: 'sakura' as const },
    { x: 984, y: 136, s: 0.82, kind: 'pine' as const },
    { x: 266, y: 652, s: 1.0, kind: 'sakura' as const },
    { x: 306, y: 670, s: 0.86, kind: 'pine' as const },
    { x: 966, y: 656, s: 0.95, kind: 'pine' as const },
    { x: 1002, y: 676, s: 0.82, kind: 'sakura' as const },
    { x: 174, y: 84, s: 0.84, kind: 'pine' as const },
    { x: 1094, y: 86, s: 0.88, kind: 'sakura' as const }
  ];

  const villageLanterns = [
    { x: CENTER_X - 96, y: CENTER_Y - 14, size: 1.05 },
    { x: CENTER_X + 96, y: CENTER_Y - 14, size: 1.05 },
    { x: CENTER_X - 74, y: CENTER_Y + 62, size: 0.95 },
    { x: CENTER_X + 74, y: CENTER_Y + 62, size: 0.95 },
    { x: 244, y: 112, size: 0.92 },
    { x: 244, y: 662, size: 0.92 },
    { x: 990, y: 112, size: 0.92 },
    { x: 990, y: 662, size: 0.92 }
  ];

  const ambientSeeds = createAmbientMoteSeeds(24);
  const workingSlugSet = $derived(new Set(workingAgentSlugs));
  const ambientMotes = $derived(evaluateAmbientMotes(ambientSeeds, villageTime, reducedMotion));
  const fogDriftX = $derived(reducedMotion ? 0 : Math.sin(villageTime * 0.24) * 22);
  const fogDriftX2 = $derived(reducedMotion ? 0 : Math.cos(villageTime * 0.19) * -18);
  const prefix = $derived(gradSuffix === 'fs' ? 'fullscreen-' : '');
  const sanninWorking = $derived(workingSlugSet.has('sannin'));
</script>

<!-- Illustrated 2D Konoha Dojo-Office Village Grounds -->
<g class="village-backdrop" aria-hidden="true">
  {#if nightMode}
    <rect
      x="-680"
      y="-420"
      width={VIEW_W + 1360}
      height={VIEW_H + 840}
      fill="url(#village-night-ground-{gradSuffix})"
    />
    <!-- Moonlit starlight + crescent moon over Hokage Rock -->
    <g opacity="0.55">
      <circle cx="1060" cy="48" r="22" fill="#fef3c7" opacity="0.22" />
      <path d="M 1054 34 A 15 15 0 1 0 1072 56 A 12 12 0 1 1 1054 34 Z" fill="#fef3c7" opacity="0.88" />
      {#each [
        { x: 112, y: 28, r: 1.2 },
        { x: 268, y: 18, r: 1.0 },
        { x: 432, y: 34, r: 1.4 },
        { x: 586, y: 14, r: 1.1 },
        { x: 788, y: 26, r: 1.3 },
        { x: 940, y: 16, r: 1.0 },
        { x: 1124, y: 32, r: 1.4 },
        { x: 1218, y: 22, r: 1.1 }
      ] as star, sIdx}
        <circle
          cx={star.x}
          cy={star.y}
          r={star.r}
          fill="#dbeafe"
          opacity={reducedMotion ? 0.55 : 0.35 + 0.35 * Math.sin(villageTime * 1.4 + sIdx * 1.7)}
        />
      {/each}
    </g>
  {:else}
    <rect
      x="-680"
      y="-420"
      width={VIEW_W + 1360}
      height={VIEW_H + 840}
      fill="url(#village-ground-{gradSuffix})"
    />
    <ellipse cx={CENTER_X} cy="42" rx="460" ry="72" fill="var(--theme-grad-1)" opacity="0.08" />
  {/if}

  <!-- Layered Northern Mountain Ridge Silhouette -->
  <path
    d="M -280 112 L 0 112 L 96 62 L 188 86 L 296 34 L 418 76 L 548 20 L 640 42 L 740 18 L 866 72 L 986 36 L 1110 82 L 1208 54 L 1280 96 L 1560 96 L 1560 148 L -280 148 Z"
    fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
    opacity={nightMode ? '0.84' : '0.42'}
  />
  <path
    d="M -280 126 L 0 126 L 144 82 L 260 104 L 390 66 L 520 96 L 640 58 L 762 94 L 910 64 L 1044 102 L 1164 78 L 1280 116 L 1560 116 L 1560 156 L -280 156 Z"
    fill={nightMode ? '#1e293b' : 'var(--color-border)'}
    opacity={nightMode ? '0.62' : '0.28'}
  />

  <!-- Distant Atmospheric Depth Fog Bands -->
  <g data-testid="{prefix}village-depth-fog" pointer-events="none">
    <rect
      x="-680"
      y="-420"
      width={VIEW_W + 1360}
      height="610"
      fill="url(#village-depth-fog-{gradSuffix})"
      opacity={nightMode ? '0.88' : '0.38'}
    />
    <ellipse
      cx={CENTER_X + fogDriftX}
      cy="128"
      rx="560"
      ry="44"
      fill={nightMode ? '#93c5fd' : 'var(--color-surface)'}
      opacity={nightMode ? '0.075' : '0.14'}
    />
    <ellipse
      cx={CENTER_X - 180 + fogDriftX2}
      cy="168"
      rx="410"
      ry="30"
      fill={nightMode ? '#64748b' : 'var(--color-surface)'}
      opacity={nightMode ? '0.06' : '0.1'}
    />
    <ellipse
      cx={CENTER_X + 210 + fogDriftX * 0.7}
      cy={VIEW_H - 36}
      rx="520"
      ry="52"
      fill={nightMode ? '#1e3a5f' : 'var(--color-surface)'}
      opacity={nightMode ? '0.12' : '0.1'}
    />
  </g>

  <!-- Stone & Timber Village Avenues radiating from Central Command Plaza -->
  <g stroke={nightMode ? '#334155' : 'var(--color-border)'} stroke-linecap="round" fill="none">
    {#each stationPads as pad}
      <line x1={CENTER_X} y1={CENTER_Y - 8} x2={pad.x} y2={pad.y + 18} stroke-width="18" opacity={nightMode ? '0.28' : '0.2'} />
      <line x1={CENTER_X} y1={CENTER_Y - 8} x2={pad.x} y2={pad.y + 18} stroke-width="1.5" stroke-dasharray="6 8" opacity={nightMode ? '0.52' : '0.45'} />
    {/each}
    <line x1="236" y1={CENTER_Y - 8} x2="998" y2={CENTER_Y - 8} stroke-width="20" opacity={nightMode ? '0.24' : '0.16'} />
  </g>

  <!-- Perimeter Courtyard Stone Ring -->
  <ellipse
    cx={VILLAGE_RING.cx}
    cy={VILLAGE_RING.cy + 20}
    rx={VILLAGE_RING.rx}
    ry={VILLAGE_RING.ry}
    fill="none"
    stroke={nightMode ? '#334155' : 'var(--color-border)'}
    stroke-width="2.2"
    stroke-dasharray="10 8"
    opacity={nightMode ? '0.56' : '0.44'}
  />

  <!-- Handcrafted Konohagakure Dojo-Office Buildings, Hokage Cliff, Koi Pond & River -->
  <VillageDistrictBuildings {nightMode} {gradSuffix} {workingAgentSlugs} {villageTime} {reducedMotion} />

  <!-- Blooming Sakura Cherry-Blossom & Konoha Cedar Pine Groves (~1 deg Wind Sway) -->
  {#each pineTrees as tree, idx}
    {@const swayDeg = evaluateTreeSwayDeg(villageTime, idx, reducedMotion)}
    <g
      transform="translate({tree.x}, {tree.y + 21 * tree.s}) rotate({swayDeg}) translate(0, {-21 * tree.s}) scale({tree.s})"
      opacity={nightMode ? '0.78' : '0.72'}
      data-village-tree-sway="true"
    >
      <ellipse cx="0" cy="21" rx="15" ry="5" fill="#020617" opacity={nightMode ? '0.45' : '0.18'} />
      <rect x="-3" y="8" width="6" height="13" rx="1.5" fill={nightMode ? '#47362b' : '#785542'} />
      {#if tree.kind === 'sakura'}
        <circle cx="-7" cy="-4" r="11" fill={nightMode ? '#be185d' : '#f472b6'} opacity="0.68" />
        <circle cx="8" cy="-3" r="10" fill={nightMode ? '#db2777' : '#f9a8d4'} opacity="0.72" />
        <circle cx="0" cy="-12" r="12" fill={nightMode ? '#f472b6' : '#fbcfe8'} opacity="0.86" />
        <circle cx="-3" cy="-14" r="5" fill="#fdf2f8" opacity="0.58" />
      {:else}
        <polygon points="0,-25 -14,2 14,2" fill={nightMode ? '#14532d' : '#15803d'} opacity="0.9" />
        <polygon points="0,-14 -17,12 17,12" fill={nightMode ? '#166534' : '#16a34a'} opacity="0.78" />
      {/if}
    </g>
  {/each}

  <!-- Central Hokage Plaza Soft Shadow, Glow Ring & Working Desk Light -->
  <g transform="translate({CENTER_X}, {CENTER_Y - 8})">
    <ellipse
      cx="0"
      cy="28"
      rx="108"
      ry="56"
      fill="url(#desk-soft-shadow-{gradSuffix})"
      opacity={nightMode ? '0.82' : '0.32'}
    />
    <ellipse cx="0" cy="14" rx="112" ry="88" fill="url(#village-plaza-glow-{gradSuffix})" />
    <ellipse
      cx="0"
      cy="14"
      rx="92"
      ry="68"
      fill="none"
      stroke={activeAgentsCount > 0 ? 'var(--theme-grad-1)' : (nightMode ? '#334155' : 'var(--color-border)')}
      stroke-width={activeAgentsCount > 0 ? '2.2' : '1.4'}
    />
    {#if sanninWorking}
      <ellipse
        cx="0"
        cy="-10"
        rx="44"
        ry="22"
        fill="url(#desk-warm-glow-{gradSuffix})"
        opacity={reducedMotion ? 0.85 : 0.72 + 0.24 * Math.sin(villageTime * 2.2)}
        data-testid="{prefix}desk-glow-sannin"
      />
    {/if}
  </g>

  <!-- Interactive Dojo Station Pads, Soft Shadows, Desks & Zone Banners -->
  {#each stationPads as pad, pIdx (pad.slug)}
    {@const isDeskWorking = workingSlugSet.has(pad.slug)}
    {@const deskFlicker = evaluateLampFlicker(villageTime, pIdx + 10, reducedMotion)}
    <g transform="translate({pad.x}, {pad.y})" data-station-pad={pad.slug}>
      <ellipse
        cx="0"
        cy="27"
        rx="68"
        ry="30"
        fill="url(#desk-soft-shadow-{gradSuffix})"
        opacity={nightMode ? '0.82' : '0.3'}
      />
      <ellipse
        cx="0"
        cy="20"
        rx="56"
        ry="24"
        fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
        fill-opacity={nightMode ? '0.82' : '0.72'}
        stroke={isDeskWorking ? 'var(--theme-grad-1)' : (nightMode ? '#475569' : 'var(--color-border)')}
        stroke-width={isDeskWorking ? '2' : '1.2'}
      />
      <rect
        x="-30"
        y="-14"
        width="60"
        height="16"
        rx="4"
        fill={nightMode ? '#1e293b' : 'var(--color-surface)'}
        stroke={isDeskWorking ? '#fbbf24' : (nightMode ? '#475569' : 'var(--color-border)')}
        stroke-width={isDeskWorking ? '1.5' : '0.9'}
        opacity="0.95"
      />
      {#if isDeskWorking}
        <ellipse
          cx="0"
          cy="-4"
          rx="36"
          ry="20"
          fill="url(#desk-warm-glow-{gradSuffix})"
          opacity={reducedMotion ? 0.85 : 0.68 + 0.28 * Math.sin(villageTime * 2.1 + pIdx)}
          data-testid="{prefix}desk-glow-{pad.slug}"
        />
        <rect
          x="-20"
          y="-10"
          width="40"
          height="6"
          rx="2.5"
          fill="#fde68a"
          opacity={0.75 * deskFlicker}
        />
      {/if}
      <g transform="translate(-38, 6)" data-village-lamp="true">
        <circle r={isDeskWorking ? 14 : 9} fill="#f59e0b" opacity={(isDeskWorking ? 0.28 : 0.14) * deskFlicker} />
        <rect x="-2.2" y="-4" width="4.4" height="6" rx="1.5" fill="#fef3c7" opacity={0.88 * deskFlicker} />
      </g>
    </g>
  {/each}

  <!-- Village Pathway Stone Toro Lanterns with Gentle Flicker -->
  {#each villageLanterns as lamp, lIdx}
    {@const flick = evaluateLampFlicker(villageTime, lIdx, reducedMotion)}
    <g transform="translate({lamp.x}, {lamp.y}) scale({lamp.size})" data-village-lamp="true">
      <circle r="24" fill="#f59e0b" opacity={(nightMode ? 0.18 : 0.09) * flick} />
      <circle r="11" fill="#fbbf24" opacity={(nightMode ? 0.3 : 0.15) * flick} />
      <path d="M -5 -7 L 5 -7 L 3.5 -10 L -3.5 -10 Z" fill={nightMode ? '#475569' : '#64748b'} />
      <rect x="-3" y="-7" width="6" height="9" rx="2" fill="#fef3c7" stroke="#b45309" stroke-width="0.9" opacity={0.92 * flick} />
      <rect x="-1.6" y="2" width="3.2" height="7" rx="0.8" fill={nightMode ? '#475569' : 'var(--color-border)'} />
    </g>
  {/each}

  <!-- Drifting Ambient Dust & Grass Motes -->
  <g data-testid="{prefix}ambient-particles" pointer-events="none">
    {#each ambientMotes as mote (mote.id)}
      {#if mote.kind === 'grass'}
        <ellipse
          cx={mote.x}
          cy={mote.y}
          rx={mote.radius * 1.65}
          ry={mote.radius * 0.52}
          transform="rotate({mote.rotationDeg} {mote.x} {mote.y})"
          fill={nightMode ? '#6ee7b7' : 'var(--theme-success)'}
          opacity={mote.opacity}
        />
      {:else}
        <circle
          cx={mote.x}
          cy={mote.y}
          r={mote.radius}
          fill={nightMode ? '#fde68a' : 'var(--theme-grad-1)'}
          opacity={mote.opacity}
        />
      {/if}
    {/each}
  </g>
</g>
