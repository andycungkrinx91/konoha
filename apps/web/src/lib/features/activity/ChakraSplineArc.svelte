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
  const BRIDGE_PLANKS = 18;

  const curve = $derived(
    new THREE.CatmullRomCurve3(
      route.controlPoints.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
      false,
      'catmullrom',
      0.5
    )
  );

  // Lower arched Japanese wooden sky-bridge curve connecting the two floating islands
  const bridgeCurve = $derived.by(() => {
    const pts = route.controlPoints;
    const p0 = new THREE.Vector3(pts[0][0], pts[0][1] - 0.9, pts[0][2]);
    const p3 = new THREE.Vector3(pts[3][0], pts[3][1] - 0.9, pts[3][2]);
    const midY = (p0.y + p3.y) * 0.5 + 3.2;
    const p1 = new THREE.Vector3().lerpVectors(p0, p3, 0.33);
    p1.y = midY;
    const p2 = new THREE.Vector3().lerpVectors(p0, p3, 0.67);
    p2.y = midY;
    return new THREE.CatmullRomCurve3([p0, p1, p2, p3], false, 'catmullrom', 0.5);
  });

  const tubeGeometry = $derived(new THREE.TubeGeometry(curve, 32, 0.28, 6, false));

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

  const plankGeometry = new THREE.BoxGeometry(2.8, 0.22, 1.05);
  const plankMaterial = new THREE.MeshLambertMaterial({ color: '#7c4a2b' });
  const railPostGeometry = new THREE.BoxGeometry(0.18, 0.85, 0.18);
  const railPostMaterial = new THREE.MeshLambertMaterial({ color: '#c42b23' });

  const pulseGeometry = new THREE.OctahedronGeometry(0.62, 0);
  const pulseMaterial = new THREE.MeshBasicMaterial({
    color: '#fef3c7',
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });

  let instancedRef = $state<THREE.InstancedMesh | undefined>(undefined);
  let plankMeshRef = $state<THREE.InstancedMesh | undefined>(undefined);
  let postMeshRef = $state<THREE.InstancedMesh | undefined>(undefined);
  const dummy = new THREE.Object3D();
  const samplePt = new THREE.Vector3();
  const nextPt = new THREE.Vector3();
  const upVec = new THREE.Vector3(0, 1, 0);
  const sideVec = new THREE.Vector3();
  const tangentVec = new THREE.Vector3();
  let elapsed = 0;

  const active = $derived(Boolean(handoff?.active));
  const pulseCount = $derived(Math.min(MAX_PULSES, Math.max(2, handoff?.pulseCount ?? 2)));
  const intensity = $derived(handoff?.intensity ?? 0.34);

  $effect(() => {
    tubeMaterial.uniforms.uColor.value.set(route.accent);
    tubeMaterial.uniforms.uIntensity.value = active ? Math.max(0.84, intensity) : 0.34;
    pulseMaterial.color.set(active ? '#fef3c7' : route.accent);
    pulseMaterial.opacity = active ? 0.95 : 0.5;
  });

  $effect(() => {
    const geom = tubeGeometry;
    return () => {
      geom.dispose();
    };
  });

  // Populate static Japanese sky-bridge planks + vermilion railing posts once per curve update
  $effect(() => {
    const bCurve = bridgeCurve;
    if (!plankMeshRef || !postMeshRef) return;
    let postIdx = 0;
    for (let i = 0; i < BRIDGE_PLANKS; i += 1) {
      const t = (i + 0.5) / BRIDGE_PLANKS;
      bCurve.getPointAt(t, samplePt);
      bCurve.getPointAt(Math.min(1, t + 0.015), nextPt);
      tangentVec.subVectors(nextPt, samplePt).normalize();
      sideVec.crossVectors(upVec, tangentVec).normalize();

      dummy.position.copy(samplePt);
      dummy.lookAt(nextPt);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      plankMeshRef.setMatrixAt(i, dummy.matrix);

      if (i % 3 === 1 && postIdx + 1 < BRIDGE_PLANKS) {
        for (const s of [-1.28, 1.28]) {
          dummy.position.copy(samplePt).addScaledVector(sideVec, s);
          dummy.position.y += 0.45;
          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          postMeshRef.setMatrixAt(postIdx, dummy.matrix);
          postIdx += 1;
        }
      }
    }
    for (let j = postIdx; j < BRIDGE_PLANKS; j += 1) {
      dummy.position.set(0, -9999, 0);
      dummy.scale.setScalar(0.001);
      dummy.updateMatrix();
      postMeshRef.setMatrixAt(j, dummy.matrix);
    }
    plankMeshRef.instanceMatrix.needsUpdate = true;
    postMeshRef.instanceMatrix.needsUpdate = true;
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
    plankGeometry.dispose();
    plankMaterial.dispose();
    railPostGeometry.dispose();
    railPostMaterial.dispose();
    pulseGeometry.dispose();
    pulseMaterial.dispose();
  });
</script>

<T.Group>
  <T.InstancedMesh
    bind:ref={plankMeshRef}
    args={[plankGeometry, plankMaterial, BRIDGE_PLANKS]}
    frustumCulled={false}
  />
  <T.InstancedMesh
    bind:ref={postMeshRef}
    args={[railPostGeometry, railPostMaterial, BRIDGE_PLANKS]}
    frustumCulled={false}
  />
  <T.Mesh geometry={tubeGeometry} material={tubeMaterial} />
  <T.InstancedMesh
    bind:ref={instancedRef}
    args={[pulseGeometry, pulseMaterial, MAX_PULSES]}
    frustumCulled={false}
  />
</T.Group>
