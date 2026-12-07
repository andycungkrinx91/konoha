<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { T, useTask, useThrelte } from '@threlte/core';
  import { OrbitControls, useGltf } from '@threlte/extras';
  import * as THREE from 'three';
  import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
  import { ensureValidToken } from '#lib/shared/api/index.ts';
  import {
    applyAnimeShadingMode,
    createAnimeToonGradient,
    createInvertedHullOutlineMaterial,
    lerpCameraPose,
    resolveCameraPreset,
    resolveStudioPreset,
    type StudioCameraPresetId,
    type StudioLightingPresetId
  } from './animeStudioShaders.ts';

  const TURNAROUND_VIEWS = [
    { key: 'front', dir: [0, 0, 1] },
    { key: 'side', dir: [1, 0, 0] },
    { key: 'back', dir: [0, 0, -1] },
    { key: 'top', dir: [0, 1, 0] }
  ];

  let {
    glbUrl = null as string | null,
    liveKey = 0,
    wireframe = false,
    autoRotate = false,
    celShading = true,
    inkOutline = true,
    lightingPreset = 'anime-cel' as StudioLightingPresetId,
    cameraPreset = 'hero' as StudioCameraPresetId,
    fourViewEnabled = false,
    resetSeq = 0,
    onLoadingChange = (() => {}) as (loading: boolean) => void,
    onErrorChange = (() => {}) as (msg: string | null) => void,
    onStatsChange = (() => {}) as (stats: { triangleCount: number; vertexCount: number }) => void
  } = $props();

  const { scene, renderer, size } = useThrelte();
  const gltfLoader = useGltf();

  let cameraRef = $state<THREE.PerspectiveCamera | undefined>(undefined);
  let controlsRef = $state<any>(undefined);
  let currentModel = $state<THREE.Object3D | null>(null);
  let prototypeGroupRef = $state<THREE.Group | undefined>(undefined);
  let rimLightRef = $state<THREE.DirectionalLight | undefined>(undefined);
  let haloMeshRef = $state<THREE.Mesh | undefined>(undefined);
  let envRenderTarget: THREE.WebGLRenderTarget | null = null;
  let loadSeq = 0;
  let fetchController: AbortController | null = null;

  let transitionActive = false;
  let desiredCamPos: [number, number, number] = [1.6, 1.45, 3.35];
  let desiredCamTarget: [number, number, number] = [0, 0.72, 0];

  let elapsed = 0;

  const toonGradient = createAnimeToonGradient(4);
  const outlineMat = createInvertedHullOutlineMaterial(0x090d16, 0.022);

  const activePreset = $derived(resolveStudioPreset(lightingPreset));

  function disposeObjectTree(root: THREE.Object3D) {
    const pbrSlots = ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap'] as const;
    const disposedTextures = new Set<THREE.Texture>();
    const disposeMat = (m: any) => {
      if (!m) return;
      if (m.userData?.__isAnimeToon) {
        m.dispose();
        return;
      }
      for (const slot of pbrSlots) {
        const tex = m[slot];
        if (tex && typeof tex.dispose === 'function' && !disposedTextures.has(tex)) {
          disposedTextures.add(tex);
          tex.dispose();
        }
      }
      m.dispose();
    };
    root.traverse((child: any) => {
      if (child.userData?.__animeOutline) return;
      if (child.geometry) child.geometry.dispose();
      const orig = child.userData?.__origMaterial;
      const toon = child.userData?.__toonMaterial;
      if (toon) {
        (Array.isArray(toon) ? toon : [toon]).forEach(disposeMat);
      }
      if (orig) {
        (Array.isArray(orig) ? orig : [orig]).forEach(disposeMat);
      } else if (child.material) {
        (Array.isArray(child.material) ? child.material : [child.material]).forEach(disposeMat);
      }
    });
  }

  function requestSmoothCamera(presetId: StudioCameraPresetId) {
    const pose = resolveCameraPreset(presetId);
    desiredCamPos = [...pose.position];
    desiredCamTarget = [...pose.target];
    transitionActive = true;
  }

  async function loadGlb(url: string, preserveCamera = false) {
    const seq = ++loadSeq;
    if (fetchController) {
      fetchController.abort();
      fetchController = null;
    }
    const controller = new AbortController();
    fetchController = controller;

    onLoadingChange(true);
    onErrorChange(null);

    const fetchUrl = url.includes('?') ? `${url}&_t=${Date.now()}` : `${url}?_t=${Date.now()}`;
    try {
      const token = await ensureValidToken();
      if (seq !== loadSeq || controller.signal.aborted) return;
      const response = await fetch(fetchUrl, {
        credentials: 'same-origin',
        headers: token ? { 'X-Konoha-Web-Token': token } : {},
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`fetch for "${fetchUrl}" responded with ${response.status}: ${response.statusText}`);
      }
      const buffer = await response.arrayBuffer();
      if (seq !== loadSeq || controller.signal.aborted) return;
      if (fetchController === controller) fetchController = null;

      const blob = new Blob([buffer], { type: 'model/gltf-binary' });
      const blobUrl = URL.createObjectURL(blob);
      let gltf;
      try {
        gltf = await gltfLoader.load(blobUrl);
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
      if (seq !== loadSeq) {
        disposeObjectTree(gltf.scene);
        return;
      }
      const prevModel = untrack(() => currentModel);
      if (prevModel) disposeObjectTree(prevModel);
      const model = gltf.scene;
      const bbox = new THREE.Box3().setFromObject(model);
      const center = bbox.getCenter(new THREE.Vector3());
      const dims = bbox.getSize(new THREE.Vector3());
      const maxDim = Math.max(dims.x, dims.y, dims.z) || 1;
      const scale = 1.8 / maxDim;

      model.scale.set(scale, scale, scale);
      model.position.sub(center.multiplyScalar(scale));
      model.position.y += (dims.y * scale) / 2;
      let parsedTris = 0;
      let parsedVerts = 0;
      model.traverse((child: any) => {
        if (!child.isMesh) return;
        child.castShadow = true;
        child.receiveShadow = true;
        const geom = child.geometry;
        const posAttr = geom?.attributes?.position;
        if (posAttr && Number.isFinite(posAttr.count)) {
          parsedVerts += posAttr.count;
          parsedTris += geom.index ? Math.floor(geom.index.count / 3) : Math.floor(posAttr.count / 3);
        }
      });
      if (parsedTris > 0 || parsedVerts > 0) {
        onStatsChange({ triangleCount: parsedTris, vertexCount: parsedVerts });
      }
      applyAnimeShadingMode(model, {
        celShading,
        inkOutline,
        wireframe,
        gradientMap: toonGradient,
        outlineMaterial: outlineMat
      });
      currentModel = model;
      if (!preserveCamera) requestSmoothCamera(cameraPreset);
      onLoadingChange(false);
    } catch (err: any) {
      if (fetchController === controller) fetchController = null;
      if (seq !== loadSeq || controller.signal.aborted || err?.name === 'AbortError') return;
      onLoadingChange(false);
      onErrorChange(`Failed to load 3D model: ${err?.message || 'Network or parse error'}`);
    }
  }

  $effect(() => {
    if (!renderer || !scene) return;
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envRenderTarget.texture;
    if ('environmentIntensity' in scene) {
      (scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity = 0.55;
    }
    roomEnv.dispose();
    pmrem.dispose();

    return () => {
      if (scene && envRenderTarget && scene.environment === envRenderTarget.texture) {
        scene.environment = null;
      }
      if (envRenderTarget) {
        envRenderTarget.dispose();
        envRenderTarget = null;
      }
    };
  });

  $effect(() => {
    if (scene) {
      scene.background = new THREE.Color(fourViewEnabled ? 0xd4d4d8 : activePreset.bg);
    }
    if (outlineMat.uniforms?.uColor?.value) {
      outlineMat.uniforms.uColor.value.setHex(activePreset.outlineHex);
    }
  });

  $effect(() => {
    const targetRoot = currentModel || prototypeGroupRef || null;
    applyAnimeShadingMode(targetRoot, {
      celShading,
      inkOutline,
      wireframe,
      gradientMap: toonGradient,
      outlineMaterial: outlineMat
    });
  });

  $effect(() => {
    const url = glbUrl;
    const key = liveKey;
    // Untrack currentModel so assigning it on parse completion never re-triggers loadGlb.
    const activeModel = untrack(() => currentModel);
    if (url) {
      loadGlb(url, Boolean(activeModel) && key > 0);
    } else {
      loadSeq += 1;
      if (fetchController) {
        fetchController.abort();
        fetchController = null;
      }
      if (activeModel) {
        disposeObjectTree(activeModel);
        currentModel = null;
      }
    }
  });

  $effect(() => {
    const _seq = resetSeq;
    requestSmoothCamera(cameraPreset);
  });

  // Smooth orbit camera transitions, dynamic studio rim lighting, prototype idle motion, and 4-view turnaround
  useTask((delta) => {
    const dt = Math.min(delta, 0.05);
    elapsed += dt;

    // Update Three.js transforms directly to avoid 60fps reactive signal writes.
    if (rimLightRef) {
      rimLightRef.position.x = Math.sin(elapsed * 0.65) * 4.2;
      rimLightRef.position.z = -6.8 + Math.cos(elapsed * 0.65) * 1.4;
    }

    if (!currentModel && prototypeGroupRef) {
      prototypeGroupRef.rotation.y = elapsed * 0.65;
      prototypeGroupRef.position.y = 0.88 + Math.sin(elapsed * 2.1) * 0.08;
      if (haloMeshRef) haloMeshRef.rotation.z = -elapsed * 0.9;
    }

    if (transitionActive && !fourViewEnabled && cameraRef && controlsRef?.target) {
      const alpha = 1 - Math.exp(-dt * 7.5);
      const finished = lerpCameraPose(cameraRef.position, controlsRef.target, desiredCamPos, desiredCamTarget, alpha);
      controlsRef.update?.();
      if (finished) transitionActive = false;
    }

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
      cameraRef!.lookAt(0, 0.72, 0);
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
    if (fetchController) {
      fetchController.abort();
      fetchController = null;
    }
    if (currentModel) {
      disposeObjectTree(currentModel);
      currentModel = null;
    }
    if (envRenderTarget) {
      envRenderTarget.dispose();
      envRenderTarget = null;
    }
    toonGradient.dispose();
    outlineMat.dispose();
  });
</script>

<T.PerspectiveCamera bind:ref={cameraRef} makeDefault fov={44} near={0.1} far={1000} position={[1.6, 1.45, 3.35]}>
  <OrbitControls
    bind:ref={controlsRef}
    enableDamping
    dampingFactor={0.06}
    enabled={!fourViewEnabled}
    autoRotate={autoRotate && !fourViewEnabled}
    autoRotateSpeed={1.85}
    target={[0, 0.72, 0]}
    onstart={() => { transitionActive = false; }}
  />
</T.PerspectiveCamera>

{#if !fourViewEnabled}
  <T.GridHelper args={[10, 20, activePreset.gridPrimary, activePreset.gridSecondary]} position={[0, -0.01, 0]} />
{/if}

<!-- Dynamic Declarative Threlte Studio Lighting Rig -->
<T.AmbientLight color={activePreset.ambient[0]} intensity={activePreset.ambient[1]} />
<T.HemisphereLight args={[activePreset.hemi[0], activePreset.hemi[1], activePreset.hemi[2]]} />
<T.DirectionalLight color={activePreset.key[0]} intensity={activePreset.key[1]} position={activePreset.key[2]} />
<T.DirectionalLight color={activePreset.fill[0]} intensity={activePreset.fill[1]} position={activePreset.fill[2]} />
<T.DirectionalLight
  bind:ref={rimLightRef}
  color={activePreset.rim[0]}
  intensity={activePreset.rim[1]}
  position={[0, activePreset.rim[2][1], -7.5]}
/>

{#if currentModel}
  <T is={currentModel} />
{:else}
  <!-- Declarative Threlte Cel-Shaded Yamanaka Prototype Totem when no GLB is loaded yet -->
  <T.Group bind:ref={prototypeGroupRef} position={[0, 0.88, 0]} rotation={[0, 0, 0]}>
    <T.Mesh>
      <T.IcosahedronGeometry args={[0.52, 1]} />
      <T.MeshStandardMaterial color="#38bdf8" roughness={0.28} metalness={0.35} />
    </T.Mesh>
    <T.Mesh bind:ref={haloMeshRef} rotation={[Math.PI / 2.6, 0, 0]}>
      <T.TorusGeometry args={[0.84, 0.06, 16, 48]} />
      <T.MeshStandardMaterial color="#f472b6" roughness={0.22} metalness={0.5} />
    </T.Mesh>
    <T.Mesh position={[0, -0.68, 0]}>
      <T.CylinderGeometry args={[0.42, 0.56, 0.16, 24]} />
      <T.MeshStandardMaterial color="#6366f1" roughness={0.35} metalness={0.4} />
    </T.Mesh>
  </T.Group>
{/if}
