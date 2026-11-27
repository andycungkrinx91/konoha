<script module lang="ts">
  import * as THREE from 'three';

  // Shared reusable scratch vector, geometries, and shadow texture across all 9 ninjas
  const _worldPos = new THREE.Vector3();
  const SHARED_RING_GEO = new THREE.RingGeometry(1.95, 2.52, 24);
  const SHARED_SHADOW_GEO = new THREE.PlaneGeometry(3.8, 3.8);
  const SHARED_NAMEPLATE_GEO = new THREE.PlaneGeometry(5.5, 1.65);
  const SHARED_SPRITE_CACHE = new Map<string, { tex: THREE.Texture; aspect: number }>();
  const SHARED_LOADER = new THREE.TextureLoader();

  let cachedShadowTex: THREE.CanvasTexture | null = null;
  function getContactShadowTexture(): THREE.CanvasTexture | null {
    if (cachedShadowTex || typeof document === 'undefined') return cachedShadowTex;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    g.addColorStop(0, 'rgba(6, 10, 20, 0.72)');
    g.addColorStop(0.55, 'rgba(6, 10, 20, 0.34)');
    g.addColorStop(1, 'rgba(6, 10, 20, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    cachedShadowTex = tex;
    return tex;
  }
</script>

<script lang="ts">
  import { T, useTask, useThrelte } from '@threlte/core';
  import { getNinjaBySlug } from '#lib/shared/ui/ninjaRoster.ts';
  import {
    AGENT_ISLAND_SLOTS,
    STATE_COLORS,
    normalizeNinjaSlug,
    resolveAgentOperationalState,
    type AgentOperationalState
  } from './islandLayout.ts';

  let {
    node,
    selected = false,
    reducedMotion = false,
    onSelectNode = (() => {}) as (n: any) => void
  }: {
    node: Record<string, any>;
    selected?: boolean;
    reducedMotion?: boolean;
    onSelectNode?: (n: any) => void;
  } = $props();

  const { camera } = useThrelte();

  const slug = $derived(normalizeNinjaSlug(node?.key || node?.id));
  const slot = $derived(AGENT_ISLAND_SLOTS[slug] || AGENT_ISLAND_SLOTS.sannin);
  const ninja = $derived(getNinjaBySlug(slug));
  const opState = $derived<AgentOperationalState>(resolveAgentOperationalState(node));
  const stateColor = $derived(STATE_COLORS[opState]);
  const isWorking = $derived(opState === 'working');
  const activeTool = $derived(String(node?.last_tool || node?.tool || '').trim());

  let isPatrolling = $state(false);
  let spriteTex = $state<THREE.Texture | null>(null);
  let loadedUrl = '';
  let spriteAspect = $state(0.76);
  let hovered = $state(false);

  const spriteUrl = $derived(
    isWorking
      ? ninja.workSrc
      : opState === 'needs_look'
        ? ninja.ultSrc || ninja.frontSrc
        : opState === 'standby' && isPatrolling
          ? ninja.walkSrc || ninja.frontSrc
          : ninja.frontSrc
  );

  let rootGroupRef = $state<THREE.Group | undefined>(undefined);
  let billboardGroupRef = $state<THREE.Group | undefined>(undefined);
  let spriteMeshRef = $state<THREE.Mesh | undefined>(undefined);
  let nameplateMeshRef = $state<THREE.Mesh | undefined>(undefined);
  let ringMeshRef = $state<THREE.Mesh | undefined>(undefined);
  let ringMatRef = $state<THREE.MeshBasicMaterial | undefined>(undefined);
  let elapsed = 0;

  const phaseSeed = $derived(
    slug.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) * 0.23
  );
  const shadowTex = getContactShadowTexture();

  function buildNameplateTexture(
    label: string,
    state: AgentOperationalState,
    toolText: string,
    isSel: boolean
  ): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 76;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const accent = STATE_COLORS[state];
    ctx.clearRect(0, 0, 256, 76);

    ctx.fillStyle = 'rgba(14, 18, 32, 0.90)';
    ctx.strokeStyle = isSel ? '#fde68a' : accent;
    ctx.lineWidth = isSel ? 3.5 : 2.2;
    ctx.beginPath();
    ctx.roundRect(6, 6, 244, 64, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fefce8';
    ctx.font = '800 22px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label.slice(0, 18), 128, toolText ? 27 : 38);

    if (toolText) {
      ctx.fillStyle = accent;
      ctx.font = '700 15px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText(toolText.slice(0, 22), 128, 53);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }

  let nameplateTex = $state<THREE.CanvasTexture | null>(null);

  $effect(() => {
    const nextTex = buildNameplateTexture(
      String(node?.label || `@${slug}`),
      opState,
      isWorking ? activeTool || 'WORKING' : opState === 'waiting_for_user' ? 'WAITING' : opState === 'needs_look' ? 'ALERT' : '',
      selected || hovered
    );
    nameplateTex = nextTex;
    return () => {
      if (nextTex) nextTex.dispose();
    };
  });

  $effect(() => {
    const url = spriteUrl;
    if (!url || url === loadedUrl) return;
    loadedUrl = url;
    const cached = SHARED_SPRITE_CACHE.get(url);
    if (cached) {
      spriteAspect = cached.aspect;
      spriteTex = cached.tex;
      return;
    }
    SHARED_LOADER.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        const img = tex.image as { width?: number; height?: number } | undefined;
        const aspect = img?.width && img?.height ? img.width / img.height : 0.76;
        SHARED_SPRITE_CACHE.set(url, { tex, aspect });
        spriteAspect = aspect;
        spriteTex = tex;
      },
      undefined,
      (err) => {
        console.warn(`[NinjaAvatar3D] Failed to load sprite ${url}:`, err);
      }
    );
  });

  const spriteHeight = 5.8;
  const spriteWidth = $derived(Math.min(5.4, Math.max(3.3, spriteHeight * spriteAspect)));

  // Living village kinematics: gentle courtyard patrol when idle, focused desk animation when working
  useTask((delta) => {
    if (billboardGroupRef && camera.current) {
      const camPos = camera.current.position;
      billboardGroupRef.getWorldPosition(_worldPos);
      billboardGroupRef.rotation.y = Math.atan2(camPos.x - _worldPos.x, camPos.z - _worldPos.z);
    }
    if (reducedMotion) return;

    elapsed += Math.min(0.05, delta);
    const t = elapsed + phaseSeed;
    let breathY = 1;
    let bounceY = 0;
    let ringScale = 1;
    let ringOpacity = opState === 'standby' ? 0.34 : 0.82;
    let offsetX = 0;
    let offsetZ = 0;
    let facingSign = 1;

    if (isWorking) {
      if (isPatrolling) isPatrolling = false;
      breathY = 1.015 + Math.sin(t * 5.2) * 0.032;
      bounceY = Math.abs(Math.sin(t * 4.4)) * 0.32;
      ringScale = 1.0 + Math.sin(t * 3.8) * 0.14;
      ringOpacity = 0.64 + 0.3 * Math.sin(t * 3.8);
    } else if (opState === 'standby' && !selected && !hovered) {
      // Natural 10s cycle: 4.5s leisurely stroll around dojo station, 5.5s calm pause
      const cycle = t % 10;
      const walkingNow = cycle < 4.5;
      if (walkingNow !== isPatrolling) isPatrolling = walkingNow;
      const walkAngle = (t * 0.42);
      const radius = 1.25;
      if (walkingNow) {
        offsetX = Math.cos(walkAngle) * radius;
        offsetZ = Math.sin(walkAngle) * (radius * 0.72);
        facingSign = -Math.sin(walkAngle) >= 0 ? 1 : -1;
        bounceY = Math.abs(Math.sin(t * 6.5)) * 0.24;
        breathY = 1.01 + Math.sin(t * 6.5) * 0.02;
      } else {
        const restAngle = Math.floor(t / 10) * 4.2 + 1.89;
        offsetX = Math.cos(restAngle) * radius * 0.5;
        offsetZ = Math.sin(restAngle) * radius * 0.35;
        breathY = 1.015 + Math.sin((t * Math.PI * 2) / 3.0) * 0.015;
      }
    } else {
      if (isPatrolling) isPatrolling = false;
      breathY = 1.015 + Math.sin((t * Math.PI * 2) / 3.0) * 0.015;
      if (opState === 'waiting_for_user' || opState === 'needs_look') {
        ringScale = 1.0 + Math.sin(t * 3.2) * 0.1;
      }
    }

    if (rootGroupRef) {
      rootGroupRef.position.set(
        slot.localPosition[0] + offsetX,
        slot.localPosition[1] + 0.16,
        slot.localPosition[2] + offsetZ
      );
    }
    if (spriteMeshRef) {
      spriteMeshRef.position.y = spriteHeight / 2 + bounceY;
      spriteMeshRef.scale.set(facingSign, breathY, 1);
    }
    if (nameplateMeshRef) {
      nameplateMeshRef.position.y = spriteHeight + 1.28 + bounceY * 0.35;
    }
    if (ringMeshRef) {
      ringMeshRef.scale.set(ringScale, ringScale, 1);
    }
    if (ringMatRef) {
      ringMatRef.opacity = selected || hovered ? 0.95 : ringOpacity;
    }
  });
