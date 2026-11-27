<script lang="ts">
  import { VIEW_W, VIEW_H, CENTER_X, CENTER_Y, VILLAGE_RING, VILLAGE_STATIONS } from './spiderLayout.ts';
  import {
    createAmbientMoteSeeds,
    evaluateAmbientMotes,
    evaluateLampFlicker,
    evaluateTreeSwayDeg
  } from './villageDynamics.ts';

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
    { x: 248, y: 122, s: 1.0 },
    { x: 278, y: 132, s: 0.8 },
    { x: 324, y: 118, s: 0.9 },
    { x: 954, y: 120, s: 0.95 },
    { x: 992, y: 134, s: 0.8 },
    { x: 266, y: 654, s: 1.0 },
    { x: 304, y: 672, s: 0.85 },
    { x: 966, y: 660, s: 0.95 },
    { x: 1004, y: 678, s: 0.78 },
    { x: 174, y: 84, s: 0.82 },
    { x: 1094, y: 86, s: 0.86 }
  ];

  const villageLanterns = [
    { x: CENTER_X - 88, y: CENTER_Y - 16, size: 1.05 },
    { x: CENTER_X + 88, y: CENTER_Y - 16, size: 1.05 },
    { x: CENTER_X - 72, y: CENTER_Y + 62, size: 0.95 },
    { x: CENTER_X + 72, y: CENTER_Y + 62, size: 0.95 },
    { x: 242, y: 112, size: 0.92 },
    { x: 242, y: 664, size: 0.92 },
    { x: 992, y: 112, size: 0.92 },
    { x: 992, y: 664, size: 0.92 }
  ];

  const ambientSeeds = createAmbientMoteSeeds(24);
  const workingSlugSet = $derived(new Set(workingAgentSlugs));
  const ambientMotes = $derived(evaluateAmbientMotes(ambientSeeds, villageTime, reducedMotion));
  const fogDriftX = $derived(reducedMotion ? 0 : Math.sin(villageTime * 0.24) * 22);
  const fogDriftX2 = $derived(reducedMotion ? 0 : Math.cos(villageTime * 0.19) * -18);
  const prefix = $derived(gradSuffix === 'fs' ? 'fullscreen-' : '');
  const sanninWorking = $derived(workingSlugSet.has('sannin'));
</script>

