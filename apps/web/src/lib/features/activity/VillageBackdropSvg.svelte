<script lang="ts">
  import { VIEW_W, VIEW_H, CENTER_X, CENTER_Y, VILLAGE_STATIONS } from './spiderLayout.ts';

  let {
    gradSuffix = 'main',
    activeAgentsCount = 0
  }: {
    gradSuffix?: string;
    activeAgentsCount?: number;
  } = $props();

  const stationPads = [
    VILLAGE_STATIONS.kage,
    VILLAGE_STATIONS.anbu,
    VILLAGE_STATIONS.jonin,
    VILLAGE_STATIONS.genin,
    VILLAGE_STATIONS.chunin,
    VILLAGE_STATIONS.akatsuki,
    VILLAGE_STATIONS['tokubetsu-jonin']
  ];
</script>

<!-- Illustrated 2D Konoha Village Grounds (theme-adaptive vector architecture) -->
<g class="village-backdrop" aria-hidden="true">
  <!-- Village terrain base -->
  <rect x="0" y="0" width={VIEW_W} height={VIEW_H} rx="14" fill="url(#village-ground-{gradSuffix})" />

  <!-- Hokage Mountain Ridge Silhouette (North Horizon) -->
  <path
    d="M 0 112 L 96 62 L 188 86 L 296 34 L 418 76 L 548 20 L 640 42 L 740 18 L 866 72 L 986 36 L 1110 82 L 1208 54 L 1280 96 L 1280 132 L 0 132 Z"
    fill="var(--color-surface)"
    opacity="0.34"
  />
  <path
    d="M 0 126 L 144 82 L 260 104 L 390 66 L 520 96 L 640 58 L 762 94 L 910 64 L 1044 102 L 1164 78 L 1280 116 L 1280 144 L 0 144 Z"
    fill="var(--color-border)"
    opacity="0.22"
  />

  <!-- Stylized Konoha Cedar Pine Clusters framing the village -->
  {#each [
    { x: 248, y: 122, s: 1.0 },
    { x: 278, y: 132, s: 0.8 },
    { x: 324, y: 118, s: 0.9 },
    { x: 954, y: 120, s: 0.95 },
    { x: 992, y: 134, s: 0.8 },
    { x: 266, y: 654, s: 1.0 },
    { x: 304, y: 672, s: 0.85 },
    { x: 966, y: 660, s: 0.95 },
    { x: 1004, y: 678, s: 0.78 }
  ] as tree}
    <g transform="translate({tree.x}, {tree.y}) scale({tree.s})" opacity="0.38">
      <polygon points="0,-24 -14,2 14,2" fill="var(--theme-success)" opacity="0.55" />
      <polygon points="0,-14 -17,12 17,12" fill="var(--theme-success)" opacity="0.45" />
      <rect x="-3" y="12" width="6" height="9" rx="1.5" fill="var(--color-border)" />
    </g>
  {/each}

  <!-- Winding Chakra River & Wooden Footbridge (South-West to South-East) -->
  <path
    d="M 210 738 C 340 676, 470 712, 640 692 C 810 672, 920 718, 1040 744"
    fill="none"
    stroke="var(--theme-grad-2)"
    stroke-width="26"
    stroke-linecap="round"
    opacity="0.12"
  />
  <path
    d="M 210 738 C 340 676, 470 712, 640 692 C 810 672, 920 718, 1040 744"
    fill="none"
    stroke="var(--theme-grad-1)"
    stroke-width="3"
    stroke-dasharray="10 14"
    opacity="0.28"
  />

  <!-- West Village Gate Enclosure (Client Harnesses) -->
  <g transform="translate(36, 78)">
    <rect
      x="0"
      y="0"
      width="200"
      height="624"
      rx="18"
      fill="var(--color-surface)"
      fill-opacity="0.32"
      stroke="var(--color-border)"
      stroke-width="1.3"
      stroke-dasharray="6 5"
    />
    <!-- Traditional Torii Gate Silhouette at Top -->
    <g transform="translate(100, -10)">
      <path d="M -52 6 Q 0 -6 52 6 L 48 13 Q 0 3 -48 13 Z" fill="var(--theme-grad-1)" opacity="0.72" />
      <rect x="-36" y="15" width="72" height="5" rx="2" fill="var(--theme-grad-2)" opacity="0.65" />
      <rect x="-28" y="12" width="6" height="16" rx="1.5" fill="var(--theme-grad-1)" opacity="0.6" />
      <rect x="22" y="12" width="6" height="16" rx="1.5" fill="var(--theme-grad-1)" opacity="0.6" />
    </g>
    <text x="100" y="34" text-anchor="middle" font-size="10.5" font-weight="900" letter-spacing="1.8" fill="var(--color-text-muted)">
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
      fill="var(--color-surface)"
      fill-opacity="0.32"
      stroke="var(--color-border)"
      stroke-width="1.3"
      stroke-dasharray="6 5"
    />
    <!-- Pagoda Roof Accent -->
    <g transform="translate(123, -10)">
      <path d="M -58 10 Q 0 -8 58 10 L 44 18 L -44 18 Z" fill="var(--theme-grad-3)" opacity="0.68" />
      <rect x="-38" y="18" width="76" height="5" rx="2" fill="var(--theme-grad-4)" opacity="0.58" />
    </g>
    <text x="123" y="34" text-anchor="middle" font-size="10.5" font-weight="900" letter-spacing="1.8" fill="var(--color-text-muted)">
      SHINOBI ARMORY · TOOLS
    </text>
  </g>

  <!-- Cobblestone Village Roads radiating from Hokage Command Tower -->
  <g stroke="var(--color-border)" stroke-linecap="round" fill="none">
    {#each stationPads as pad}
      <line x1={CENTER_X} y1={CENTER_Y - 8} x2={pad.x} y2={pad.y} stroke-width="14" opacity="0.16" />
      <line x1={CENTER_X} y1={CENTER_Y - 8} x2={pad.x} y2={pad.y} stroke-width="1.4" stroke-dasharray="5 7" opacity="0.46" />
    {/each}
    <!-- Main East-West Village Avenue -->
    <line x1="236" y1={CENTER_Y - 8} x2="998" y2={CENTER_Y - 8} stroke-width="18" opacity="0.14" />
  </g>

  <!-- Village Outer Perimeter Courtyard Ring -->
  <ellipse
    cx={CENTER_X}
    cy={CENTER_Y + 8}
    rx="292"
    ry="258"
    fill="none"
    stroke="var(--color-border)"
    stroke-width="1.5"
    stroke-dasharray="8 8"
    opacity="0.4"
  />

  <!-- Central Hokage Command Plaza Courtyard -->
  <g transform="translate({CENTER_X}, {CENTER_Y - 8})">
    <ellipse cx="0" cy="14" rx="108" ry="86" fill="url(#village-plaza-glow-{gradSuffix})" />
    <ellipse
      cx="0"
      cy="14"
      rx="92"
      ry="68"
      fill="var(--color-surface)"
      fill-opacity="0.52"
      stroke={activeAgentsCount > 0 ? 'var(--theme-grad-1)' : 'var(--color-border)'}
      stroke-width={activeAgentsCount > 0 ? '2' : '1.4'}
    />
    <!-- Pagoda Shrine Roof behind Sannin -->
    <path d="M -62 -52 Q 0 -76 62 -52 L 50 -44 L -50 -44 Z" fill="var(--theme-grad-1)" opacity="0.45" />
    <path d="M -44 -64 Q 0 -84 44 -64 L 34 -57 L -34 -57 Z" fill="var(--theme-grad-2)" opacity="0.5" />
    <text y="-78" text-anchor="middle" font-size="10.5" font-weight="900" letter-spacing="2" fill="var(--color-primary)">
      KONOHA HIDDEN LEAF VILLAGE
    </text>
  </g>

  <!-- Architectural Station Pads with Timber Pagoda Roof Silhouettes -->
  {#each stationPads as pad (pad.slug)}
    <g transform="translate({pad.x}, {pad.y})">
      <ellipse
        cx="0"
        cy="20"
        rx="56"
        ry="24"
        fill="var(--color-surface)"
        fill-opacity="0.58"
        stroke="var(--color-border)"
        stroke-width="1.2"
      />
      <!-- Traditional curved eaves silhouette behind each station -->
      <path
        d="M -42 -34 Q 0 -52 42 -34 L 33 -28 L -33 -28 Z"
        fill="var(--color-surface)"
        stroke="var(--color-border)"
        stroke-width="1"
        opacity="0.72"
      />
      <text y="-40" text-anchor="middle" font-size="8.5" font-weight="800" letter-spacing="0.8" fill="var(--color-text-muted)" opacity="0.86">
        {pad.zone.toUpperCase()}
      </text>
    </g>
  {/each}
</g>