</script>

<T.Group
  bind:ref={rootGroupRef}
  position={[slot.localPosition[0], slot.localPosition[1] + 0.16, slot.localPosition[2]]}
  onclick={(e: any) => {
    e?.stopPropagation?.();
    onSelectNode(node);
  }}
  onpointerenter={() => { hovered = true; }}
  onpointerleave={() => { hovered = false; }}
>
  <!-- Soft grounded contact shadow disc so every ninja stands firmly on the dojo deck -->
  {#if shadowTex}
    <T.Mesh position={[0, 0.06, 0]} rotation.x={-Math.PI / 2} geometry={SHARED_SHADOW_GEO}>
      <T.MeshBasicMaterial map={shadowTex} transparent depthWrite={false} />
    </T.Mesh>
  {/if}

  <!-- Status chakra ring -->
  <T.Mesh bind:ref={ringMeshRef} position={[0, 0.11, 0]} rotation.x={-Math.PI / 2} geometry={SHARED_RING_GEO}>
    <T.MeshBasicMaterial
      bind:ref={ringMatRef}
      color={stateColor}
      transparent
      opacity={selected || hovered ? 0.95 : 0.45}
      side={THREE.DoubleSide}
    />
  </T.Mesh>

  <T.Group bind:ref={billboardGroupRef} position={[0, 0.12, 0]}>
    {#if spriteTex}
      <T.Mesh bind:ref={spriteMeshRef} position={[0, spriteHeight / 2, 0]}>
        <T.PlaneGeometry args={[spriteWidth, spriteHeight]} />
        <T.MeshBasicMaterial map={spriteTex} transparent alphaTest={0.08} side={THREE.DoubleSide} />
      </T.Mesh>
    {/if}

    {#if nameplateTex}
      <T.Mesh bind:ref={nameplateMeshRef} position={[0, spriteHeight + 1.28, 0]} geometry={SHARED_NAMEPLATE_GEO}>
        <T.MeshBasicMaterial map={nameplateTex} transparent depthWrite={false} side={THREE.DoubleSide} />
      </T.Mesh>
    {/if}
  </T.Group>
</T.Group>
