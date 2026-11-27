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
  import {
    evaluateBlinkState,
    evaluateBreathingMod,
    evaluateFootDustOrbit,
    resolveDashRunPoseKey
  } from './villageDynamics.ts';
  import VillageBackdropSvg from './VillageBackdropSvg.svelte';
  import WeaponIconSvg from './WeaponIconSvg.svelte';

  let {
    isModal = false,
    nightMode = false,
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
    activeDash = null,
    dashTrail = [],
    screenShake = { x: 0, y: 0, active: false },
    tokenParticles = [],
    tokenCallouts = [],
    landingDustPuffs = [],
    onWheel = (() => {}) as (e: any) => void,
    onPointerDown = (() => {}) as (e: any) => void,
    onPointerMove = (() => {}) as (e: any) => void,
    onPointerUp = (() => {}) as (e: any) => void,
    onSelectNode = (() => {}) as (node: any, e?: any) => void,
    onGroundClick = (() => {}) as (e?: any) => void,
    onTriggerSpiderFlip = (() => {}) as (e?: any) => void
  }: Record<string, any> = $props();

  let hoveredNodeId = $state<string | null>(null);
  let focusedNodeId = $state<string | null>(null);
  let downPoint = { x: 0, y: 0 };

  const gradSuffix = $derived(isModal ? 'fs' : 'main');
  const prefix = $derived(isModal ? 'fullscreen-' : '');
  const workingAgentSlugs = $derived(
    visibleNodes
      .filter((n: any) => n?.type === 'agent' && isNodeWorking(n))
      .map((n: any) => String(n.key || n.id || '').replace(/^agent:/, '').toLowerCase())
  );
  const activeAgentCount = $derived(workingAgentSlugs.length);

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

  function handleSvgPointerDown(e: PointerEvent) {
    downPoint = { x: e.clientX, y: e.clientY };
    onPointerDown(e);
  }

  function handleSvgClick(e: MouseEvent) {
    const target = e.target as Element | null;
    if (target && typeof target.closest === 'function' && target.closest('[role="button"]')) {
      return;
    }
    const moved = Math.hypot(e.clientX - downPoint.x, e.clientY - downPoint.y);
    if (moved < 6) {
      onGroundClick(e);
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<svg
  viewBox="0 0 {VIEW_W} {VIEW_H}"
  preserveAspectRatio="xMidYMid meet"
  class="w-full {isModal ? 'h-full overflow-visible' : 'h-[580px]'} block select-none {isPanning ? 'cursor-grabbing' : 'cursor-grab'}"
  role="application"
  aria-label="Interactive 2D Konoha Village Agent Activity Map"
  data-testid={isModal ? 'agent-activity-spider-svg-fullscreen' : 'agent-activity-spider-svg'}
  data-village-mode="konoha-2d"
  data-screen-shaking={screenShake?.active ? 'true' : 'false'}
  onclick={handleSvgClick}
  onwheel={onWheel}
  onpointerdown={handleSvgPointerDown}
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
    <radialGradient id="village-night-ground-{gradSuffix}" cx="50%" cy="44%" r="62%">
      <stop offset="0%" stop-color="#142038" stop-opacity="1" />
      <stop offset="52%" stop-color="#0b1222" stop-opacity="1" />
      <stop offset="100%" stop-color="#050811" stop-opacity="1" />
    </radialGradient>
    <linearGradient id="village-depth-fog-{gradSuffix}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color={nightMode ? '#1e293b' : 'var(--color-surface)'} stop-opacity="0.78" />
      <stop offset="58%" stop-color={nightMode ? '#0f172a' : 'var(--color-bg)'} stop-opacity="0.26" />
      <stop offset="100%" stop-color={nightMode ? '#050811' : 'var(--color-bg)'} stop-opacity="0" />
    </linearGradient>
    <radialGradient id="village-plaza-glow-{gradSuffix}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="var(--theme-grad-1)" stop-opacity="0.34" />
      <stop offset="55%" stop-color="var(--theme-grad-2)" stop-opacity="0.14" />
      <stop offset="100%" stop-color="var(--theme-grad-4)" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="desk-warm-glow-{gradSuffix}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fde68a" stop-opacity="0.78" />
      <stop offset="48%" stop-color="#38bdf8" stop-opacity="0.32" />
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0" />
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
    <radialGradient id="desk-soft-shadow-{gradSuffix}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#020617" stop-opacity="0.72" />
      <stop offset="65%" stop-color="#020617" stop-opacity="0.28" />
      <stop offset="100%" stop-color="#020617" stop-opacity="0" />
    </radialGradient>
    <filter id="nameplate-glow-{gradSuffix}" x="-35%" y="-60%" width="170%" height="220%">
      <feDropShadow dx="0" dy="0" stdDeviation="4.5" flood-color="#38bdf8" flood-opacity="0.82" />
    </filter>
  </defs>

  <g
    transform="translate({panX + (screenShake?.x || 0)}, {panY + (screenShake?.y || 0)}) translate({CENTER_X}, {CENTER_Y}) scale({zoomLevel}) translate({-CENTER_X}, {-CENTER_Y})"
  >
    <!-- Clickable village ground surface (zooms back out on ground click via SVG handler) -->
    <g data-testid="{prefix}village-ground-surface">
      <VillageBackdropSvg
        {gradSuffix}
        activeAgentsCount={activeAgentCount}
        {nightMode}
        {workingAgentSlugs}
        {villageTime}
        {reducedMotion}
      />
    </g>

    <!-- Chakra Energy Conduits connecting Clients, Ninjas, and Armory Weapons -->
    {#each visibleEdges as edge (edge.id)}
      <g pointer-events="none">
        <path
          d={edge.curvePath || `M ${edge.x1} ${edge.y1} L ${edge.x2} ${edge.y2}`}
          fill="none"
          stroke={edge.active ? `url(#chakra-conduit-${gradSuffix})` : (nightMode ? '#334155' : 'var(--color-border)')}
          stroke-width={edge.active ? '2.6' : '1.15'}
          stroke-opacity={edge.active ? '0.88' : (nightMode ? '0.46' : '0.35')}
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
        <g opacity="0.72" pointer-events="none">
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

    <!-- Yellow Wind Dash Trail across Village Ground (0.5s ease-out patrol/dash) -->
    {#if dashTrail.length > 0}
      <g data-testid="{prefix}village-dash-trail" pointer-events="none">
        {#each dashTrail as sample, idx (sample.id)}
          {#if idx > 0 && dashTrail[idx - 1]?.agentId === sample.agentId}
            <line
              x1={dashTrail[idx - 1].x}
              y1={dashTrail[idx - 1].y + 8}
              x2={sample.x}
              y2={sample.y + 8}
              stroke="#facc15"
              stroke-width={Math.max(2.4, sample.radius * 1.65)}
              stroke-linecap="round"
              opacity={sample.opacity * 0.78}
            />
            <line
              x1={dashTrail[idx - 1].x}
              y1={dashTrail[idx - 1].y - 10}
              x2={sample.x}
              y2={sample.y - 10}
              stroke="#fef08a"
              stroke-width={Math.max(1.4, sample.radius * 0.8)}
              stroke-linecap="round"
              opacity={sample.opacity * 0.62}
            />
          {/if}
          <ellipse
            cx={sample.x}
            cy={sample.y + 14}
            rx={sample.radius * 2.1}
            ry={sample.radius * 0.72}
            fill="#fde047"
            opacity={sample.opacity * 0.56}
          />
          <circle
            cx={sample.x}
            cy={sample.y + 2}
            r={sample.radius * 0.75}
            fill="#fef9c3"
            opacity={sample.opacity * 0.85}
          />
        {/each}
      </g>
    {/if}

    <!-- Landing Dust Puff Particles when a Ninja Completes a Dash -->
    {#if landingDustPuffs.length > 0}
      <g data-testid="{prefix}landing-dust-puff" pointer-events="none">
        {#each landingDustPuffs as puff (puff.id)}
          <circle
            cx={puff.x}
            cy={puff.y}
            r={puff.radius}
            fill="#fef3c7"
            opacity={puff.opacity}
          />
        {/each}
      </g>
    {/if}

    <!-- Render Client Gateposts, Armory Weapons, and 2D Ninja Characters -->
    {#each visibleNodes as node (node.id)}
      {@const isSelected = selectedNodeId === node.id}
      {@const isHovered = hoveredNodeId === node.id || focusedNodeId === node.id}
      {@const tone = nodeTone(node)}
      {@const working = isNodeWorking(node)}

      {#if node.type === 'agent'}
        {@const ninja = node.ninja || getNinjaBySlug(node.key)}
        {@const isHub = node.id === 'agent:sannin'}
        {@const isDashing = Boolean(activeDash?.active && !activeDash?.landed && activeDash.agentId === node.id)}
        {@const renderX = isDashing ? activeDash.x : node.x}
        {@const renderY = isDashing ? activeDash.y : node.y}
        {@const showCombatPose = working || spiderFlipped || villageMotionMode === 'combat' || isDashing}
        {@const nodePhaseOffset = ninja.id ? Number(ninja.id.slice(0, 2)) || 0 : 0}
        {@const effectiveMode =
          isDashing
            ? 'combat'
            : villageMotionMode !== 'auto'
              ? villageMotionMode
              : showCombatPose
                ? 'combat'
                : (nodePhaseOffset % 2 === 0 ? 'run' : 'idle')}
        {@const kin = evaluateNinjaKinematics(effectiveMode, villageTime + nodePhaseOffset * 0.43, 0, 0, reducedMotion)}
        {@const breath = evaluateBreathingMod(villageTime, nodePhaseOffset * 0.61, reducedMotion, working)}
        {@const blink = evaluateBlinkState(villageTime, nodePhaseOffset * 0.93, reducedMotion)}
        {@const footDust = working ? evaluateFootDustOrbit(villageTime, nodePhaseOffset * 0.77, reducedMotion) : []}
        {@const spriteW = showCombatPose ? (isHub ? 142 : 122) : (isHub ? 104 : 90)}
        {@const spriteH = showCombatPose ? (isHub ? 112 : 98) : (isHub ? 116 : 102)}
        {@const spriteHref = resolveNinjaPoseUrl(ninja, isDashing ? resolveDashRunPoseKey(activeDash.progress) : kin.poseKey)}
        {@const dx = isDashing ? 0 : kin.x * (isHub ? 20 : 16)}
        {@const dy = (isDashing ? 0 : -kin.y * (isHub ? 34 : 28)) + breath.offsetY}
        {@const rotDeg = isDashing ? activeDash.facing * -8 : (-kin.rotZ * 180) / Math.PI}
        {@const scaleX = (isDashing ? activeDash.facing : kin.facing) * kin.scaleX}
        {@const scaleY = kin.scaleY * breath.scaleY}
        {@const ringPulse = reducedMotion ? 1 : 0.94 + 0.14 * Math.sin(villageTime * 2.2 + nodePhaseOffset)}
        <g
          transform="translate({renderX}, {renderY})"
          class="cursor-pointer village-ninja-node"
          role="button"
          tabindex="0"
          aria-label="Ninja {node.label} at {node.station || ninja.stationName} ({working ? 'working' : node.status})"
          data-testid="{prefix}activity-node-{node.id}"
          data-ninja-working={working ? 'true' : 'false'}
          data-ninja-pose={showCombatPose ? 'work' : 'idle'}
          data-ninja-motion={effectiveMode}
          data-ninja-phase={isDashing ? 'Village Dash' : kin.phaseLabel}
          data-ninja-breathing={reducedMotion ? 'false' : 'true'}
          data-ninja-blink-cycle="5s"
          data-ninja-dashing={isDashing ? 'true' : 'false'}
          data-hovered={isHovered ? 'true' : 'false'}
          data-ninja-in-flight={String(Number(node.in_flight || 0))}
          data-ninja-live-source={String(node.live_source || '')}
          onclick={(e) => onSelectNode(node, e)}
          onkeydown={(e) => handleNodeKeydown(node, e)}
          onpointerenter={() => { hoveredNodeId = node.id; }}
          onpointerleave={() => { if (hoveredNodeId === node.id) hoveredNodeId = null; }}
          onfocusin={() => { focusedNodeId = node.id; }}
          onfocusout={() => { if (focusedNodeId === node.id) focusedNodeId = null; }}
        >
          <!-- Warm golden pulsing ground ring & circling foot dust for WORKING status -->
          {#if working}
            <ellipse
              cx={dx * 0.85}
              cy="20"
              rx={(isHub ? 64 : 52) * ringPulse}
              ry={(isHub ? 25 : 20) * ringPulse}
              fill="none"
              stroke="#fbbf24"
              stroke-width="2.2"
              stroke-dasharray="7 5"
              opacity={reducedMotion ? 0.68 : 0.42 + 0.38 * ((ringPulse - 0.8) / 0.3)}
              class="village-working-ring"
              data-testid="{prefix}working-ring-{node.key}"
            />
            {#if footDust.length > 0}
              <g data-testid="{prefix}working-foot-dust-{node.key}" pointer-events="none">
                {#each footDust as mote (mote.id)}
                  <circle
                    cx={dx * 0.85 + mote.x}
                    cy={mote.y}
                    r={mote.radius}
                    fill="#fde68a"
                    opacity={mote.opacity}
                  />
                {/each}
              </g>
            {/if}
          {/if}

          <!-- Ground selection / working chakra pad responding continuously to jump height & sprint X -->
          <ellipse
            cx={dx * 0.85}
            cy="20"
            rx={(isHub ? 52 : 42) * kin.shadowScaleX}
            ry={(isHub ? 20 : 16) * Math.max(0.7, kin.shadowScaleX)}
            fill={working ? tone : (nightMode ? '#1e293b' : 'var(--color-surface)')}
            fill-opacity={working ? '0.28' : (nightMode ? '0.62' : '0.45')}
            stroke={isSelected || working || isHovered ? tone : (nightMode ? '#475569' : 'var(--color-border)')}
            stroke-width={isSelected ? '2.6' : (working || isHovered ? '2.2' : '1.3')}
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
                data-testid="{prefix}ninja-vfx-{node.key}"
              />
            </g>
          {/if}

          <!-- Velocity-Trailing Anime Speed Afterimage Ghost -->
          {#if !reducedMotion && (kin.afterimageOpacity > 0.08 || isDashing)}
            <g
              transform="translate({dx - (isDashing ? activeDash.facing * 18 : kin.vx * 6.5)}, {dy + kin.vy * 4.5}) translate(0, 22) rotate({rotDeg * 0.9}) scale({scaleX}, {scaleY}) translate(0, -22)"
              opacity={isDashing ? 0.42 : kin.afterimageOpacity * 0.42}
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

          <!-- Real 2D Ninja Character Model Sprite with Foot-Anchored Breathing & 5s Eye Blink -->
          <g
            transform="translate({dx}, {dy}) translate(0, 22) rotate({rotDeg}) scale({scaleX}, {scaleY}) translate(0, -22)"
          >
            <image
              href={spriteHref}
              x={-spriteW / 2}
              y={22 - spriteH}
              width={spriteW}
              height={spriteH}
              preserveAspectRatio="xMidYMax meet"
              data-testid="{prefix}ninja-sprite-{node.key}"
            />
            {#if blink.blinking}
              <ellipse
                cx="0"
                cy={22 - spriteH * 0.74}
                rx={spriteW * 0.14}
                ry="2.2"
                fill="#0f172a"
                opacity={blink.opacity}
                pointer-events="none"
              />
            {/if}
          </g>

          <!-- Equipped Signature Weapon Badge beside Ninja -->
          <g transform="translate({isHub ? 48 : 40}, -36)">
            <circle
              r="13"
              fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
              stroke={working ? '#fbbf24' : (nightMode ? '#475569' : 'var(--color-border)')}
              stroke-width={working ? '2' : '1.2'}
            />
            <WeaponIconSvg type={ninja.weaponType} active={showCombatPose} size={18} />
          </g>

          <!-- Working Status Pill (Warm Yellow Highlight) -->
          {#if working}
            <g transform="translate(0, {22 - spriteH - 12})">
              <rect x="-34" y="-9" width="68" height="17" rx="8.5" fill="#fbbf24" />
              <text y="3" text-anchor="middle" font-size="8.5" font-weight="900" letter-spacing="0.9" fill="#0b1120">
                WORKING
              </text>
            </g>
          {/if}

          <!-- Nameplate & Village Station Banner with Hover Glow -->
          <g
            transform="translate(0, 34)"
            class="village-nameplate"
            data-testid="{prefix}nameplate-{node.id}"
            data-nameplate-glow={isHovered ? 'true' : 'false'}
            filter={isHovered ? `url(#nameplate-glow-${gradSuffix})` : undefined}
          >
            <rect
              x="-58"
              y="-11"
              width="116"
              height="28"
              rx="6"
              fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
              stroke={isHovered ? '#38bdf8' : (isSelected ? tone : (nightMode ? '#475569' : 'var(--color-border)'))}
              stroke-width={isHovered || isSelected ? '1.9' : '1'}
              opacity="0.96"
            />
            <text y="0.5" text-anchor="middle" font-size="10.5" font-weight="900" fill={nightMode ? '#f8fafc' : 'var(--color-text)'}>
              {node.label}
            </text>
            <text y="11.5" text-anchor="middle" font-size="8" font-weight="700" fill={nightMode ? '#cbd5e1' : 'var(--color-text-muted)'}>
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
          data-testid="{prefix}activity-node-{node.id}"
          data-weapon-type={weapon.type}
          data-hovered={isHovered ? 'true' : 'false'}
          onclick={(e) => onSelectNode(node, e)}
          onkeydown={(e) => handleNodeKeydown(node, e)}
          onpointerenter={() => { hoveredNodeId = node.id; }}
          onpointerleave={() => { if (hoveredNodeId === node.id) hoveredNodeId = null; }}
          onfocusin={() => { focusedNodeId = node.id; }}
          onfocusout={() => { if (focusedNodeId === node.id) focusedNodeId = null; }}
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
            fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
            stroke={working || isSelected || isHovered ? weapon.color : (nightMode ? '#475569' : 'var(--color-border)')}
            stroke-width={working || isSelected || isHovered ? '2.2' : '1.3'}
          />
          <WeaponIconSvg type={weapon.type} active={working} size={26} />
          <g
            transform="translate(0, 30)"
            data-testid="{prefix}nameplate-{node.id}"
            data-nameplate-glow={isHovered ? 'true' : 'false'}
            filter={isHovered ? `url(#nameplate-glow-${gradSuffix})` : undefined}
          >
            <rect
              x="-52"
              y="-9"
              width="104"
              height="17"
              rx="4.5"
              fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
              stroke={isHovered ? '#38bdf8' : (isSelected ? weapon.color : (nightMode ? '#475569' : 'var(--color-border)'))}
              stroke-width={isHovered ? '1.6' : '1'}
              opacity="0.95"
            />
            <text y="2.5" text-anchor="middle" font-size="9" font-weight="800" font-family="monospace" fill={nightMode ? '#f8fafc' : 'var(--color-text)'}>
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
          data-testid="{prefix}activity-node-{node.id}"
          data-hovered={isHovered ? 'true' : 'false'}
          onclick={(e) => onSelectNode(node, e)}
          onkeydown={(e) => handleNodeKeydown(node, e)}
          onpointerenter={() => { hoveredNodeId = node.id; }}
          onpointerleave={() => { if (hoveredNodeId === node.id) hoveredNodeId = null; }}
          onfocusin={() => { focusedNodeId = node.id; }}
          onfocusout={() => { if (focusedNodeId === node.id) focusedNodeId = null; }}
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
            fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
            stroke={node.active || isSelected || isHovered ? tone : (nightMode ? '#475569' : 'var(--color-border)')}
            stroke-width={node.active || isSelected || isHovered ? '2.2' : '1.4'}
          />
          {#if logoHref}
            <image href={logoHref} x="-10" y="-10" width="20" height="20" preserveAspectRatio="xMidYMid meet" />
          {:else}
            <text y="3.5" text-anchor="middle" font-size="9.5" font-weight="900" font-family="monospace" fill={nightMode ? '#f8fafc' : 'var(--color-text)'}>
              CLI
            </text>
          {/if}
          <g
            transform="translate(0, 29)"
            data-testid="{prefix}nameplate-{node.id}"
            data-nameplate-glow={isHovered ? 'true' : 'false'}
            filter={isHovered ? `url(#nameplate-glow-${gradSuffix})` : undefined}
          >
            <rect
              x="-48"
              y="-9"
              width="96"
              height="16"
              rx="4"
              fill={nightMode ? '#0f172a' : 'var(--color-surface)'}
              stroke={isHovered ? '#38bdf8' : (nightMode ? '#475569' : 'var(--color-border)')}
              stroke-width={isHovered ? '1.6' : '1'}
              opacity="0.94"
            />
            <text y="2" text-anchor="middle" font-size="9.5" font-weight="800" fill={nightMode ? '#f8fafc' : 'var(--color-text)'}>
              {String(node.label || '').length > 14 ? `${String(node.label).slice(0, 13)}…` : node.label}
            </text>
          </g>
        </g>
      {/if}
    {/each}

    <!-- Interactive Konoha Hokage Leaf Seal rendered above stations so nearby ninjas never block clicks -->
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
      <circle r="24" fill={nightMode ? '#0f172a' : 'var(--color-surface)'} stroke="url(#seal-crest-grad-{gradSuffix})" stroke-width="2.4" />
      <circle r="19" fill="url(#village-plaza-glow-{gradSuffix})" stroke={nightMode ? '#334155' : 'var(--color-border)'} stroke-width="1" stroke-dasharray="3 3" />
      <path
        d="M -7 4 C -10 -4, -3 -11, 5 -9 C 11 -7, 12 2, 5 6 C 0 8, -4 5, -3 0 C -2 -4, 3 -4, 4 0 M 5 -9 L 12 -11 M -7 4 L -12 8"
        fill="none"
        stroke="url(#seal-crest-grad-{gradSuffix})"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </g>

    <!-- Token-Saved Particle Burst & Floating Delta Callouts -->
    {#if tokenParticles.length > 0 || tokenCallouts.length > 0}
      <g data-testid="{prefix}token-burst-layer" pointer-events="none">
        {#each tokenParticles as particle (particle.id)}
          <circle
            cx={particle.x}
            cy={particle.y}
            r={particle.radius}
            fill={particle.color}
            opacity={particle.opacity}
          />
        {/each}
        {#each tokenCallouts as callout (callout.id)}
          <g transform="translate({callout.x}, {callout.y})" opacity={callout.opacity}>
            <rect x="-42" y="-11" width="84" height="20" rx="10" fill="#0f172a" stroke="#fbbf24" stroke-width="1.2" />
            <text y="3" text-anchor="middle" font-size="9.5" font-weight="900" font-family="monospace" fill="#fde68a">
              +{callout.delta.toLocaleString()} tok
            </text>
          </g>
        {/each}
      </g>
    {/if}
  </g>
</svg>
