<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask } from '@threlte/core';
  import * as THREE from 'three';
  import type { IslandHandoffActivity, SplineRouteDefinition } from './islandLayout.ts';

  let {
    route,
    handoff = null as IslandHandoffActivity | null,
    reducedMotion = false
  }: {
    route: SplineRouteDefinition;
    handoff?: IslandHandoffActivity | null;
    reducedMotion?: boolean;
  } = $props();

  const MAX_PULSES = 10;

  const curve = $derived(
    new THREE.CatmullRomCurve3(
      route.controlPoints.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
      false,
      'catmullrom',
      0.5
    )
  );

  const tubeGeometry = $derived(new THREE.TubeGeometry(curve, 48, 0.34, 8, false));

  const tubeMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color('#38bdf8') },
      uIntensity: { value: 0.4 }
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        float wave = 0.5 + 0.5 * sin(vUv.x * 22.0 - uTime * 3.8);
        float core = pow(wave, 2.2);
        float edgeFade = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x);
        float alpha = (0.24 + core * 0.68) * uIntensity * edgeFade;
        gl_FragColor = vec4(uColor * (0.9 + core * 0.8), alpha);
      }
    `
  });

  const pulseGeometry = new THREE.OctahedronGeometry(0.68, 0);
  const pulseMaterial = new THREE.MeshBasicMaterial({
    color: '#e0f2fe',
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });

  let instancedRef = $state<THREE.InstancedMesh | undefined>(undefined);
  const dummy = new THREE.Object3D();
  const samplePt = new THREE.Vector3();
  let elapsed = 0;

  const active = $derived(Boolean(handoff?.active));
  const pulseCount = $derived(Math.min(MAX_PULSES, Math.max(2, handoff?.pulseCount ?? 2)));
  const intensity = $derived(handoff?.intensity ?? 0.34);

  $effect(() => {
    tubeMaterial.uniforms.uColor.value.set(route.accent);
    tubeMaterial.uniforms.uIntensity.value = active ? Math.max(0.82, intensity) : 0.36;
    pulseMaterial.color.set(active ? '#f8fafc' : route.accent);
    pulseMaterial.opacity = active ? 0.95 : 0.48;
  });

  $effect(() => {
    const geom = tubeGeometry;
    return () => {
      geom.dispose();
    };
  });

  useTask((delta) => {
    const dt = Math.min(0.05, delta);
    if (!reducedMotion) {
      elapsed += dt * (active ? 1.55 : 0.55);
      tubeMaterial.uniforms.uTime.value = elapsed;
    }
    if (!instancedRef) return;
    const count = reducedMotion ? 1 : pulseCount;
    for (let i = 0; i < MAX_PULSES; i += 1) {
      if (i >= count) {
        dummy.position.set(0, -9999, 0);
        dummy.scale.setScalar(0.001);
        dummy.updateMatrix();
        instancedRef.setMatrixAt(i, dummy.matrix);
        continue;
      }
      const phase = (elapsed * 0.32 + i / count) % 1;
      curve.getPointAt(phase, samplePt);
      dummy.position.copy(samplePt);
      const s = active ? 1.15 + Math.sin(phase * Math.PI) * 0.45 : 0.55;
      dummy.scale.setScalar(s);
      dummy.rotation.set(elapsed + i, elapsed * 1.3, 0);
      dummy.updateMatrix();
      instancedRef.setMatrixAt(i, dummy.matrix);
    }
    instancedRef.instanceMatrix.needsUpdate = true;
  });

  onDestroy(() => {
    tubeMaterial.dispose();
    pulseGeometry.dispose();
    pulseMaterial.dispose();
  });
</script>

<T.Group>
  <T.Mesh geometry={tubeGeometry} material={tubeMaterial} />
  <T.InstancedMesh
    bind:ref={instancedRef}
    args={[pulseGeometry, pulseMaterial, MAX_PULSES]}
    frustumCulled={false}
  />
</T.Group>