<!-- Illustrated 2D Konoha Village Grounds (theme-adaptive & night mission vector architecture) -->
<g class="village-backdrop" aria-hidden="true">
  {#if nightMode}
    <!-- Oversized full-bleed night terrain so ultrawide or portrait 100vw/100vh never shows bars -->
    <rect
      x="-680"
      y="-420"
      width={VIEW_W + 1360}
      height={VIEW_H + 840}
      fill="url(#village-night-ground-{gradSuffix})"
    />
    <!-- Subtle moonlit starlight flecks along upper night horizon -->
    <g opacity="0.45">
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
    <rect x="0" y="0" width={VIEW_W} height={VIEW_H} rx="14" fill="url(#village-ground-{gradSuffix})" />
  {/if}

  <!-- Hokage Mountain Ridge Silhouette (North Horizon) -->
  <path
    d="M -280 112 L 0 112 L 96 62 L 188 86 L 296 34 L 418 76 L 548 20 L 640 42 L 740 18 L 866 72 L 986 36 L 1110 82 L 1208 54 L 1280 96 L 1560 96 L 1560 148 L -280 148 Z"
    fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
    opacity={nightMode ? '0.82' : '0.34'}
  />
  <path
    d="M -280 126 L 0 126 L 144 82 L 260 104 L 390 66 L 520 96 L 640 58 L 762 94 L 910 64 L 1044 102 L 1164 78 L 1280 116 L 1560 116 L 1560 156 L -280 156 Z"
    fill={nightMode ? '#1e293b' : 'var(--color-border)'}
    opacity={nightMode ? '0.58' : '0.22'}
  />

  <!-- Distant Atmospheric Depth Fog Bands -->
  <g data-testid="{prefix}village-depth-fog" pointer-events="none">
    <rect
      x="-480"
      y="-120"
      width={VIEW_W + 960}
      height="310"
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

  <!-- Stylized Konoha Cedar Pine Clusters with ~1 deg Wind Sway -->
  {#each pineTrees as tree, idx}
    {@const swayDeg = evaluateTreeSwayDeg(villageTime, idx, reducedMotion)}
    <g
      transform="translate({tree.x}, {tree.y + 21 * tree.s}) rotate({swayDeg}) translate(0, {-21 * tree.s}) scale({tree.s})"
      opacity={nightMode ? '0.52' : '0.38'}
      data-village-tree-sway="true"
    >
      <ellipse cx="0" cy="21" rx="14" ry="5" fill="#020617" opacity={nightMode ? '0.45' : '0.18'} />
      <polygon points="0,-24 -14,2 14,2" fill={nightMode ? '#14532d' : 'var(--theme-success)'} opacity={nightMode ? '0.82' : '0.55'} />
      <polygon points="0,-14 -17,12 17,12" fill={nightMode ? '#166534' : 'var(--theme-success)'} opacity={nightMode ? '0.68' : '0.45'} />
      <rect x="-3" y="12" width="6" height="9" rx="1.5" fill={nightMode ? '#334155' : 'var(--color-border)'} />
    </g>
  {/each}

  <!-- Winding Chakra River & Wooden Footbridge (South-West to South-East) -->
  <path
    d="M 210 742 C 340 698, 470 726, 640 714 C 810 702, 920 730, 1040 746"
    fill="none"
    stroke="var(--theme-grad-2)"
    stroke-width="26"
    stroke-linecap="round"
    opacity={nightMode ? '0.18' : '0.12'}
  />
  <path
    d="M 210 742 C 340 698, 470 726, 640 714 C 810 702, 920 730, 1040 746"
    fill="none"
    stroke="var(--theme-grad-1)"
    stroke-width="3"
    stroke-dasharray="10 14"
    opacity={nightMode ? '0.38' : '0.28'}
  />

  <!-- West Village Gate Enclosure (Client Harnesses) -->
  <g transform="translate(36, 78)">
    <rect
      x="0"
      y="0"
      width="200"
      height="624"
      rx="18"
      fill={nightMode ? '#0b1220' : 'var(--color-surface)'}
      fill-opacity={nightMode ? '0.64' : '0.32'}
      stroke={nightMode ? '#334155' : 'var(--color-border)'}
      stroke-width="1.3"
      stroke-dasharray="6 5"
    />
    <g transform="translate(100, -10)">
      <path d="M -52 6 Q 0 -6 52 6 L 48 13 Q 0 3 -48 13 Z" fill="var(--theme-grad-1)" opacity="0.78" />
      <rect x="-36" y="15" width="72" height="5" rx="2" fill="var(--theme-grad-2)" opacity="0.7" />
      <rect x="-28" y="12" width="6" height="16" rx="1.5" fill="var(--theme-grad-1)" opacity="0.65" />
      <rect x="22" y="12" width="6" height="16" rx="1.5" fill="var(--theme-grad-1)" opacity="0.65" />
    </g>
    <text x="100" y="34" text-anchor="middle" font-size="10.5" font-weight="900" letter-spacing="1.8" fill={nightMode ? '#94a3b8' : 'var(--color-text-muted)'}>
      WEST GATE · CLIENTS
    </text>
  </g>

  <!-- East Shinobi Armory Enclosure (MCP Tool Weapons) -->
  <g transform="translate(998, 78)">
    <rect
      x="0"
      y="0"
      width="246"
      height="624"
      rx="18"
      fill={nightMode ? '#0b1220' : 'var(--color-surface)'}
      fill-opacity={nightMode ? '0.64' : '0.32'}
      stroke={nightMode ? '#334155' : 'var(--color-border)'}
      stroke-width="1.3"
      stroke-dasharray="6 5"
    />
    <g transform="translate(123, -10)">
      <path d="M -58 10 Q 0 -8 58 10 L 44 18 L -44 18 Z" fill="var(--theme-grad-3)" opacity="0.75" />
      <rect x="-38" y="18" width="76" height="5" rx="2" fill="var(--theme-grad-4)" opacity="0.65" />
    </g>
    <text x="123" y="34" text-anchor="middle" font-size="10.5" font-weight="900" letter-spacing="1.8" fill={nightMode ? '#94a3b8' : 'var(--color-text-muted)'}>
      SHINOBI ARMORY · TOOLS
    </text>
  </g>

  <!-- Cobblestone Village Roads radiating from Hokage Command Tower -->
  <g stroke={nightMode ? '#334155' : 'var(--color-border)'} stroke-linecap="round" fill="none">
    {#each stationPads as pad}
      <line x1={CENTER_X} y1={CENTER_Y - 8} x2={pad.x} y2={pad.y + 18} stroke-width="14" opacity={nightMode ? '0.26' : '0.16'} />
      <line x1={CENTER_X} y1={CENTER_Y - 8} x2={pad.x} y2={pad.y + 18} stroke-width="1.4" stroke-dasharray="5 7" opacity={nightMode ? '0.52' : '0.46'} />
    {/each}
    <line x1="236" y1={CENTER_Y - 8} x2="998" y2={CENTER_Y - 8} stroke-width="18" opacity={nightMode ? '0.22' : '0.14'} />
  </g>

  <!-- Village Outer Perimeter Courtyard Ring (aligned center-to-center through all 8 outer pads) -->
  <ellipse
    cx={VILLAGE_RING.cx}
    cy={VILLAGE_RING.cy + 20}
    rx={VILLAGE_RING.rx}
    ry={VILLAGE_RING.ry}
    fill="none"
    stroke={nightMode ? '#334155' : 'var(--color-border)'}
    stroke-width="1.5"
    stroke-dasharray="8 8"
    opacity={nightMode ? '0.52' : '0.4'}
  />

  <!-- Central Hokage Command Plaza Courtyard & Soft Desk Shadow -->
  <g transform="translate({CENTER_X}, {CENTER_Y - 8})">
    <ellipse
      cx="0"
      cy="28"
      rx="108"
      ry="56"
      fill="url(#desk-soft-shadow-{gradSuffix})"
      opacity={nightMode ? '0.82' : '0.36'}
    />
    <ellipse cx="0" cy="14" rx="112" ry="88" fill="url(#village-plaza-glow-{gradSuffix})" />
    <ellipse
      cx="0"
      cy="14"
      rx="92"
      ry="68"
      fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
      fill-opacity={nightMode ? '0.84' : '0.52'}
      stroke={activeAgentsCount > 0 ? 'var(--theme-grad-1)' : (nightMode ? '#334155' : 'var(--color-border)')}
      stroke-width={activeAgentsCount > 0 ? '2' : '1.4'}
    />
    <!-- Hokage Command Desk Silhouette with Internal Illumination when Sannin Works -->
    <rect
      x="-40"
      y="-22"
      width="80"
      height="20"
      rx="5"
      fill={nightMode ? '#1e293b' : 'var(--color-surface)'}
      stroke={sanninWorking ? 'var(--theme-grad-1)' : (nightMode ? '#475569' : 'var(--color-border)')}
      stroke-width={sanninWorking ? '1.6' : '1'}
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
    <path d="M -62 -52 Q 0 -76 62 -52 L 50 -44 L -50 -44 Z" fill="var(--theme-grad-1)" opacity="0.48" />
    <path d="M -44 -64 Q 0 -84 44 -64 L 34 -57 L -34 -57 Z" fill="var(--theme-grad-2)" opacity="0.54" />
    <text y="-78" text-anchor="middle" font-size="10.5" font-weight="900" letter-spacing="2" fill={nightMode ? '#7dd3fc' : 'var(--color-primary)'}>
      KONOHA HIDDEN LEAF VILLAGE
    </text>
  </g>

  <!-- Architectural Station Pads with Soft Desk Shadows, Timber Eaves & Internal Working Desk Glow -->
  {#each stationPads as pad, pIdx (pad.slug)}
    {@const isDeskWorking = workingSlugSet.has(pad.slug)}
    {@const deskFlicker = evaluateLampFlicker(villageTime, pIdx + 10, reducedMotion)}
    <g transform="translate({pad.x}, {pad.y})" data-station-pad={pad.slug}>
      <!-- Soft grounded desk shadow -->
      <ellipse
        cx="0"
        cy="27"
        rx="68"
        ry="30"
        fill="url(#desk-soft-shadow-{gradSuffix})"
        opacity={nightMode ? '0.82' : '0.34'}
      />
      <ellipse
        cx="0"
        cy="20"
        rx="56"
        ry="24"
        fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
        fill-opacity={nightMode ? '0.84' : '0.58'}
        stroke={isDeskWorking ? 'var(--theme-grad-1)' : (nightMode ? '#334155' : 'var(--color-border)')}
        stroke-width={isDeskWorking ? '1.8' : '1.2'}
      />
      <!-- Miniature Mission Console Desk inside the station -->
      <rect
        x="-30"
        y="-14"
        width="60"
        height="16"
        rx="4"
        fill={nightMode ? '#1e293b' : 'var(--color-surface)'}
        stroke={isDeskWorking ? '#fbbf24' : (nightMode ? '#475569' : 'var(--color-border)')}
        stroke-width={isDeskWorking ? '1.4' : '0.9'}
        opacity="0.92"
      />
      <!-- Internal desk illumination glow when agent is WORKING -->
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
          opacity={0.72 * deskFlicker}
        />
      {/if}
      <!-- Miniature station desk lamp with subtle flicker -->
      <g transform="translate(-38, 6)" data-village-lamp="true">
        <circle r={isDeskWorking ? 14 : 9} fill="#f59e0b" opacity={(isDeskWorking ? 0.24 : 0.12) * deskFlicker} />
        <rect x="-2.2" y="-4" width="4.4" height="6" rx="1.5" fill="#fef3c7" opacity={0.85 * deskFlicker} />
      </g>
      <path
        d="M -42 -34 Q 0 -52 42 -34 L 33 -28 L -33 -28 Z"
        fill={nightMode ? '#1e293b' : 'var(--color-surface)'}
        stroke={nightMode ? '#475569' : 'var(--color-border)'}
        stroke-width="1"
        opacity="0.82"
      />
      <text y="-40" text-anchor="middle" font-size="8.5" font-weight="800" letter-spacing="0.8" fill={nightMode ? '#cbd5e1' : 'var(--color-text-muted)'} opacity="0.88">
        {pad.zone.toUpperCase()}
      </text>
    </g>
  {/each}

  <!-- Village Pathway Paper Lanterns with Gentle Flicker -->
  {#each villageLanterns as lamp, lIdx}
    {@const flick = evaluateLampFlicker(villageTime, lIdx, reducedMotion)}
    <g transform="translate({lamp.x}, {lamp.y}) scale({lamp.size})" data-village-lamp="true">
      <circle r="22" fill="#f59e0b" opacity={(nightMode ? 0.16 : 0.08) * flick} />
      <circle r="10" fill="#fbbf24" opacity={(nightMode ? 0.28 : 0.14) * flick} />
      <rect x="-3" y="-6" width="6" height="9" rx="2" fill="#fef3c7" stroke="#b45309" stroke-width="0.9" opacity={0.9 * flick} />
      <rect x="-1.2" y="3" width="2.4" height="6" rx="0.8" fill={nightMode ? '#475569' : 'var(--color-border)'} />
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
