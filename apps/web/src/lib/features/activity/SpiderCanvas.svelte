<script lang="ts">
  import { getNinjaBySlug } from '#lib/shared/ui/ninjaRoster.ts';
  import { evaluateNinjaKinematics, resolveNinjaPoseUrl } from '#lib/shared/ui/ninjaKinematics.ts';
  import {
    VIEW_W,
    VIEW_H,
    CENTER_X,
    CENTER_Y,
    nodeTone,
    isNodeWorking,
    classifyToolWeapon,
    clientLogoHref
  } from './spiderLayout.ts';
  import VillageBackdropSvg from './VillageBackdropSvg.svelte';
  import WeaponIconSvg from './WeaponIconSvg.svelte';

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
    spiderFlipped = false,
    villageTime = 0,
    villageMotionMode = 'auto',
    spiderScaleVal = 1,
    spiderFlipAngleVal = 0,
    onWheel = (() => {}) as (e: any) => void,
    onPointerDown = (() => {}) as (e: any) => void,
    onPointerMove = (() => {}) as (e: any) => void,
    onPointerUp = (() => {}) as (e: any) => void,
    onSelectNode = (() => {}) as (node: any, e?: any) => void,
    onTriggerSpiderFlip = (() => {}) as (e?: any) => void
  }: Record<string, any> = $props();

  const gradSuffix = $derived(isModal ? 'fs' : 'main');
  const activeAgentCount = $derived(
    visibleNodes.filter((n: any) => n?.type === 'agent' && isNodeWorking(n)).length
  );

  function handleNodeKeydown(node: any, e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectNode(node, e);
    }
  }

  function handleSealKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onTriggerSpiderFlip(e);
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<svg
  viewBox="0 0 {VIEW_W} {VIEW_H}"
  class="w-full {isModal ? 'h-full min-h-[480px]' : 'h-[580px]'} block select-none {isPanning ? 'cursor-grabbing' : 'cursor-grab'}"
  role="application"
  aria-label="Interactive 2D Konoha Village Agent Activity Map"
  data-testid={isModal ? 'agent-activity-spider-svg-fullscreen' : 'agent-activity-spider-svg'}
  data-village-mode="konoha-2d"
  onwheel={onWheel}
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointerleave={onPointerUp}
>
  <defs>
    <radialGradient id="village-ground-{gradSuffix}" cx="50%" cy="46%" r="64%">
      <stop offset="0%" stop-color="var(--color-surface)" stop-opacity="0.72" />
      <stop offset="68%" stop-color="var(--color-bg)" stop-opacity="0.88" />
      <stop offset="100%" stop-color="var(--color-surface)" stop-opacity="0.96" />
    </radialGradient>
    <radialGradient id="village-plaza-glow-{gradSuffix}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="var(--theme-grad-1)" stop-opacity="0.32" />
      <stop offset="55%" stop-color="var(--theme-grad-2)" stop-opacity="0.12" />
      <stop offset="100%" stop-color="var(--theme-grad-4)" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="chakra-conduit-{gradSuffix}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="var(--theme-grad-1)" />
      <stop offset="50%" stop-color="var(--theme-grad-2)" />
      <stop offset="100%" stop-color="var(--theme-grad-3)" />
    </linearGradient>
    <linearGradient id="seal-crest-grad-{gradSuffix}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="var(--theme-grad-1)" />
      <stop offset="50%" stop-color="var(--theme-grad-2)" />
      <stop offset="100%" stop-color="var(--theme-grad-4)" />
    </linearGradient>
    <filter id="ninja-drop-shadow-{gradSuffix}" x="-25%" y="-20%" width="150%" height="150%">
      <feDropShadow dx="0" dy="5" stdDeviation="3.5" flood-color="#050811" flood-opacity="0.45" />
    </filter>
  </defs>

  <g transform="translate({panX}, {panY}) translate({CENTER_X}, {CENTER_Y}) scale({zoomLevel}) translate({-CENTER_X}, {-CENTER_Y})">
    <VillageBackdropSvg {gradSuffix} activeAgentsCount={activeAgentCount} />

    <!-- Chakra Energy Conduits connecting Clients, Ninjas, and Armory Weapons -->
    {#each visibleEdges as edge (edge.id)}
      <g>
        <path
          d={edge.curvePath || `M ${edge.x1} ${edge.y1} L ${edge.x2} ${edge.y2}`}
          fill="none"
          stroke={edge.active ? `url(#chakra-conduit-${gradSuffix})` : 'var(--color-border)'}
          stroke-width={edge.active ? '2.6' : '1.15'}
          stroke-opacity={edge.active ? '0.88' : '0.35'}
          stroke-dasharray={edge.active ? '7 5' : '3 5'}
        />
        {#if edge.active && !reducedMotion}
          <circle r="4" fill="var(--theme-grad-1)">
            <animateMotion
              dur="1.9s"
              repeatCount="indefinite"
              path={edge.curvePath || `M ${edge.x1} ${edge.y1} L ${edge.x2} ${edge.y2}`}
            />
          </circle>
        {/if}
      </g>
    {/each}

    <!-- Active Chakra Weapon Tethers radiating from working ninjas -->
    {#each spiderLegs as link (link.id)}
      {#if link.active}
        <g opacity="0.72">
          <path
            d={link.path}
            fill="none"
            stroke="url(#chakra-conduit-{gradSuffix})"
            stroke-width="2"
            stroke-linecap="round"
            stroke-dasharray="5 5"
          />
          <circle cx={link.footX} cy={link.footY} r="3.4" fill="var(--theme-grad-1)" opacity="0.85" />
        </g>
      {/if}
    {/each}

    <!-- Interactive Konoha Hokage Leaf Seal (Toggles Battle Readiness / Combat Drill View) -->
    <g
      transform="translate({CENTER_X}, {CENTER_Y + 76}) scale({spiderScaleVal}) rotate({spiderFlipAngleVal})"
      class="cursor-pointer"
      role="button"
      tabindex="0"
      aria-label="Konoha Village Hokage Crest — Click to toggle Combat Formation"
      data-testid={isModal ? 'fullscreen-interactive-spider-core' : 'interactive-spider-core'}
      onclick={onTriggerSpiderFlip}
      onkeydown={handleSealKeydown}
    >
      <circle r="24" fill="var(--color-surface)" stroke="url(#seal-crest-grad-{gradSuffix})" stroke-width="2.4" />
      <circle r="19" fill="url(#village-plaza-glow-{gradSuffix})" stroke="var(--color-border)" stroke-width="1" stroke-dasharray="3 3" />
      <!-- Hidden Leaf Swirl Emblem -->
      <path
        d="M -7 4 C -10 -4, -3 -11, 5 -9 C 11 -7, 12 2, 5 6 C 0 8, -4 5, -3 0 C -2 -4, 3 -4, 4 0 M 5 -9 L 12 -11 M -7 4 L -12 8"
        fill="none"
        stroke="url(#seal-crest-grad-{gradSuffix})"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </g>

    <!-- Render Client Gateposts, Armory Weapons, and 2D Ninja Characters -->
    {#each visibleNodes as node (node.id)}
      {@const isSelected = selectedNodeId === node.id}
      {@const tone = nodeTone(node)}
      {@const working = isNodeWorking(node)}

      {#if node.type === 'agent'}
        {@const ninja = node.ninja || getNinjaBySlug(node.key)}
        {@const isHub = node.id === 'agent:sannin'}
        {@const showCombatPose = working || spiderFlipped || villageMotionMode === 'combat'}
        {@const nodePhaseOffset = ninja.id ? Number(ninja.id.slice(0, 2)) || 0 : 0}
        {@const effectiveMode =
          villageMotionMode !== 'auto'
            ? villageMotionMode
            : showCombatPose
              ? 'combat'
              : (nodePhaseOffset % 2 === 0 ? 'run' : 'idle')}
        {@const kin = evaluateNinjaKinematics(effectiveMode, villageTime + nodePhaseOffset * 0.43, 0, 0, reducedMotion)}
        {@const spriteW = showCombatPose ? (isHub ? 142 : 122) : (isHub ? 104 : 90)}
        {@const spriteH = showCombatPose ? (isHub ? 112 : 98) : (isHub ? 116 : 102)}
        {@const spriteHref = resolveNinjaPoseUrl(ninja, kin.poseKey)}
        {@const dx = kin.x * (isHub ? 20 : 16)}
        {@const dy = -kin.y * (isHub ? 34 : 28)}
        {@const rotDeg = (-kin.rotZ * 180) / Math.PI}
        {@const scaleX = kin.facing * kin.scaleX}
        {@const scaleY = kin.scaleY}
        <g
          transform="translate({node.x}, {node.y})"
          class="cursor-pointer village-ninja-node"
          role="button"
          tabindex="0"
          aria-label="Ninja {node.label} at {node.station || ninja.stationName} ({working ? 'working' : node.status})"
          data-testid="{isModal ? 'fullscreen-' : ''}activity-node-{node.id}"
          data-ninja-working={working ? 'true' : 'false'}
          data-ninja-pose={showCombatPose ? 'work' : 'idle'}
          data-ninja-motion={effectiveMode}
          data-ninja-phase={kin.phaseLabel}
          onclick={(e) => onSelectNode(node, e)}
          onkeydown={(e) => handleNodeKeydown(node, e)}
        >
          <!-- Ground selection / working chakra ring responding continuously to jump height & sprint X -->
          <ellipse
            cx={dx * 0.85}
            cy="20"
            rx={(isHub ? 52 : 42) * kin.shadowScaleX}
            ry={(isHub ? 20 : 16) * Math.max(0.7, kin.shadowScaleX)}
            fill={working ? tone : 'var(--color-surface)'}
            fill-opacity={working ? '0.24' : '0.45'}
            stroke={isSelected || working ? tone : 'var(--color-border)'}
            stroke-width={isSelected ? '2.6' : (working ? '2.2' : '1.3')}
            stroke-dasharray={working ? '5 3' : 'none'}
          />

          <!-- 2D Combat Aura VFX behind active / dashing ninja -->
          {#if showCombatPose}
            <g
              transform="translate({dx * 0.6}, {dy * 0.5})"
              opacity={Math.min(0.95, working ? kin.vfxOpacity : kin.vfxOpacity * 0.7)}
            >
              <image
                href={ninja.vfxSrc}
                x={-(isHub ? 68 : 56)}
                y={-(isHub ? 86 : 74)}
                width={isHub ? 136 : 112}
                height={isHub ? 124 : 104}
                preserveAspectRatio="xMidYMid meet"
                data-testid="{isModal ? 'fullscreen-' : ''}ninja-vfx-{node.key}"
              />
            </g>
          {/if}

          <!-- Velocity-Trailing Anime Speed Afterimage Ghost -->
          {#if !reducedMotion && kin.afterimageOpacity > 0.08}
            <g
              transform="translate({dx - kin.vx * 6.5}, {dy + kin.vy * 4.5}) translate(0, 22) rotate({rotDeg * 0.9}) scale({scaleX}, {scaleY}) translate(0, -22)"
              opacity={kin.afterimageOpacity * 0.42}
              pointer-events="none"
            >
              <image
                href={spriteHref}
                x={-spriteW / 2}
                y={22 - spriteH}
                width={spriteW}
                height={spriteH}
                preserveAspectRatio="xMidYMax meet"
              />
            </g>
          {/if}

          <!-- Real 2D Ninja Character Model Sprite with Foot-Anchored 60fps Kinematics -->
          <g
            transform="translate({dx}, {dy}) translate(0, 22) rotate({rotDeg}) scale({scaleX}, {scaleY}) translate(0, -22)"
            filter="url(#ninja-drop-shadow-{gradSuffix})"
          >
            <image
              href={spriteHref}
              x={-spriteW / 2}
              y={22 - spriteH}
              width={spriteW}
              height={spriteH}
              preserveAspectRatio="xMidYMax meet"
              data-testid="{isModal ? 'fullscreen-' : ''}ninja-sprite-{node.key}"
            />
          </g>

          <!-- Equipped Signature Weapon Badge beside Ninja -->
          <g transform="translate({isHub ? 48 : 40}, -36)">
            <circle
              r="13"
              fill="var(--color-surface)"
              stroke={working ? tone : 'var(--color-border)'}
              stroke-width={working ? '2' : '1.2'}
            />
            <WeaponIconSvg type={ninja.weaponType} active={showCombatPose} size={18} />
          </g>

          <!-- Live Working Status Pill -->
          {#if working}
            <g transform="translate(0, {22 - spriteH - 12})">
              <rect x="-34" y="-9" width="68" height="17" rx="8.5" fill="var(--theme-success)" />
              <text y="3" text-anchor="middle" font-size="8.5" font-weight="900" letter-spacing="0.9" fill="#ffffff">
                WORKING
              </text>
            </g>
          {/if}

          <!-- Nameplate & Village Station Banner -->
          <g transform="translate(0, 34)">
            <rect
              x="-58"
              y="-11"
              width="116"
              height="28"
              rx="6"
              fill="var(--color-surface)"
              stroke={isSelected ? tone : 'var(--color-border)'}
              stroke-width={isSelected ? '1.8' : '1'}
              opacity="0.96"
            />
            <text y="0.5" text-anchor="middle" font-size="10.5" font-weight="900" fill="var(--color-text)">
              {node.label}
            </text>
            <text y="11.5" text-anchor="middle" font-size="8" font-weight="700" fill="var(--color-text-muted)">
              {(node.station || ninja.stationName).slice(0, 20)}
            </text>
          </g>
        </g>

      {:else if node.type === 'tool'}
        {@const weapon = node.weapon || classifyToolWeapon(node.key || node.label)}
        <g
          transform="translate({node.x}, {node.y})"
          class="cursor-pointer"
          role="button"
          tabindex="0"
          aria-label="Weapon tool {node.label} ({weapon.label}, {node.status})"
          data-testid="{isModal ? 'fullscreen-' : ''}activity-node-{node.id}"
          data-weapon-type={weapon.type}
          onclick={(e) => onSelectNode(node, e)}
          onkeydown={(e) => handleNodeKeydown(node, e)}
        >
          {#if working || isSelected}
            <circle
              r="25"
              fill={weapon.color}
              fill-opacity="0.16"
              stroke={weapon.color}
              stroke-width={isSelected ? '2.2' : '1.4'}
              stroke-dasharray={isSelected ? 'none' : '4 3'}
            />
          {/if}
          <rect
            x="-20"
            y="-20"
            width="40"
            height="40"
            rx="10"
            fill="var(--color-surface)"
            stroke={working || isSelected ? weapon.color : 'var(--color-border)'}
            stroke-width={working || isSelected ? '2.2' : '1.3'}
          />
          <WeaponIconSvg type={weapon.type} active={working} size={26} />
          <g transform="translate(0, 30)">
            <rect
              x="-52"
              y="-9"
              width="104"
              height="17"
              rx="4.5"
              fill="var(--color-surface)"
              stroke={isSelected ? weapon.color : 'var(--color-border)'}
              stroke-width="1"
              opacity="0.95"
            />
            <text y="2.5" text-anchor="middle" font-size="9" font-weight="800" font-family="monospace" fill="var(--color-text)">
              {String(node.label || node.key).length > 15 ? `${String(node.label || node.key).slice(0, 14)}…` : (node.label || node.key)}
            </text>
          </g>
        </g>

      {:else}
        {@const logoHref = node.logoSrc || clientLogoHref(node.key)}
        <g
          transform="translate({node.x}, {node.y})"
          class="cursor-pointer"
          role="button"
          tabindex="0"
          aria-label="Client harness {node.label} ({node.status})"
          data-testid="{isModal ? 'fullscreen-' : ''}activity-node-{node.id}"
          onclick={(e) => onSelectNode(node, e)}
          onkeydown={(e) => handleNodeKeydown(node, e)}
        >
          {#if node.active || isSelected}
            <circle
              r="23"
              fill="none"
              stroke={tone}
              stroke-width={isSelected ? '2.4' : '1.5'}
              stroke-dasharray={isSelected ? 'none' : '4 3'}
            />
          {/if}
          <circle
            r="18"
            fill="var(--color-surface)"
            stroke={node.active || isSelected ? tone : 'var(--color-border)'}
            stroke-width={node.active || isSelected ? '2.2' : '1.4'}
          />
          {#if logoHref}
            <image href={logoHref} x="-10" y="-10" width="20" height="20" preserveAspectRatio="xMidYMid meet" />
          {:else}
            <text y="3.5" text-anchor="middle" font-size="9.5" font-weight="900" font-family="monospace" fill="var(--color-text)">
              CLI
            </text>
          {/if}
          <circle
            cx="14"
            cy="-12"
            r="4"
            fill={node.active ? 'var(--theme-success)' : 'var(--color-border)'}
            stroke="var(--color-surface)"
            stroke-width="1.2"
          />
          <g transform="translate(0, 29)">
            <rect
              x="-48"
              y="-9"
              width="96"
              height="16"
              rx="4"
              fill="var(--color-surface)"
              stroke="var(--color-border)"
              stroke-width="1"
              opacity="0.94"
            />
            <text y="2" text-anchor="middle" font-size="9.5" font-weight="800" fill="var(--color-text)">
              {String(node.label || '').length > 14 ? `${String(node.label).slice(0, 13)}…` : node.label}
            </text>
          </g>
        </g>
      {/if}
    {/each}
  </g>
</svg>
