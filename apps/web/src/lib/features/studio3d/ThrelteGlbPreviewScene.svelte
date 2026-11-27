<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useThrelte } from '@threlte/core';
  import * as THREE from 'three';
  import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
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

  let modelHost = $state<THREE.Group | undefined>(undefined);
  let keyLight = $state<THREE.DirectionalLight | undefined>(undefined);
  let fillLight = $state<THREE.DirectionalLight | undefined>(undefined);
  let activeModel: THREE.Object3D | null = null;
  let envRenderTarget: THREE.WebGLRenderTarget | null = null;
  let prevAutoRender = true;
  let loadGeneration = 0;

  function setWindowFlag(key: '__READY__' | '__ERROR__', value: unknown) {
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>)[key] = value;
    }
  }

  function clearActiveModel() {
    if (activeModel) {
      if (modelHost) modelHost.remove(activeModel);
      disposeObjectTree(activeModel);
      activeModel = null;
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

  function loadGlbAsset(url: string) {
    const gen = ++loadGeneration;
    setWindowFlag('__READY__', false);
    setWindowFlag('__ERROR__', undefined);
    clearActiveModel();

    const targetUrl = String(url || '').trim();
    if (!targetUrl) {
      setWindowFlag('__ERROR__', 'Missing GLB URL');
      return;
    }

    const loader = new GLTFLoader();
    loader.load(
      targetUrl,
      (gltf) => {
        if (gen !== loadGeneration || !modelHost) {
          disposeObjectTree(gltf.scene);
          return;
        }
        activeModel = gltf.scene;
        modelHost.add(gltf.scene);
        frameAndRenderModel(gltf.scene);
        setWindowFlag('__READY__', true);
      },
      undefined,
      (err) => {
        if (gen !== loadGeneration) return;
        const msg = err instanceof Error ? err.message : String(err || 'GLTFLoader error');
        setWindowFlag('__ERROR__', msg);
      }
    );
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
    if (!renderer || !scene || !modelHost || !camera.current) return;
    loadGlbAsset(glbUrl);
  });

  export function reloadGlb(nextUrl: string) {
    loadGlbAsset(nextUrl);
  }

  onDestroy(() => {
    loadGeneration += 1;
    autoRender.set(prevAutoRender);
    clearActiveModel();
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
<T.Group bind:ref={modelHost} />
