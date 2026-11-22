<script lang="ts">
  import { VIEW_W, VIEW_H, CENTER_X, CENTER_Y, nodeTone } from './spiderLayout.ts';

  let {
    isModal = false,
    visibleNodes = [],
    visibleEdges = [],
    spiderLegs = [],
    selectedNodeId = 'agent:sannin',
    reducedMotion = false,
    zoomLevel = 1,
    panX = 0,
    panY = 0,
    isPanning = false,
    spiderXVal = CENTER_X as number,
    spiderYVal = CENTER_Y as number,
    spiderScaleVal = 1,
    spiderFlipAngleVal = 0,
    onWheel = (() => {}) as (e: any) => void,
    onPointerDown = (() => {}) as (e: any) => void,
    onPointerMove = (() => {}) as (e: any) => void,
    onPointerUp = (() => {}) as (e: any) => void,
    onSelectNode = (() => {}) as (node: any) => void,
    onTriggerSpiderFlip = (() => {}) as (e?: any) => void
  }: Record<string, any> = $props();
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<svg
  viewBox="0 0 {VIEW_W} {VIEW_H}"
  class="w-full {isModal ? 'h-full min-h-[480px]' : 'h-[560px]'} block {isPanning ? 'cursor-grabbing' : 'cursor-grab'}"
  role="application"
  aria-label="Interactive Konoha Agent Activity Spider Network"
  data-testid={isModal ? 'agent-activity-spider-svg-fullscreen' : 'agent-activity-spider-svg'}
  onwheel={onWheel}
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointerleave={onPointerUp}
>
  <defs>
    <radialGradient id="spider-core-glow-{isModal ? 'fs' : 'main'}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="var(--theme-grad-1)" stop-opacity="0.55" />
      <stop offset="55%" stop-color="var(--theme-grad-2)" stop-opacity="0.22" />
      <stop offset="100%" stop-color="var(--theme-grad-4)" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="spider-leg-gradient-{isModal ? 'fs' : 'main'}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="var(--theme-grad-1)" />
      <stop offset="50%" stop-color="var(--theme-grad-2)" />
      <stop offset="100%" stop-color="var(--theme-grad-3)" />
    </linearGradient>
    <linearGradient id="spider-body-gradient-{isModal ? 'fs' : 'main'}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="var(--theme-grad-1)" />
      <stop offset="50%" stop-color="var(--theme-grad-2)" />
      <stop offset="100%" stop-color="var(--theme-grad-4)" />
    </linearGradient>
  </defs>

  <g transform="translate({panX}, {panY}) translate({CENTER_X}, {CENTER_Y}) scale({zoomLevel}) translate({-CENTER_X}, {-CENTER_Y})">
    {#each [110, 175, 260, 360, 445] as radius, rIdx}
      <ellipse cx={CENTER_X} cy={CENTER_Y} rx={radius} ry={radius * 0.66} fill="none" stroke="var(--color-border)" stroke-width={rIdx === 1 ? '1.3' : '0.8'} stroke-dasharray={rIdx % 2 === 0 ? '4 6' : 'none'} opacity="0.48" />
    {/each}

    <text x="155" y="54" font-size="11" font-weight="800" fill="var(--color-text-muted)" letter-spacing="2">CLIENT HARNESSES (8)</text>
    <text x={CENTER_X} y="54" text-anchor="middle" font-size="11" font-weight="800" fill="var(--color-primary)" letter-spacing="2">NINJA ORCHESTRATION RING</text>
    <text x="1045" y="54" text-anchor="end" font-size="11" font-weight="800" fill="var(--color-text-muted)" letter-spacing="2">MCP TOOLS</text>

    {#each visibleEdges as edge (edge.id)}
      <g>
        <line x1={edge.x1} y1={edge.y1} x2={edge.x2} y2={edge.y2} stroke={edge.active ? 'var(--theme-grad-2)' : 'var(--color-border)'} stroke-width={edge.active ? '2.2' : '1.1'} stroke-opacity={edge.active ? '0.82' : '0.38'} stroke-dasharray={edge.active ? '6 4' : 'none'} />
        {#if edge.active && !reducedMotion}
          <circle r="3.5" fill="var(--theme-grad-1)">
            <animateMotion dur="2.1s" repeatCount="indefinite" path="M {edge.x1} {edge.y1} L {edge.x2} {edge.y2}" />
          </circle>
        {/if}
      </g>
    {/each}

    {#each spiderLegs as leg (leg.id)}
      <g>
        <path d={leg.filamentPath} fill="none" stroke={leg.active ? 'var(--theme-grad-2)' : 'var(--color-border)'} stroke-width={leg.active ? '1.2' : '0.75'} stroke-dasharray="3 4" opacity={leg.active ? '0.75' : '0.4'} />
        <path d={leg.path} fill="none" stroke="url(#spider-leg-gradient-{isModal ? 'fs' : 'main'})" stroke-width={leg.active ? '3.1' : '2.2'} stroke-linecap="round" opacity={leg.active ? '0.96' : '0.72'} />
        <circle cx={leg.footX} cy={leg.footY} r={leg.active ? '3.6' : '2.5'} fill={leg.active ? 'var(--theme-grad-1)' : 'var(--color-surface)'} stroke="var(--theme-grad-2)" stroke-width="1.5" />
      </g>
    {/each}

    {#each visibleNodes as node (node.id)}
      {@const isSelected = selectedNodeId === node.id}
      {@const tone = nodeTone(node)}
      {@const nodeRadius = node.id === 'agent:sannin' ? 30 : (node.type === 'agent' ? 23 : 19)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <g
        transform="translate({node.x}, {node.y})"
        class="cursor-pointer"
        role="button"
        tabindex="0"
        aria-label="{node.type} node {node.label} ({node.status})"
        data-testid="{isModal ? 'fullscreen-' : ''}activity-node-{node.id}"
        onclick={(e) => onSelectNode(node, e)}
      >
        {#if node.active || isSelected}
          <circle r={nodeRadius + 8} fill="none" stroke={tone} stroke-width={isSelected ? '2.5' : '1.4'} stroke-dasharray={isSelected ? 'none' : '4 3'} opacity="0.78" />
        {/if}
        <circle r={nodeRadius} fill="var(--color-surface)" stroke={tone} stroke-width={node.active || isSelected ? '2.8' : '1.8'} />
        <circle r={nodeRadius - 5} fill={tone} fill-opacity={node.active ? '0.2' : '0.08'} />
        <text y="4" text-anchor="middle" font-size={node.id === 'agent:sannin' ? '11' : '10'} font-weight="900" font-family="monospace" fill="var(--color-text)">
          {node.type === 'agent' ? node.key.slice(0, 3).toUpperCase() : (node.type === 'client' ? 'CLI' : 'MCP')}
        </text>
        <g transform="translate(0, {nodeRadius + 15})">
          <rect x="-54" y="-10" width="108" height="18" rx="4" fill="var(--color-surface)" stroke="var(--color-border)" stroke-width="1" opacity="0.94" />
          <text y="2" text-anchor="middle" font-size="10" font-weight="800" fill="var(--color-text)">
            {node.label.length > 15 ? `${node.label.slice(0, 14)}…` : node.label}
          </text>
        </g>
      </g>
    {/each}

    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <g
      transform="translate({spiderXVal}, {spiderYVal}) scale({spiderScaleVal}) rotate({spiderFlipAngleVal})"
      class="cursor-pointer"
      role="button"
      tabindex="0"
      aria-label="Konoha Execution Spider — Click to flip 180 degrees"
      data-testid={isModal ? 'fullscreen-interactive-spider-core' : 'interactive-spider-core'}
      onclick={onTriggerSpiderFlip}
    >
      <circle r="48" fill="url(#spider-core-glow-{isModal ? 'fs' : 'main'})" />
      <circle r="28" fill="none" stroke="url(#spider-body-gradient-{isModal ? 'fs' : 'main'})" stroke-width="2" stroke-dasharray="5 4" />
      <ellipse cx="0" cy="12" rx="13" ry="16" fill="url(#spider-body-gradient-{isModal ? 'fs' : 'main'})" stroke="var(--color-surface)" stroke-width="2" />
      <circle cx="0" cy="-7" r="10" fill="var(--color-surface)" stroke="var(--theme-grad-1)" stroke-width="2.5" />
      <circle cx="-4" cy="-10" r="2.1" fill="var(--theme-grad-1)" />
      <circle cx="4" cy="-10" r="2.1" fill="var(--theme-grad-1)" />
      <circle cx="-2" cy="-13" r="1.4" fill="var(--theme-grad-2)" />
      <circle cx="2" cy="-13" r="1.4" fill="var(--theme-grad-2)" />
      <path d="M -5 12 L 0 5 L 5 12 L 0 19 Z" fill="var(--color-surface)" opacity="0.9" />
    </g>
  </g>
</svg>
