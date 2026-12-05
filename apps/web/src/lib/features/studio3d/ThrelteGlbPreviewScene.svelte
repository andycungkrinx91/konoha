<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { T, useThrelte } from '@threlte/core';
  import { useGltf } from '@threlte/extras';
  import * as THREE from 'three';
  import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
  import { disposeObjectTree } from './threlteEpisodeDirector.ts';

  let {
    glbUrl = '/model.glb',
    backgroundHex = 0xeef2f7
  }: {
    glbUrl?: string;
    backgroundHex?: number;
  } = $props();

  const { renderer, scene, camera, autoRender } = useThrelte();
  const gltfLoader = useGltf();

  let keyLight = $state<THREE.DirectionalLight | undefined>(undefined);
  let fillLight = $state<THREE.DirectionalLight | undefined>(undefined);
  let activeModel = $state<THREE.Object3D | null>(null);
  const cachedScenes = new Set<THREE.Object3D>();
  let envRenderTarget: THREE.WebGLRenderTarget | null = null;
  let prevAutoRender = true;
  let loadGeneration = 0;
  let destroyed = false;

  function setWindowFlag(key: '__READY__' | '__ERROR__', value: unknown) {
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>)[key] = value;
    }
  }

  function frameAndRenderModel(root: THREE.Object3D) {
    const cam = camera.current as THREE.PerspectiveCamera | undefined;
    if (!cam || !cam.isPerspectiveCamera || !renderer || !scene) return;

    const box = new THREE.Box3().setFromObject(root);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const fitDistance = (maxDim / (2 * Math.tan((cam.fov * Math.PI) / 360))) * 1.35;
    const viewDir = new THREE.Vector3(0.62, 0.48, 0.78).normalize();

    cam.position.copy(center).addScaledVector(viewDir, fitDistance);
    cam.near = Math.max(fitDistance / 200, 0.01);
    cam.far = fitDistance * 20;
    cam.updateProjectionMatrix();
    cam.lookAt(center);

    for (const light of [keyLight, fillLight]) {
      if (!light) continue;
      const offsetDir = light.position.clone().sub(center);
      if (offsetDir.lengthSq() < 1e-6) offsetDir.set(1, 1, 1);
      light.position.copy(center).addScaledVector(offsetDir.normalize(), maxDim * 3 + 2);
      light.target.position.copy(center);
      if (!light.target.parent) scene.add(light.target);
    }

    renderer.setClearColor(backgroundHex, 1.0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.render(scene, cam);
  }

  async function loadGlbAsset(url: string) {
    const gen = ++loadGeneration;
    setWindowFlag('__READY__', false);
    setWindowFlag('__ERROR__', undefined);
    activeModel = null;

    const targetUrl = String(url || '').trim();
    if (!targetUrl) {
      setWindowFlag('__ERROR__', 'Missing GLB URL');
      return;
    }

    try {
      const gltf = await gltfLoader.load(targetUrl);
      cachedScenes.add(gltf.scene);
      if (gen !== loadGeneration || destroyed) return;
      activeModel = gltf.scene;
      await tick();
      if (gen !== loadGeneration || destroyed) return;
      frameAndRenderModel(gltf.scene);
      setWindowFlag('__READY__', true);
    } catch (err) {
      if (gen !== loadGeneration || destroyed) return;
      const msg = err instanceof Error ? err.message : String(err || 'GLTF load error');
      setWindowFlag('__ERROR__', msg);
    }
  }

  $effect(() => {
    if (!renderer || !scene) return;
    prevAutoRender = autoRender.current;
    autoRender.set(false);
    scene.background = new THREE.Color(backgroundHex);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envRenderTarget.texture;
    if ('environmentIntensity' in scene) {
      (scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity = 0.5;
    }
    roomEnv.dispose();
    pmrem.dispose();

    return () => {
      if (envRenderTarget) {
        envRenderTarget.dispose();
        envRenderTarget = null;
      }
    };
  });

  $effect(() => {
    if (!renderer || !scene || !camera.current) return;
    loadGlbAsset(glbUrl);
  });

  export function reloadGlb(nextUrl: string) {
    loadGlbAsset(nextUrl);
  }

  onDestroy(() => {
    destroyed = true;
    loadGeneration += 1;
    autoRender.set(prevAutoRender);
    if (activeModel) cachedScenes.add(activeModel);
    activeModel = null;
    for (const model of cachedScenes) {
      disposeObjectTree(model);
    }
    cachedScenes.clear();
    if (envRenderTarget) {
      envRenderTarget.dispose();
      envRenderTarget = null;
    }
  });
</script>

<T.PerspectiveCamera makeDefault position={[2.5, 2.0, 3.2]} fov={45} near={0.1} far={100} />
<T.HemisphereLight args={[0xffffff, 0xd7dde5, 0.45]} />
<T.DirectionalLight bind:ref={keyLight} color={0xffffff} intensity={2.4} position={[4, 8, 6]} />
<T.DirectionalLight bind:ref={fillLight} color={0xffffff} intensity={0.6} position={[-5, 4, -5]} />
{#if activeModel}
  <T is={activeModel} dispose={false} />
{/if}
