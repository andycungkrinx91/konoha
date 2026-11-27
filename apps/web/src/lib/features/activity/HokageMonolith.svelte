<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask } from '@threlte/core';
  import * as THREE from 'three';
  import { STATE_COLORS, type AgentOperationalState } from './islandLayout.ts';

  let {
    villageState = 'standby' as AgentOperationalState,
    reducedMotion = false,
    onSelectCommand = (() => {}) as () => void
  }: {
    villageState?: AgentOperationalState;
    reducedMotion?: boolean;
    onSelectCommand?: () => void;
  } = $props();

  let elapsed = 0;
  let crystalRef = $state<THREE.Mesh | undefined>(undefined);
  let outerRingRef = $state<THREE.Mesh | undefined>(undefined);
  let innerRingRef = $state<THREE.Mesh | undefined>(undefined);
  let haloRef = $state<THREE.Mesh | undefined>(undefined);
  let crestRef = $state<THREE.Mesh | undefined>(undefined);

  const primaryHex = $derived(STATE_COLORS[villageState] || '#38bdf8');
  const isElevated = $derived(villageState === 'working' || villageState === 'needs_look');

  function createKonohaCrestTexture(): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 128, 128);
    const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 59);
    grad.addColorStop(0, 'rgba(251, 191, 36, 0.45)');
    grad.addColorStop(0.6, 'rgba(56, 189, 248, 0.18)');
    grad.addColorStop(1, 'rgba(14, 165, 233, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(64, 64, 59, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#fef3c7';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(64, 64, 43, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 5;
    ctx.beginPath();
    for (let i = 0; i <= 60; i += 1) {
      const t = i / 60;
      const angle = t * Math.PI * 3.1 - Math.PI * 0.4;
      const r = 4 + t * 22;
      const px = 64 + Math.cos(angle) * r;
      const py = 64 + Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(77, 39);
    ctx.lineTo(94, 30);
    ctx.moveTo(46, 82);
    ctx.lineTo(33, 94);
    ctx.stroke();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  const crestTexture = createKonohaCrestTexture();

  useTask((delta) => {
    if (reducedMotion) return;
    const speed = isElevated ? 1.55 : 0.82;
    elapsed += Math.min(0.05, delta) * speed;
    const bobY = 4.6 + Math.sin(elapsed * 1.8) * 0.34;

    if (crystalRef) {
      crystalRef.position.y = bobY;
      crystalRef.rotation.y = elapsed * 0.72;
    }
    if (outerRingRef) {
      outerRingRef.position.y = bobY;
      outerRingRef.rotation.z = elapsed * 0.48;
    }
    if (innerRingRef) {
      innerRingRef.position.y = bobY;
      innerRingRef.rotation.y = -elapsed * 0.65;
      innerRingRef.rotation.x = 0.55 + Math.sin(elapsed * 0.9) * 0.14;
    }
    if (haloRef) {
      haloRef.rotation.z = elapsed * 0.48;
    }
    if (crestRef) {
      crestRef.position.y = bobY + 3.2;
      crestRef.rotation.y = elapsed * 0.35;
    }
  });

  onDestroy(() => {
    if (crestTexture) crestTexture.dispose();
  });
</script>

<!-- Holographic Hokage War-Table Seal & Spinning Konoha Crest floating above the central dojo table -->
<T.Group
  position={[0, 1.85, 0]}
  onclick={(e: any) => {
    e?.stopPropagation?.();
    onSelectCommand();
  }}
>
  <T.Mesh bind:ref={haloRef} position={[0, 0.12, 0]} rotation.x={-Math.PI / 2}>
    <T.RingGeometry args={[3.1, 3.85, 24]} />
    <T.MeshBasicMaterial color={primaryHex} transparent opacity={0.62} side={THREE.DoubleSide} />
  </T.Mesh>

  <T.Mesh position={[0, 2.35, 0]}>
    <T.CylinderGeometry args={[0.9, 1.65, 4.4, 8, 1, true]} />
    <T.MeshBasicMaterial
      color={primaryHex}
      transparent
      opacity={isElevated ? 0.24 : 0.14}
      side={THREE.DoubleSide}
      depthWrite={false}
      blending={THREE.AdditiveBlending}
    />
  </T.Mesh>

  <T.Mesh bind:ref={crystalRef} position={[0, 4.6, 0]}>
    <T.OctahedronGeometry args={[1.35, 0]} />
    <T.MeshLambertMaterial color={primaryHex} emissive={primaryHex} emissiveIntensity={isElevated ? 1.25 : 0.85} />
  </T.Mesh>

  <T.Mesh bind:ref={outerRingRef} position={[0, 4.6, 0]} rotation.x={Math.PI / 2 - 0.25}>
    <T.TorusGeometry args={[2.95, 0.08, 8, 32]} />
    <T.MeshBasicMaterial color={primaryHex} transparent opacity={0.82} />
  </T.Mesh>

  <T.Mesh bind:ref={innerRingRef} position={[0, 4.6, 0]} rotation.x={0.55}>
    <T.TorusGeometry args={[2.25, 0.06, 8, 28]} />
    <T.MeshBasicMaterial color="#fef3c7" transparent opacity={0.7} />
  </T.Mesh>

  {#if crestTexture}
    <T.Mesh bind:ref={crestRef} position={[0, 7.8, 0]}>
      <T.PlaneGeometry args={[3.4, 3.4]} />
      <T.MeshBasicMaterial
        map={crestTexture}
        transparent
        opacity={0.94}
        side={THREE.DoubleSide}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </T.Mesh>
  {/if}
</T.Group>
