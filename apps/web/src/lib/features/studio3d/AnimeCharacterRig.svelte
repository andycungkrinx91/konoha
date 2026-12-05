<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T } from '@threlte/core';
  import * as THREE from 'three';
  import { getNinjaBySlug } from '#lib/shared/ui/ninjaRoster.ts';
  import { computeContainFit, resolveNinjaPoseUrl, smoothstep } from '#lib/shared/ui/ninjaKinematics.ts';
  import type { EvaluatedActorFrame } from './threlteEpisodeDirector.ts';

  let {
    actors = [] as EvaluatedActorFrame[],
    timeSec = 0,
    sceneType = 'dialogue'
  }: {
    actors?: EvaluatedActorFrame[];
    timeSec?: number;
    sceneType?: string;
  } = $props();

  const CROSSFADE_SEC = 0.2;
  const COMBAT_SCENE_RE = /\b(combat|action|duel|clash|fight|battle)\b/i;
  const COMBAT_POSE_KEYS = new Set(['action', 'dash', 'ult']);

  interface ActorTextureState {
    poseKey: string;
    currTex: THREE.Texture | null;
    currAspect: number;
    prevTex: THREE.Texture | null;
    prevAspect: number;
    blendStartTime: number;
    blendAlpha: number;
  }

  const textureLoader = new THREE.TextureLoader();
  const textureCache = new Map<string, { tex: THREE.Texture; aspect: number }>();
  const actorBlendMap = new Map<string, ActorTextureState>();

  let textureRevision = $state(0);

  function loadTextureCached(url: string): { tex: THREE.Texture; aspect: number } | null {
    if (!url) return null;
    const hit = textureCache.get(url);
    if (hit) return hit;
    const tex = textureLoader.load(url, (loaded) => {
      const img = loaded.image as { width?: number; height?: number } | undefined;
      const aspect = img && img.width && img.height ? img.width / img.height : 0.75;
      textureCache.set(url, { tex: loaded, aspect });
      textureRevision += 1;
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    const entry = { tex, aspect: 0.75 };
    textureCache.set(url, entry);
    return entry;
  }

  export function syncActors(nextActors: EvaluatedActorFrame[], nextTimeSec: number): void {
    const allowCombatPose = COMBAT_SCENE_RE.test(sceneType);
    for (const actor of nextActors) {
      const profile = getNinjaBySlug(actor.slug);
      const safePose = !allowCombatPose && COMBAT_POSE_KEYS.has(actor.poseKey)
        ? (actor.poseKey === 'action' ? 'walk' : 'front')
        : actor.poseKey;
      const url = resolveNinjaPoseUrl(profile, safePose);
      const loaded = loadTextureCached(url);
      let entry = actorBlendMap.get(actor.id);
      if (!entry) {
        entry = {
          poseKey: safePose,
          currTex: loaded?.tex || null,
          currAspect: loaded?.aspect || 0.75,
          prevTex: null,
          prevAspect: 0.75,
          blendStartTime: nextTimeSec - CROSSFADE_SEC,
          blendAlpha: 1
        };
        actorBlendMap.set(actor.id, entry);
      } else if (entry.poseKey !== safePose && loaded) {
        entry.prevTex = entry.currTex;
        entry.prevAspect = entry.currAspect;
        entry.currTex = loaded.tex;
        entry.currAspect = loaded.aspect;
        entry.poseKey = safePose;
        entry.blendStartTime = nextTimeSec;
        entry.blendAlpha = 0;
      } else if (loaded) {
        entry.currTex = loaded.tex;
        entry.currAspect = loaded.aspect;
      }
      const elapsedFade = Math.max(0, nextTimeSec - entry.blendStartTime);
      entry.blendAlpha = entry.prevTex && elapsedFade < CROSSFADE_SEC
        ? smoothstep(0, 1, elapsedFade / CROSSFADE_SEC)
        : 1;
      if (entry.blendAlpha >= 1) entry.prevTex = null;
    }
  }

  const rigEntries = $derived.by(() => {
    void textureRevision;
    syncActors(actors, timeSec);
    return actors.map((actor) => {
      const blend = actorBlendMap.get(actor.id);
      const currDims = computeContainFit(blend?.currAspect || 0.75, 2.2, 2.0);
      const prevDims = computeContainFit(blend?.prevAspect || 0.75, 2.2, 2.0);
      const areaProduct = Math.abs(actor.scaleX * actor.scaleY);
      const scaleY = Number.isFinite(actor.scaleY) && actor.scaleY > 0 ? actor.scaleY : 1;
      const scaleX = areaProduct > 0 && Number.isFinite(actor.scaleX) ? actor.scaleX : 1 / scaleY;
      return {
        actor,
        blend,
        currDims,
        prevDims,
        scaleX,
        scaleY
      };
    });
  });

  onDestroy(() => {
    for (const entry of textureCache.values()) {
      entry.tex.dispose();
    }
    textureCache.clear();
    actorBlendMap.clear();
  });
</script>

{#each rigEntries as item (item.actor.id)}
  <T.Group position={[item.actor.x, item.actor.y + 0.52, item.actor.z]} rotation.z={item.actor.rotZ}>
    {#if item.blend?.prevTex && item.blend.blendAlpha < 0.995}
      <T.Mesh position={[0, 0, -0.02]} scale={[item.actor.facing * item.scaleX, item.scaleY, 1]}>
        <T.PlaneGeometry args={[item.prevDims.w, item.prevDims.h]} />
        <T.MeshBasicMaterial
          map={item.blend.prevTex}
          transparent
          opacity={1 - item.blend.blendAlpha}
          alphaTest={0.02}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </T.Mesh>
    {/if}
    {#if item.blend?.currTex}
      <T.Mesh scale={[item.actor.facing * item.scaleX, item.scaleY, 1]}>
        <T.PlaneGeometry args={[item.currDims.w, item.currDims.h]} />
        <T.MeshBasicMaterial
          map={item.blend.currTex}
          transparent
          opacity={item.blend.blendAlpha}
          alphaTest={0.02}
          side={THREE.DoubleSide}
        />
      </T.Mesh>
    {/if}
  </T.Group>
{/each}
