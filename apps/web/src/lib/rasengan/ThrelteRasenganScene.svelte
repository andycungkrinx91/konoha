<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { T, useTask, useThrelte } from '@threlte/core';
  import * as THREE from 'three';
  import {
    createCosmicOrbTexture,
    makeSupernovaBigBang,
    applyPaletteToSupernova
  } from './supernova.ts';
  import { makeCosmicUniverseStarfield, makeEnvironment } from './starfield.ts';
  import {
    makeCore,
    makeEnergyRibbons,
    makeParticles,
    resetParticle,
    makeRasenshuriken,
    applyPaletteToModel
  } from './geometry.ts';
  import {
    updateThemeTransition,
    updatePostLogin,
    updateLoginCycle
  } from './animator.ts';

  let {
    colors = ['#0369A1', '#0284C7', '#075985', '#0E7490'],
    mode = 'dark',
    isPostLogin = false,
    reducedMotion = false,
    onReady = (() => {}) as (handle: any) => void
  }: {
    colors?: string[];
    mode?: string;
    isPostLogin?: boolean;
    reducedMotion?: boolean;
    onReady?: (handle: any) => void;
  } = $props();

  const { scene, renderer } = useThrelte();

  let cameraRef = $state<THREE.PerspectiveCamera | undefined>(undefined);
  let ambientLightRef = $state<THREE.AmbientLight | undefined>(undefined);
  let keyLightRef = $state<THREE.PointLight | undefined>(undefined);
  let rimLightRef = $state<THREE.PointLight | undefined>(undefined);

  function parseColors(list: string[]) {
    const src = Array.isArray(list) && list.length > 0 ? list : ['#0369A1', '#0284C7', '#075985', '#0E7490'];
    const parsed = src.map((c) => new THREE.Color(c));
    while (parsed.length < 4) parsed.push(parsed[0].clone());
    return parsed;
  }

  const rootGroup = new THREE.Group();
  let disposed = false;

  // Shared animation context consumed by rasengan/animator.ts & window.backgroundScene.instance
  const ctx: Record<string, any> = {
    mode: 'dark',
    isLight: false,
    hexColors: parseColors(['#0369A1', '#0284C7', '#075985', '#0E7490']),
    isPostLogin: false,
    isThemeTransitioning: false,
    themeTransitionStartedAt: 0,
    themeTransitionDuration: 1.0,
    elapsed: 0,
    phase: 'CHARGING',
    lastReportedPhase: null as string | null,
    phaseDuration: 8.0,
    options: {
      autoLoop: true,
      onPhaseChange: null as ((phase: string) => void) | null
    },
    reducedMotion: false,
    camera: new THREE.PerspectiveCamera(42, 1, 0.1, 100),
    resetParticle(i: number, initial = false) {
      resetParticle(
        { positions: ctx.particlePositions, velocities: ctx.particleVelocities, seeds: ctx.particleSeeds },
        i,
        initial
      );
    },
    updatePalette(newColors: string[], nextMode: string | null = null) {
      if (newColors && newColors.length > 0) ctx.hexColors = parseColors(newColors);
      if (nextMode === 'light' || nextMode === 'dark') {
        ctx.mode = nextMode;
        ctx.isLight = nextMode === 'light';
      }
      applyPaletteToModel(ctx.modelMaterials, ctx.hexColors, ctx.isLight);
      applyPaletteToSupernova(
        {
          supernovaGroup: ctx.supernovaGroup,
          supernovaCore: ctx.supernovaCore,
          supernovaRings: ctx.supernovaRings,
          supernovaRays: ctx.supernovaRays,
          supernovaLightGlow: ctx.supernovaLightGlow,
          flash: ctx.flash
        },
        ctx.hexColors,
        ctx.isLight
      );
      const blend = ctx.isLight ? THREE.NormalBlending : THREE.AdditiveBlending;
      if (ctx.core) {
        ctx.core.material.color.copy(ctx.hexColors[0]);
        ctx.core.material.opacity = ctx.isLight ? 0.96 : 0.98;
      }
      if (ctx.coreGlow) {
        ctx.coreGlow.material.color.copy(ctx.hexColors[1]);
        ctx.coreGlow.material.blending = blend;
        ctx.coreGlow.material.opacity = ctx.isLight ? 0.45 : 0.24;
        ctx.coreGlow.material.needsUpdate = true;
      }
      if (ctx.outerGlow) {
        ctx.outerGlow.material.color.copy(ctx.hexColors[2]);
        ctx.outerGlow.material.blending = blend;
        ctx.outerGlow.material.opacity = ctx.isLight ? 0.25 : 0.09;
        ctx.outerGlow.material.needsUpdate = true;
      }
      if (ctx.ribbons) {
        ctx.ribbons.forEach((m: any, idx: number) => {
          m.material.color.copy(ctx.hexColors[idx % ctx.hexColors.length]);
          m.material.blending = blend;
          m.material.opacity = 0.92;
          m.material.needsUpdate = true;
        });
      }
      if (ctx.rings) {
        ctx.rings.forEach((r: any, idx: number) => {
          r.material.color.copy(ctx.hexColors[idx % ctx.hexColors.length]);
          r.material.blending = blend;
          r.material.opacity = ctx.isLight ? 0.75 : 0.65;
          r.material.needsUpdate = true;
        });
      }
      if (ctx.particles) {
        ctx.particles.material.color.copy(ctx.hexColors[1]);
        ctx.particles.material.blending = blend;
        ctx.particles.material.opacity = ctx.isLight ? 0.95 : 0.9;
        ctx.particles.material.needsUpdate = true;
      }
      if (ctx.flash) ctx.flash.color.copy(ctx.hexColors[3]);
      if (keyLightRef) keyLightRef.color.copy(ctx.hexColors[1]);
      if (rimLightRef) rimLightRef.color.copy(ctx.hexColors[2]);
      if (ambientLightRef) ambientLightRef.color.copy(ctx.hexColors[0]);
      if (ctx.stars?.material) ctx.stars.material.color.copy(ctx.hexColors[2]);
    },
    setPostLoginMode(postLogin: boolean) {
      ctx.isPostLogin = Boolean(postLogin);
      if (ctx.isPostLogin) {
        if (ctx.supernovaGroup) ctx.supernovaGroup.visible = false;
        if (ctx.flash) ctx.flash.intensity = 0;
        ctx.phase = 'COSMIC_ORBIT';
        if (ctx.rasenshurikenGroup) ctx.rasenshurikenGroup.scale.setScalar(4.2);
      } else {
        if (ctx.supernovaGroup) ctx.supernovaGroup.visible = true;
        ctx.phase = 'CHARGING';
        ctx.phaseDuration = 8.0;
        if (ctx.rasenshurikenGroup) ctx.rasenshurikenGroup.scale.setScalar(3.2);
      }
    },
    triggerThemeSupernova(newColors: string[], nextMode: string | null = null) {
      ctx.updatePalette(newColors, nextMode);
      ctx.isThemeTransitioning = true;
      ctx.themeTransitionStartedAt = performance.now();
      ctx.themeTransitionDuration = 1.0;
      if (ctx.supernovaGroup) ctx.supernovaGroup.visible = true;
    },
    playImpact() {
      ctx.elapsed = 0;
      ctx.phase = 'CHARGING';
      if (ctx.rasenshurikenGroup) ctx.rasenshurikenGroup.visible = true;
      if (ctx.supernovaCore) {
        ctx.supernovaCore.scale.setScalar(0.01);
        ctx.supernovaCore.material.opacity = 0;
      }
      if (ctx.supernovaRings) {
        ctx.supernovaRings.forEach((r: any) => {
          r.scale.setScalar(0.01);
          r.material.opacity = 0;
        });
      }
      if (ctx.supernovaRays) {
        ctx.supernovaRays.forEach((r: any) => {
          r.scale.setScalar(0.01);
          r.material.opacity = 0;
        });
      }
      if (ctx.flash) ctx.flash.intensity = 0;
      if (ctx.coreGroup) ctx.coreGroup.visible = !ctx.rasenshurikenModel;
    }
  };

  onMount(() => {
    ctx.mode = mode || 'dark';
    ctx.isLight = ctx.mode === 'light';
    ctx.hexColors = parseColors(colors);
    ctx.isPostLogin = Boolean(isPostLogin);
    ctx.reducedMotion = Boolean(reducedMotion);

    if (renderer) {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = ctx.isLight ? 1.05 : 1.22;
    }

    const env = makeEnvironment(rootGroup, ctx.hexColors, ctx.isLight, { transparent: true });
    if (env) {
      ctx.floor = env.floor;
      ctx.grid = env.grid;
      ctx.stars = env.stars;
    }

    ctx.orbTexture = createCosmicOrbTexture();
    const starfield = makeCosmicUniverseStarfield(rootGroup, ctx.orbTexture, ctx.isLight, ctx.hexColors);
    Object.assign(ctx, starfield);

    const coreObj = makeCore(rootGroup, ctx.hexColors, ctx.isLight);
    Object.assign(ctx, coreObj);

    const ribbonsObj = makeEnergyRibbons(rootGroup, ctx.hexColors, ctx.isLight, ctx.coreGroup);
    Object.assign(ctx, ribbonsObj);

    const particlesObj = makeParticles(rootGroup, ctx.hexColors, ctx.isLight);
    Object.assign(ctx, particlesObj);

    const supernovaObj = makeSupernovaBigBang(rootGroup, ctx.hexColors, ctx.isLight);
    Object.assign(ctx, supernovaObj);

    ctx.rasenshurikenGroup = makeRasenshuriken({
      scene: rootGroup,
      hexColors: ctx.hexColors,
      isLight: ctx.isLight,
      isPostLogin: ctx.isPostLogin,
      isDisposed: () => disposed,
      onLoaded: (loaded: any) => {
        ctx.rasenshurikenModel = loaded.scene;
        ctx.modelMaterials = loaded.modelMaterials;
        ctx.windNode = loaded.windNode;
        ctx.effectNode = loaded.effectNode;
        ctx.rasenganNode = loaded.rasenganNode;
        if (ctx.coreGroup) ctx.coreGroup.visible = false;
        if (ctx.ringGroup) ctx.ringGroup.visible = false;
      }
    });

    ctx.playImpact();
    ctx.setPostLoginMode(ctx.isPostLogin);
    onReady(ctx);
  });

  $effect(() => {
    if (cameraRef) ctx.camera = cameraRef;
  });

  $effect(() => {
    ctx.reducedMotion = Boolean(reducedMotion);
  });

  $effect(() => {
    ctx.updatePalette(colors, mode);
  });

  $effect(() => {
    ctx.setPostLoginMode(Boolean(isPostLogin));
  });

  useTask((delta) => {
    if (disposed || (typeof document !== 'undefined' && document.hidden)) return;
    const dt = Math.min(delta, 0.033);
    ctx.elapsed += dt;
    const t = ctx.elapsed;
    const rotMultiplier = ctx.reducedMotion ? 0.08 : 1;

    if (ctx.starfieldGroup) {
      ctx.starfieldGroup.rotation.y += dt * 0.008 * rotMultiplier;
      ctx.starfieldGroup.rotation.x += dt * 0.004 * rotMultiplier;
      ctx.starfieldGroup.rotation.z += dt * 0.003 * rotMultiplier;
      if (ctx.cosmicStars1?.material) ctx.cosmicStars1.material.opacity = (ctx.isLight ? 0.72 : 0.85) + Math.sin(t * 1.8) * 0.12;
      if (ctx.cosmicStars2?.material) ctx.cosmicStars2.material.opacity = (ctx.isLight ? 0.68 : 0.80) + Math.sin(t * 2.7 + 1.2) * 0.16;
      if (ctx.cosmicStars3?.material) ctx.cosmicStars3.material.opacity = (ctx.isLight ? 0.62 : 0.78) + Math.sin(t * 3.6 + 2.5) * 0.20;
    }

    if (ctx.isThemeTransitioning) {
      updateThemeTransition(ctx, dt, rotMultiplier);
    }
    if (ctx.isPostLogin) {
      updatePostLogin(ctx, dt, t, rotMultiplier);
    } else {
      updateLoginCycle(ctx, dt, t, rotMultiplier);
    }
  });

  onDestroy(() => {
    disposed = true;
    rootGroup.traverse((obj: any) => {
      obj.geometry?.dispose?.();
      if (Array.isArray(obj.material)) obj.material.forEach((m: any) => m.dispose?.());
      else obj.material?.dispose?.();
    });
    if (ctx.orbTexture) ctx.orbTexture.dispose?.();
    if (scene) scene.remove(rootGroup);
  });
</script>

<T.PerspectiveCamera bind:ref={cameraRef} makeDefault fov={42} near={0.1} far={100} position={[0, 0.35, 9.6]} />
<T.AmbientLight bind:ref={ambientLightRef} color={colors[0] || '#0369A1'} intensity={mode === 'light' ? 2.0 : 1.4} />
<T.PointLight bind:ref={keyLightRef} color={colors[1] || '#0284C7'} intensity={mode === 'light' ? 60 : 100} distance={18} position={[2, 2.5, 4]} />
<T.PointLight bind:ref={rimLightRef} color={colors[2] || '#075985'} intensity={mode === 'light' ? 50 : 75} distance={14} position={[-3, -1, 2]} />
<T is={rootGroup} />
