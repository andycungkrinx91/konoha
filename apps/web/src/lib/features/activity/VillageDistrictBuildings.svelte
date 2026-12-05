<script lang="ts">
  import { CENTER_X, CENTER_Y, VILLAGE_STATIONS } from './spiderLayout.ts';

  let {
    nightMode = false,
    gradSuffix = 'main',
    workingAgentSlugs = [],
    villageTime = 0,
    reducedMotion = false
  }: {
    nightMode?: boolean;
    gradSuffix?: string;
    workingAgentSlugs?: string[];
    villageTime?: number;
    reducedMotion?: boolean;
  } = $props();

  const workingSet = $derived(new Set(workingAgentSlugs));
  const rippleScale = $derived(reducedMotion ? 1 : 0.88 + 0.14 * Math.sin(villageTime * 1.45));
  const timberDark = $derived(nightMode ? '#3f2e24' : '#6d4c3d');
  const timberMid = $derived(nightMode ? '#5c4033' : '#8b5e4b');
  const roofSlate = $derived(nightMode ? '#1e293b' : '#475569');
  const roofGreen = $derived(nightMode ? '#14532d' : '#1e6845');
  const roofCrimson = $derived(nightMode ? '#991b1b' : '#b91c1c');
  const roofTeal = $derived(nightMode ? '#0f766e' : '#0d9488');
  const roofIndigo = $derived(nightMode ? '#312e81' : '#4338ca');
  const tatamiFill = $derived(nightMode ? '#292524' : '#e7ddc3');
  const shojiFill = $derived(nightMode ? '#fde68a' : '#fef3c7');
</script>

