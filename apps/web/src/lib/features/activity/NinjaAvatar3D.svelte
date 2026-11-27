<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask, useThrelte } from '@threlte/core';
  import * as THREE from 'three';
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
  const loader = new THREE.TextureLoader();

  const slug = $derived(normalizeNinjaSlug(node?.key || node?.id));
  const slot = $derived(AGENT_ISLAND_SLOTS[slug] || AGENT_ISLAND_SLOTS.sannin);
  const ninja = $derived(getNinjaBySlug(slug));
  const opState = $derived<AgentOperationalState>(resolveAgentOperationalState(node));
  const stateColor = $derived(STATE_COLORS[opState]);
  const isWorking = $derived(opState === 'working');
  const activeTool = $derived(String(node?.last_tool || node?.tool || '').trim());
  const spriteUrl = $derived(isWorking ? ninja.workSrc : ninja.frontSrc);

  let spriteTex = $state<THREE.Texture | null>(null);
  let loadedUrl = '';
  let spriteAspect = $state(0.76);
  let hovered = $state(false);

  let billboardGroupRef = $state<THREE.Group | undefined>(undefined);
  let breathScaleY = $state(1);
  let bounceY = $state(0);
  let ringPulseScale = $state(1);
  let ringPulseOpacity = $state(0.65);
  let elapsed = 0;

  const phaseSeed = $derived(
    slug.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) * 0.17
  );

  function buildNameplateTexture(
    label: string,
    state: AgentOperationalState,
    toolText: string,
    isSel: boolean
  ): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const accent = STATE_COLORS[state];
    ctx.clearRect(0, 0, 320, 96);

    ctx.fillStyle = 'rgba(7, 11, 22, 0.9)';
    ctx.strokeStyle = isSel ? '#f8fafc' : accent;
    ctx.lineWidth = isSel ? 4 : 2.5;
    ctx.beginPath();
    ctx.roundRect(8, 8, 304, 80, 14);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 28px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label.slice(0, 18), 160, toolText ? 34 : 48);

    if (toolText) {
      ctx.fillStyle = accent;
      ctx.font = '700 18px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText(toolText.slice(0, 22), 160, 66);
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
    const prev = nameplateTex;
    nameplateTex = nextTex;
    if (prev) prev.dispose();
  });

  $effect(() => {
    const url = spriteUrl;
    if (!url || url === loadedUrl) return;
    loadedUrl = url;
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        const img = tex.image as { width?: number; height?: number } | undefined;
        if (img?.width && img?.height) {
          spriteAspect = img.width / img.height;
        }
        const prev = spriteTex;
        spriteTex = tex;
        if (prev && prev !== tex) prev.dispose();
      },
      undefined,
      (err) => {
        console.warn(`[NinjaAvatar3D] Failed to load sprite ${url}:`, err);
      }
    );
  });

  const spriteHeight = 5.6;
  const spriteWidth = $derived(Math.min(5.2, Math.max(3.2, spriteHeight * spriteAspect)));

  useTask((delta) => {
    if (billboardGroupRef && camera.current) {
      const camPos = camera.current.position;
      const worldPos = new THREE.Vector3();
      billboardGroupRef.getWorldPosition(worldPos);
      billboardGroupRef.rotation.y = Math.atan2(camPos.x - worldPos.x, camPos.z - worldPos.z);
    }
    if (reducedMotion) {
      breathScaleY = 1;
      bounceY = 0;
      ringPulseScale = 1;
      ringPulseOpacity = 0.72;
      return;
    }
    elapsed += Math.min(0.05, delta);
    const t = elapsed + phaseSeed;
    if (isWorking) {
      breathScaleY = 1.015 + Math.sin(t * 5.2) * 0.032;
      bounceY = Math.abs(Math.sin(t * 4.4)) * 0.34;
      ringPulseScale = 1.0 + Math.sin(t * 3.8) * 0.14;
      ringPulseOpacity = 0.62 + 0.32 * Math.sin(t * 3.8);
    } else {
      breathScaleY = 1.015 + Math.sin((t * Math.PI * 2) / 3.0) * 0.015;
      bounceY = 0;
      ringPulseScale = opState === 'waiting_for_user' || opState === 'needs_look'
        ? 1.0 + Math.sin(t * 3.2) * 0.1
        : 1.0;
      ringPulseOpacity = opState === 'standby' ? 0.38 : 0.78;
    }
  });

  onDestroy(() => {
    if (spriteTex) spriteTex.dispose();
    if (nameplateTex) nameplateTex.dispose();
  });
</script>

<T.Group
  position={[slot.localPosition[0], slot.localPosition[1], slot.localPosition[2]]}
  onclick={(e: any) => {
    e?.stopPropagation?.();
    onSelectNode(node);
  }}
  onpointerenter={() => { hovered = true; }}
  onpointerleave={() => { hovered = false; }}
>
  <!-- 3D Pedestal Base -->
  <T.Mesh position={[0, 0.22, 0]}>
    <T.CylinderGeometry args={[2.1, 2.45, 0.44, 20]} />
    <T.MeshStandardMaterial color="#111827" roughness={0.42} metalness={0.62} />
  </T.Mesh>

  <!-- Pulsing Operational Status Ground Ring -->
  <T.Mesh position={[0, 0.48, 0]} rotation.x={-Math.PI / 2} scale={[ringPulseScale, ringPulseScale, 1]}>
    <T.RingGeometry args={[2.15, 2.75, 28]} />
    <T.MeshBasicMaterial
      color={stateColor}
      transparent
      opacity={selected || hovered ? 0.95 : ringPulseOpacity}
      side={THREE.DoubleSide}
    />
  </T.Mesh>

  <!-- Miniature Illuminated Station Desk -->
  <T.Group position={[slot.deskOffset[0], slot.deskOffset[1], slot.deskOffset[2]]} rotation.y={slot.deskYaw}>
    <T.Mesh position={[0, 0.42, 0]}>
      <T.BoxGeometry args={[2.6, 0.85, 1.15]} />
      <T.MeshStandardMaterial color="#1e293b" roughness={0.45} metalness={0.55} />
    </T.Mesh>
    <T.Mesh position={[0, 1.28, -0.25]}>
      <T.BoxGeometry args={[1.9, 0.92, 0.12]} />
      <T.MeshStandardMaterial
        color={stateColor}
        emissive={stateColor}
        emissiveIntensity={isWorking ? 1.45 : 0.55}
        roughness={0.25}
      />
    </T.Mesh>
  </T.Group>

  <!-- Living 2.5D Billboard Ninja Sprite + Floating Nameplate -->
  <T.Group bind:ref={billboardGroupRef} position={[0, 0.46, 0]}>
    {#if spriteTex}
      <T.Mesh position={[0, spriteHeight / 2 + bounceY, 0]} scale={[1, breathScaleY, 1]}>
        <T.PlaneGeometry args={[spriteWidth, spriteHeight]} />
        <T.MeshBasicMaterial
          map={spriteTex}
          transparent
          alphaTest={0.08}
          side={THREE.DoubleSide}
        />
      </T.Mesh>
    {/if}

    {#if nameplateTex}
      <T.Mesh position={[0, spriteHeight + 1.35 + bounceY * 0.4, 0]}>
        <T.PlaneGeometry args={[5.6, 1.68]} />
        <T.MeshBasicMaterial
          map={nameplateTex}
          transparent
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </T.Mesh>
    {/if}
  </T.Group>
</T.Group>
