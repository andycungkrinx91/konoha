<script lang="ts">
  import { T, useThrelte } from '@threlte/core';
  import * as THREE from 'three';
  import {
    easeQuinticInOut,
    type CameraRailSpec,
    type EpisodeFrameState
  } from './threlteEpisodeDirector.ts';

  let {
    frameState,
    interactive = false,
    cameraRail = null as CameraRailSpec | null
  }: {
    frameState: EpisodeFrameState;
    interactive?: boolean;
    cameraRail?: CameraRailSpec | null;
  } = $props();

  const { camera } = useThrelte();

  const lookAtScratch = new THREE.Vector3(0, 0.94, 0);
  const dampedTarget = new THREE.Vector3(0, 0.94, 0);
  let hasInitializedTarget = false;

  function resolveRailPosition(state: EpisodeFrameState): [number, number, number] {
    if (!cameraRail || !Array.isArray(cameraRail.keyframes) || cameraRail.keyframes.length < 2) {
      return state.cameraPosition;
    }
    const u = cameraRail.easing === 'quintic'
      ? easeQuinticInOut(state.shotProgress)
      : Math.max(0, Math.min(1, state.shotProgress));
    const curve = new THREE.CatmullRomCurve3(
      cameraRail.keyframes.map((kf) => new THREE.Vector3(kf.position[0], kf.position[1], kf.position[2]))
    );
    const sampled = curve.getPointAt(u);
    return [
      sampled.x + state.shakeOffset[0],
      sampled.y + state.shakeOffset[1],
      sampled.z
    ];
  }

  export function applyCameraFrame(state: EpisodeFrameState, immediate = true): number {
    const cam = camera.current as THREE.PerspectiveCamera | undefined;
    if (!cam || !cam.isPerspectiveCamera) return 6;

    const pos = resolveRailPosition(state);
    cam.position.set(pos[0], pos[1], pos[2]);

    lookAtScratch.set(state.cameraTarget[0], state.cameraTarget[1], state.cameraTarget[2]);
    if (immediate || !hasInitializedTarget) {
      dampedTarget.copy(lookAtScratch);
      hasInitializedTarget = true;
    } else {
      dampedTarget.lerp(lookAtScratch, 0.18);
    }

    cam.lookAt(dampedTarget);
    cam.rotateZ((state.dutchDeg * Math.PI) / 180);

    if (Math.abs(cam.fov - state.fov) > 0.01) {
      cam.fov = state.fov;
      cam.updateProjectionMatrix();
    }

    return cam.position.length();
  }

  $effect(() => {
    applyCameraFrame(frameState, !interactive);
  });
</script>

<T.PerspectiveCamera makeDefault position={[0, 1.32, 6.2]} fov={42} near={0.1} far={1000} />
