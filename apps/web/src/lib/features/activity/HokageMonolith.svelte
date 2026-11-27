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
  let crystalRotY = $state(0);
  let crystalBobY = $state(8.8);
  let outerRingRotZ = $state(0);
  let innerRingRotX = $state(0.5);
  let innerRingRotY = $state(0);

  const primaryHex = $derived(STATE_COLORS[villageState] || '#38bdf8');
  const isElevated = $derived(villageState === 'working' || villageState === 'needs_look');

  function createKonohaCrestTexture(): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 256, 256);
    const grad = ctx.createRadialGradient(128, 128, 12, 128, 128, 118);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.45)');
    grad.addColorStop(0.6, 'rgba(14, 165, 233, 0.16)');
    grad.addColorStop(1, 'rgba(14, 165, 233, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(128, 128, 118, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(128, 128, 86, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 10;
    ctx.beginPath();
    for (let i = 0; i <= 90; i += 1) {
      const t = i / 90;
      const angle = t * Math.PI * 3.1 - Math.PI * 0.4;
      const r = 8 + t * 44;
      const px = 128 + Math.cos(angle) * r;
      const py = 128 + Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(154, 78);
    ctx.lineTo(188, 60);
    ctx.moveTo(92, 164);
    ctx.lineTo(66, 188);
    ctx.stroke();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  const crestTexture = createKonohaCrestTexture();

  useTask((delta) => {
    if (reducedMotion) return;
    const speed = isElevated ? 1.55 : 0.85;
    elapsed += Math.min(0.05, delta) * speed;
    crystalRotY = elapsed * 0.75;
    crystalBobY = 8.8 + Math.sin(elapsed * 1.8) * 0.42;
    outerRingRotZ = elapsed * 0.48;
    innerRingRotY = -elapsed * 0.65;
    innerRingRotX = 0.55 + Math.sin(elapsed * 0.9) * 0.14;
  });

  onDestroy(() => {
    if (crestTexture) crestTexture.dispose();
  });
</script>

<T.Group
  position={[0, 0.9, 0]}
  onclick={(e: any) => {
    e?.stopPropagation?.();
    onSelectCommand();
  }}
>
  <!-- Stepped Obsidian Monolith Base -->
  <T.Mesh position={[0, 0.55, 0]}>
    <T.CylinderGeometry args={[4.4, 5.2, 1.1, 8]} />
    <T.MeshStandardMaterial color="#111827" roughness={0.42} metalness={0.62} />
  </T.Mesh>
  <T.Mesh position={[0, 1.35, 0]}>
    <T.CylinderGeometry args={[3.1, 3.8, 0.6, 8]} />
    <T.MeshStandardMaterial color="#1e293b" roughness={0.35} metalness={0.7} />
  </T.Mesh>

  <!-- Glowing Ground Rune Halo -->
  <T.Mesh position={[0, 1.14, 0]} rotation.x={-Math.PI / 2} rotation.z={outerRingRotZ}>
    <T.RingGeometry args={[4.6, 5.25, 32]} />
    <T.MeshBasicMaterial color={primaryHex} transparent opacity={0.62} side={THREE.DoubleSide} />
  </T.Mesh>

  <!-- Vertical Translucent Holographic Energy Beam -->
  <T.Mesh position={[0, 5.2, 0]}>
    <T.CylinderGeometry args={[1.25, 2.15, 7.6, 8, 1, true]} />
    <T.MeshBasicMaterial
      color={primaryHex}
      transparent
      opacity={isElevated ? 0.26 : 0.16}
      side={THREE.DoubleSide}
      depthWrite={false}
      blending={THREE.AdditiveBlending}
    />
  </T.Mesh>

  <!-- Central Levitating Chakra Crystal -->
  <T.Mesh position={[0, crystalBobY, 0]} rotation.y={crystalRotY}>
    <T.OctahedronGeometry args={[2.1, 0]} />
    <T.MeshStandardMaterial
      color={primaryHex}
      emissive={primaryHex}
      emissiveIntensity={isElevated ? 1.45 : 0.95}
      roughness={0.18}
      metalness={0.35}
      transparent
      opacity={0.9}
    />
  </T.Mesh>

  <!-- Dual Counter-Rotating Holographic Rune Rings -->
  <T.Mesh position={[0, crystalBobY, 0]} rotation.x={Math.PI / 2 - 0.25} rotation.z={outerRingRotZ}>
    <T.TorusGeometry args={[4.3, 0.11, 10, 48]} />
    <T.MeshBasicMaterial color={primaryHex} transparent opacity={0.82} />
  </T.Mesh>
  <T.Mesh position={[0, crystalBobY, 0]} rotation.x={innerRingRotX} rotation.y={innerRingRotY}>
    <T.TorusGeometry args={[3.35, 0.08, 10, 40]} />
    <T.MeshBasicMaterial color="#e0f2fe" transparent opacity={0.65} />
  </T.Mesh>

  <!-- Floating Konoha Emblem Crown -->
  {#if crestTexture}
    <T.Mesh position={[0, crystalBobY + 4.1, 0]} rotation.y={crystalRotY * 0.5}>
      <T.PlaneGeometry args={[4.4, 4.4]} />
      <T.MeshBasicMaterial
        map={crestTexture}
        transparent
        opacity={0.92}
        side={THREE.DoubleSide}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </T.Mesh>
  {/if}
</T.Group>