<!-- Handcrafted 2D Konohagakure Dojo-Office Architecture behind each division -->
<g class="konoha-2d-districts" pointer-events="none" aria-hidden="true">
  <!-- Sculpted 5-Face Hokage Monument Cliff along North Horizon -->
  <g transform="translate({CENTER_X}, 82)">
    <path
      d="M -310 38 L -275 -26 L -190 -42 L -85 -50 L 0 -54 L 85 -50 L 190 -42 L 275 -26 L 310 38 Z"
      fill={nightMode ? '#273142' : '#94a3b8'}
      stroke={nightMode ? '#475569' : '#64748b'}
      stroke-width="1.3"
      opacity={nightMode ? '0.9' : '0.45'}
    />
    <path
      d="M -292 38 L -260 -12 L -176 -26 L 0 -36 L 176 -26 L 260 -12 L 292 38 Z"
      fill={nightMode ? '#1e293b' : '#cbd5e1'}
      opacity={nightMode ? '0.88' : '0.42'}
    />
    <!-- 5 Carved Hokage Monument Relief Niches -->
    {#each [-150, -75, 0, 75, 150] as hx, idx}
      <g transform="translate({hx}, {-16 + (idx === 2 ? -5 : 0)})">
        <rect x="-22" y="-12" width="44" height="34" rx="8" fill={nightMode ? '#334155' : '#94a3b8'} opacity="0.65" />
        <ellipse cx="0" cy="-1" rx="11" ry="11" fill={nightMode ? '#475569' : '#cbd5e1'} opacity="0.72" />
        <path d="M -14 14 Q 0 8 14 14 L 16 22 L -16 22 Z" fill={nightMode ? '#3f4d63' : '#94a3b8'} opacity="0.78" />
      </g>
    {/each}
  </g>

  <!-- West Timber Colonnade Gatehouse (Client Harnesses) -->
  <g transform="translate(36, 78)">
    <rect
      x="0"
      y="0"
      width="200"
      height="624"
      rx="18"
      fill={nightMode ? '#0d1526' : 'var(--color-surface)'}
      fill-opacity={nightMode ? '0.72' : '0.52'}
      stroke={nightMode ? '#334155' : 'var(--color-border)'}
      stroke-width="1.5"
    />
    <!-- Stone courtyard paving strip -->
    <rect x="14" y="42" width="172" height="568" rx="12" fill={nightMode ? '#131d33' : 'var(--color-bg)'} opacity="0.55" />
    <!-- Gatehouse Roof Eaves -->
    <g transform="translate(100, 0)">
      <path d="M -86 12 Q 0 -18 86 12 L 74 20 Q 0 -2 -74 20 Z" fill={roofGreen} stroke={timberDark} stroke-width="1.2" />
      <rect x="-74" y="18" width="148" height="19" rx="4" fill={nightMode ? '#1e293b' : '#f1f5f9'} stroke={timberMid} stroke-width="1.1" />
      <rect x="-66" y="4" width="6" height="18" rx="1.5" fill={timberMid} />
      <rect x="60" y="4" width="6" height="18" rx="1.5" fill={timberMid} />
      <text y="31" text-anchor="middle" font-size="9" font-weight="900" letter-spacing="1.4" fill={nightMode ? '#e2e8f0' : '#0f172a'}>
        WEST GATE · CLIENTS
      </text>
    </g>
  </g>

  <!-- East Shinobi Armory Pavilion (MCP Tools) -->
  <g transform="translate(998, 78)">
    <rect
      x="0"
      y="0"
      width="246"
      height="624"
      rx="18"
      fill={nightMode ? '#0d1526' : 'var(--color-surface)'}
      fill-opacity={nightMode ? '0.72' : '0.52'}
      stroke={nightMode ? '#334155' : 'var(--color-border)'}
      stroke-width="1.5"
    />
    <rect x="14" y="42" width="218" height="568" rx="12" fill={nightMode ? '#131d33' : 'var(--color-bg)'} opacity="0.55" />
    <!-- Armory Cedar Double-Gable Eaves -->
    <g transform="translate(123, 0)">
      <path d="M -96 12 Q 0 -20 96 12 L 82 20 Q 0 -4 -82 20 Z" fill={roofIndigo} stroke={timberDark} stroke-width="1.2" />
      <rect x="-86" y="18" width="172" height="19" rx="4" fill={nightMode ? '#1e293b' : '#f1f5f9'} stroke={timberMid} stroke-width="1.1" />
      <text y="31" text-anchor="middle" font-size="9" font-weight="900" letter-spacing="1.3" fill={nightMode ? '#e2e8f0' : '#0f172a'}>
        SHINOBI ARMORY · TOOLS
      </text>
    </g>
  </g>

  <!-- Central Plaza Hokage Command Mansion & Tatami Dojo (Sannin) -->
  <g transform="translate({CENTER_X}, {CENTER_Y - 8})">
    <!-- Woven Circular Tatami Courtyard Deck -->
    <ellipse cx="0" cy="18" rx="108" ry="76" fill={tatamiFill} fill-opacity={nightMode ? '0.52' : '0.35'} stroke={timberMid} stroke-width="1.6" />
    <ellipse cx="0" cy="18" rx="92" ry="62" fill={nightMode ? '#11192c' : 'var(--color-surface)'} fill-opacity={nightMode ? '0.9' : '0.78'} stroke="var(--theme-grad-1)" stroke-width="1.4" stroke-opacity="0.45" />
    <!-- Two-Tier Hokage Mansion Facade cleanly perched above Sannin -->
    <g transform="translate(0, -56) scale(0.82)">
      <rect x="-54" y="-12" width="108" height="30" rx="4" fill={nightMode ? '#172033' : '#f8fafc'} stroke={timberMid} stroke-width="1.4" />
      <!-- Shoji Lattice Windows glowing softly -->
      <rect x="-42" y="-6" width="22" height="16" rx="2" fill={shojiFill} opacity={workingSet.has('sannin') ? '0.88' : '0.38'} />
      <rect x="-11" y="-6" width="22" height="16" rx="2" fill={shojiFill} opacity={workingSet.has('sannin') ? '0.88' : '0.38'} />
      <rect x="20" y="-6" width="22" height="16" rx="2" fill={shojiFill} opacity={workingSet.has('sannin') ? '0.88' : '0.38'} />
      <!-- Crimson Pagoda Eaves -->
      <path d="M -72 -8 Q 0 -30 72 -8 L 62 -1 L -62 -1 Z" fill={roofCrimson} stroke={timberDark} stroke-width="1.3" />
      <path d="M -52 -24 Q 0 -44 52 -24 L 42 -17 L -42 -17 Z" fill={roofCrimson} stroke={timberDark} stroke-width="1.2" />
      <circle cx="0" cy="-35" r="4.5" fill="#fbbf24" />
    </g>
    <!-- Hokage War Table & Dual Command Monitors -->
    <ellipse cx="0" cy="8" rx="44" ry="18" fill={nightMode ? '#1e293b' : '#e2e8f0'} stroke={timberMid} stroke-width="1.4" />
    <ellipse cx="0" cy="6" rx="28" ry="10" fill={workingSet.has('sannin') ? '#38bdf8' : 'var(--theme-grad-1)'} opacity={workingSet.has('sannin') ? '0.55' : '0.22'} />
    <text y="-98" text-anchor="middle" font-size="10.5" font-weight="900" letter-spacing="2" fill={nightMode ? '#7dd3fc' : '#0369a1'}>
      KONOHA HIDDEN LEAF VILLAGE
    </text>
  </g>

  <!-- Kage Council Spire Flanking Lantern Pillars (North Terrace, sprite-clear) -->
  <g transform="translate({VILLAGE_STATIONS.kage.x}, {VILLAGE_STATIONS.kage.y})">
    <g transform="translate(-64, -8) scale(0.75)">
      <rect x="-12" y="-22" width="24" height="32" rx="3" fill={nightMode ? '#172033' : '#f1f5f9'} stroke={timberMid} stroke-width="1.2" />
      <rect x="-6" y="-16" width="12" height="16" rx="2" fill={shojiFill} opacity="0.58" />
      <path d="M -18 -22 Q 0 -34 18 -22 Z" fill={roofSlate} stroke={timberDark} stroke-width="1.1" />
    </g>
    <g transform="translate(64, -8) scale(0.75)">
      <rect x="-12" y="-22" width="24" height="32" rx="3" fill={nightMode ? '#172033' : '#f1f5f9'} stroke={timberMid} stroke-width="1.2" />
      <rect x="-6" y="-16" width="12" height="16" rx="2" fill={shojiFill} opacity="0.58" />
      <path d="M -18 -22 Q 0 -34 18 -22 Z" fill={roofSlate} stroke={timberDark} stroke-width="1.1" />
    </g>
  </g>

  <!-- ANBU Shadow Barracks (Offset Upper-Left of Pad so ANBU stands clear) -->
  <g transform="translate({VILLAGE_STATIONS.anbu.x}, {VILLAGE_STATIONS.anbu.y})">
    <g transform="translate(-64, -22) scale(0.68)">
      <rect x="-40" y="-28" width="80" height="28" rx="4" fill={nightMode ? '#0f172a' : '#e2e8f0'} stroke="#475569" stroke-width="1.2" />
      <line x1="-26" y1="-24" x2="-26" y2="-4" stroke={shojiFill} stroke-width="2" opacity="0.45" />
      <line x1="26" y1="-24" x2="26" y2="-4" stroke={shojiFill} stroke-width="2" opacity="0.45" />
      <path d="M -50 -26 Q 0 -48 50 -26 L 40 -18 L -40 -18 Z" fill={roofIndigo} stroke="#1e1b4b" stroke-width="1.2" />
    </g>
  </g>

  <!-- Craft & Motion Dojo Studio (Jonin - Offset Upper-Right + Sakura Bough) -->
  <g transform="translate({VILLAGE_STATIONS.jonin.x}, {VILLAGE_STATIONS.jonin.y})">
    <g transform="translate(66, -22) scale(0.68)">
      <rect x="-40" y="-28" width="80" height="28" rx="4" fill={nightMode ? '#1e293b' : '#fef3c7'} stroke={timberMid} stroke-width="1.2" />
      <rect x="-22" y="-24" width="44" height="15" rx="2" fill={shojiFill} opacity="0.58" />
      <path d="M -50 -26 Q 0 -48 50 -26 L 40 -18 L -40 -18 Z" fill={roofCrimson} stroke={timberDark} stroke-width="1.2" />
      <circle cx="38" cy="-22" r="10" fill="#f9a8d4" opacity="0.72" />
      <circle cx="46" cy="-14" r="8" fill="#fbcfe8" opacity="0.76" />
    </g>
  </g>

  <!-- Scout Training Grounds & Shuriken Target Post (Genin - Flanking Pad) -->
  <g transform="translate({VILLAGE_STATIONS.genin.x}, {VILLAGE_STATIONS.genin.y})">
    <ellipse cx="0" cy="18" rx="64" ry="28" fill={tatamiFill} fill-opacity={nightMode ? '0.45' : '0.42'} stroke={timberMid} stroke-width="1.2" />
    <g transform="translate(-66, -24) scale(0.62)">
      <path d="M -46 -18 Q 0 -38 46 -18 L 36 -10 L -36 -10 Z" fill={timberMid} stroke={timberDark} stroke-width="1.2" />
    </g>
    <!-- Wooden Kunai/Shuriken Practice Target Post clear of sprite -->
    <g transform="translate(-72, 2)">
      <rect x="-2" y="-12" width="4" height="24" rx="1" fill={timberMid} />
      <circle cx="0" cy="-14" r="9" fill="#f8fafc" stroke={roofCrimson} stroke-width="2" />
      <circle cx="0" cy="-14" r="4" fill={roofCrimson} />
    </g>
  </g>

  <!-- Intel Courtyard: Scroll Archive & Luminous Turquoise Zen Koi Pond (Chunin) -->
  <g transform="translate({VILLAGE_STATIONS.chunin.x}, {VILLAGE_STATIONS.chunin.y})">
    <g transform="translate(66, -24) scale(0.64)">
      <rect x="-38" y="-28" width="76" height="26" rx="4" fill={nightMode ? '#132032' : '#f1f5f9'} stroke={timberMid} stroke-width="1.2" />
      <path d="M -48 -26 Q 0 -48 48 -26 L 38 -18 L -38 -18 Z" fill={roofTeal} stroke={timberDark} stroke-width="1.2" />
    </g>
    <!-- Turquoise Zen Koi Pond clear to the right of Chunin -->
    <g transform="translate(76, 16)">
      <ellipse cx="0" cy="0" rx="26" ry="14" fill={nightMode ? '#0f766e' : '#5eead4'} fill-opacity="0.48" stroke="#2dd4bf" stroke-width="1.2" />
      <ellipse cx="0" cy="0" rx={13 * rippleScale} ry={6.5 * rippleScale} fill="none" stroke="#99f6e4" stroke-width="1" opacity="0.58" />
      <circle cx="-10" cy="-3" r="3.2" fill="#34d399" opacity="0.78" />
      <ellipse cx="8" cy="3" rx="4.2" ry="1.9" fill="#fb923c" opacity="0.92" />
    </g>
  </g>

  <!-- Barrier Watchtower & Wide Konoha Twin-Pillar Torii Gate framing Akatsuki -->
  <g transform="translate({VILLAGE_STATIONS.akatsuki.x}, {VILLAGE_STATIONS.akatsuki.y})">
    <rect x="-72" y="-44" width="12" height="44" rx="2" fill={nightMode ? '#1e293b' : '#cbd5e1'} stroke={timberMid} stroke-width="1.1" />
    <rect x="60" y="-44" width="12" height="44" rx="2" fill={nightMode ? '#1e293b' : '#cbd5e1'} stroke={timberMid} stroke-width="1.1" />
    <path d="M -78 -44 Q -66 -56 -54 -44 Z" fill={roofGreen} />
    <path d="M 54 -44 Q 66 -56 78 -44 Z" fill={roofGreen} />
    <path d="M -74 -56 Q 0 -66 74 -56 L 70 -50 Q 0 -59 -70 -50 Z" fill={roofCrimson} />
    <circle cx="-66" cy="8" r="4.5" fill="#fb923c" opacity="0.82" />
    <circle cx="66" cy="8" r="4.5" fill="#fb923c" opacity="0.82" />
  </g>

  <!-- Archive Library Hall (Tokubetsu-Jonin - Offset Upper-Right) -->
  <g transform="translate({VILLAGE_STATIONS['tokubetsu-jonin'].x}, {VILLAGE_STATIONS['tokubetsu-jonin'].y})">
    <g transform="translate(66, -22) scale(0.66)">
      <rect x="-40" y="-28" width="80" height="28" rx="4" fill={nightMode ? '#221a16' : '#fef3c7'} stroke={timberMid} stroke-width="1.2" />
      <line x1="-26" y1="-18" x2="26" y2="-18" stroke="#fbbf24" stroke-width="1.8" opacity="0.55" />
      <line x1="-26" y1="-11" x2="26" y2="-11" stroke="#fbbf24" stroke-width="1.8" opacity="0.45" />
      <path d="M -50 -26 Q 0 -46 50 -26 L 40 -18 L -40 -18 Z" fill={timberMid} stroke={timberDark} stroke-width="1.2" />
    </g>
  </g>

  <!-- Illusion Atelier Sakura Terrace (Yamanaka - Framing Blossom Clusters) -->
  <g transform="translate({VILLAGE_STATIONS.yamanaka.x}, {VILLAGE_STATIONS.yamanaka.y})">
    <ellipse cx="0" cy="18" rx="64" ry="26" fill={nightMode ? '#1e1b4b' : '#fce7f3'} fill-opacity={nightMode ? '0.42' : '0.46'} stroke="#f472b6" stroke-width="1.2" stroke-opacity="0.55" />
    <circle cx="-68" cy="-12" r="11" fill="#f9a8d4" opacity="0.72" />
    <circle cx="-58" cy="-22" r="8" fill="#fbcfe8" opacity="0.74" />
    <circle cx="68" cy="-12" r="10" fill="#f9a8d4" opacity="0.72" />
    <circle cx="58" cy="-22" r="8" fill="#fbcfe8" opacity="0.74" />
  </g>

  <!-- Winding Konoha Southern River & Arched Vermilion Footbridge -->
  <g class="konoha-southern-river">
    <path
      d="M 190 744 C 330 694, 480 732, 640 714 C 800 696, 945 734, 1086 746"
      fill="none"
      stroke={nightMode ? '#0e7490' : '#0284c7'}
      stroke-width="32"
      stroke-linecap="round"
      opacity={nightMode ? '0.32' : '0.2'}
    />
    <path
      d="M 190 744 C 330 694, 480 732, 640 714 C 800 696, 945 734, 1086 746"
      fill="none"
      stroke="url(#chakra-conduit-{gradSuffix})"
      stroke-width="2.2"
      stroke-dasharray="14 18"
      opacity={nightMode ? '0.45' : '0.34'}
    />
    <!-- Arched Wooden Footbridge across the river -->
    <g transform="translate({CENTER_X}, 714)">
      <path d="M -38 8 Q 0 -10 38 8 L 34 15 Q 0 -2 -34 15 Z" fill={timberMid} stroke={timberDark} stroke-width="1.2" />
      <path d="M -40 2 Q 0 -16 40 2" fill="none" stroke={roofCrimson} stroke-width="2.6" stroke-linecap="round" />
      <rect x="-32" y="-3" width="4" height="10" rx="1" fill={roofCrimson} />
      <rect x="28" y="-3" width="4" height="10" rx="1" fill={roofCrimson} />
    </g>
  </g>
</g>
