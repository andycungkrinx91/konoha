<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask, useThrelte } from '@threlte/core';
  import { OrbitControls } from '@threlte/extras';
  import * as THREE from 'three';
  import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
  import { ensureValidToken } from '#lib/shared/api/index.ts';

  const TURNAROUND_VIEWS = [
    { key: 'front', dir: [0, 0, 1] },
    { key: 'side', dir: [1, 0, 0] },
    { key: 'back', dir: [0, 0, -1] },
    { key: 'top', dir: [0, 1, 0] }
  ];

  const PRESETS: Record<string, { bg: number; ambient: [number, number]; key: [number, number]; fill: [number, number] }> = {
    studio: { bg: 0x0f172a, ambient: [0xffffff, 0.8], key: [0xffffff, 2.0], fill: [0x38bdf8, 1.0] },
    sunset: { bg: 0x1a0b1e, ambient: [0xffedd5, 0.6], key: [0xf97316, 2.4], fill: [0xc084fc, 1.2] },
    cyberpunk: { bg: 0x060913, ambient: [0x06b6d4, 0.5], key: [0x06b6d4, 2.2], fill: [0xf43f5e, 1.8] }
  };

  let {
    glbUrl = null as string | null,
    liveKey = 0,
    wireframe = false,
    autoRotate = false,
    lightingPreset = 'studio',
    fourViewEnabled = false,
    resetSeq = 0,
    onLoadingChange = (() => {}) as (loading: boolean) => void,
    onErrorChange = (() => {}) as (msg: string | null) => void
  } = $props();

  const { scene, renderer, size } = useThrelte();

  let cameraRef = $state<THREE.PerspectiveCamera | undefined>(undefined);
  let controlsRef = $state<any>(undefined);
  let currentModel = $state<THREE.Object3D | null>(null);
  let loadSeq = 0;

  const activePreset = $derived(PRESETS[lightingPreset] || PRESETS.studio);

  function disposeObjectTree(root: THREE.Object3D) {
    root.traverse((child: any) => {
      if (child.geometry) child.geometry.dispose();
      if (!child.material) return;
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      mats.forEach((mat: any) => {
        if (mat.map) mat.map.dispose();
        mat.dispose();
      });
    });
  }

  function applyWireframeFlag(model: THREE.Object3D | null, enabled: boolean) {
    if (!model) return;
    model.traverse((child: any) => {
      if (!child.isMesh || !child.material) return;
      if (Array.isArray(child.material)) {
        child.material.forEach((m: any) => { m.wireframe = enabled; });
      } else {
        child.material.wireframe = enabled;
      }
    });
  }

  function resetCameraPosition() {
    if (cameraRef) {
      cameraRef.position.set(0, 1.5, 3.5);
    }
    if (controlsRef?.target) {
      controlsRef.target.set(0, 0.7, 0);
      controlsRef.update?.();
    }
  }

  async function loadGlb(url: string, preserveCamera = false) {
    const seq = ++loadSeq;
    onLoadingChange(true);
    onErrorChange(null);

    const fetchUrl = url.includes('?') ? `${url}&_t=${Date.now()}` : `${url}?_t=${Date.now()}`;
    try {
      const token = await ensureValidToken();
      const response = await fetch(fetchUrl, {
        credentials: 'same-origin',
        headers: token ? { 'X-Konoha-Web-Token': token } : {}
      });
      if (!response.ok) {
        throw new Error(`fetch for "${fetchUrl}" responded with ${response.status}: ${response.statusText}`);
      }
      const buffer = await response.arrayBuffer();
      if (seq !== loadSeq) return;
      const loader = new GLTFLoader();
      loader.parse(
        buffer,
        '',
        (gltf) => {
          if (seq !== loadSeq) return;
          if (currentModel) disposeObjectTree(currentModel);
          const model = gltf.scene;
          const bbox = new THREE.Box3().setFromObject(model);
          const center = bbox.getCenter(new THREE.Vector3());
          const dims = bbox.getSize(new THREE.Vector3());
          const maxDim = Math.max(dims.x, dims.y, dims.z) || 1;
          const scale = 1.8 / maxDim;

          model.scale.set(scale, scale, scale);
          model.position.sub(center.multiplyScalar(scale));
          model.position.y += (dims.y * scale) / 2;
          model.traverse((child: any) => {
            if (!child.isMesh) return;
            child.castShadow = true;
            child.receiveShadow = true;
          });
          applyWireframeFlag(model, wireframe);
          currentModel = model;
          if (!preserveCamera) resetCameraPosition();
          onLoadingChange(false);
        },
        (err: any) => {
          if (seq !== loadSeq) return;
          onLoadingChange(false);
          onErrorChange(`Failed to load 3D model: ${err?.message || 'Parse error'}`);
        }
      );
    } catch (err: any) {
      if (seq !== loadSeq) return;
      onLoadingChange(false);
      onErrorChange(`Failed to load 3D model: ${err?.message || 'Network or parse error'}`);
    }
  }

  $effect(() => {
    if (scene) {
      scene.background = new THREE.Color(fourViewEnabled ? 0xd4d4d8 : activePreset.bg);
    }
  });

  $effect(() => {
    applyWireframeFlag(currentModel, wireframe);
  });

  $effect(() => {
    const url = glbUrl;
    const key = liveKey;
    if (url) {
      loadGlb(url, Boolean(currentModel) && key > 0);
    }
  });

  $effect(() => {
    if (resetSeq > 0) resetCameraPosition();
  });

  // Render 4-view orthographic-style turnaround split when enabled
  useTask(() => {
    if (!fourViewEnabled || !renderer || !scene || !cameraRef) return;
    const w = $size.width || 600;
    const h = $size.height || 500;
    const plotW = Math.floor(w / 4);
    const savedPos = cameraRef.position.clone();
    renderer.setScissorTest(true);
    TURNAROUND_VIEWS.forEach((view, index) => {
      const left = index * plotW;
      const width = index === TURNAROUND_VIEWS.length - 1 ? w - left : plotW;
      cameraRef!.position.set(view.dir[0] * 4.2, view.dir[1] * 4.2 + (view.dir[1] === 0 ? 1.0 : 0), view.dir[2] * 4.2);
      cameraRef!.lookAt(0, 0.7, 0);
      cameraRef!.updateMatrixWorld();
      renderer.setViewport(left, 0, width, h);
      renderer.setScissor(left, 0, width, h);
      renderer.render(scene, cameraRef!);
    });
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
    cameraRef.position.copy(savedPos);
  });

  onDestroy(() => {
    loadSeq += 1;
    if (currentModel) {
      disposeObjectTree(currentModel);
      currentModel = null;
    }
  });
</script>

<T.PerspectiveCamera bind:ref={cameraRef} makeDefault fov={45} near={0.1} far={1000} position={[0, 1.5, 3.5]}>
  <OrbitControls
    bind:ref={controlsRef}
    enableDamping
    dampingFactor={0.05}
    enabled={!fourViewEnabled}
    autoRotate={autoRotate && !fourViewEnabled}
    autoRotateSpeed={2.0}
    target={[0, 0.7, 0]}
  />
</T.PerspectiveCamera>

{#if !fourViewEnabled}
  <T.GridHelper args={[10, 20, 0x0284c7, 0x1e293b]} position={[0, -0.01, 0]} />
{/if}

<T.AmbientLight color={activePreset.ambient[0]} intensity={activePreset.ambient[1]} />
<T.DirectionalLight color={activePreset.key[0]} intensity={activePreset.key[1]} position={[5, 10, 7]} />
<T.DirectionalLight color={activePreset.fill[0]} intensity={activePreset.fill[1]} position={[-5, 5, -5]} />
<T.DirectionalLight color={0x818cf8} intensity={1.5} position={[0, 8, -8]} />

{#if currentModel}
  <T is={currentModel} />
{/if}
