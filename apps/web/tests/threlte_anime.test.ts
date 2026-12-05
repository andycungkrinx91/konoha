#!/usr/bin/env node
/**
 * Unit & architectural contract tests for Threlte 2D anime kinematics & sprite pipelines:
 *  - Verifies @threlte/core and @threlte/extras are installed and SvelteKit SSR bundles them
 *  - Verifies zero imperative `new THREE.WebGLRenderer` or `new GLTFLoader` instances remain in apps/web/src/
 *  - Verifies all 9 ninjas ship all 10 WebP poses (front, q34, walk, crouch, jump, fall, dash, work, ult, vfx = 90)
 *    plus Kage 3 depth layers (93 total valid WebPs)
 *  - Verifies 60fps evaluateNinjaKinematics across idle, run, jump (crouch->launch->apex->fall->landing),
 *    combat (coil->dash->strike->ult->evade), reducedMotion, and invalid/negative inputs
 *  - Verifies distortion-free computeContainFit aspect ratios and smooth dual-plane cross-fade (zero slideshow snap)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { NINJA_ROSTER, getNinjaById, type NinjaProfile } from '../src/lib/shared/ui/ninjaRoster.ts';
import {
  normalizeMotionMode,
  smoothstep,
  computeContainFit,
  resolveNinjaPoseUrl,
  evaluateNinjaKinematics
} from '../src/lib/shared/ui/ninjaKinematics.ts';
import {
  STUDIO_LIGHT_PRESETS,
  CAMERA_ANGLE_PRESETS,
  resolveStudioPreset,
  resolveCameraPreset,
  createAnimeToonGradient,
  createInvertedHullOutlineMaterial,
  applyAnimeShadingMode,
  lerpCameraPose
} from '../src/lib/features/studio3d/animeStudioShaders.ts';
import {
  DEFAULT_EPISODE_SPEC,
  normalizeEpisodeSpec,
  inferVfxTheme,
  easeQuinticInOut,
  evaluateEpisodeFrame,
  disposeObjectTree
} from '../src/lib/features/studio3d/threlteEpisodeDirector.ts';
import {
  shouldUseNinjaSpriteStage,
  resolveShotFraming,
  analyzePromptVisuals
} from '../src/lib/features/studio3d/promptArtAnalyzer.ts';
import {
  extractSvgDepthLayers,
  computeAnimeCameraMotionPlan,
  isLowDetailPrimitiveSvg
} from '../src/lib/features/studio3d/animeLayeredMotion.ts';
import { resolvePromptAnimeCast } from '../src/lib/features/studio3d/animeCharacterArtRenderer.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');
const STATIC_NINJAS = path.join(WEB_ROOT, 'static', 'ninjas');

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.(svelte|ts|js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function makeTrackedTexture(onDispose: () => void): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  const origDispose = tex.dispose.bind(tex);
  tex.dispose = () => {
    onDispose();
    origDispose();
  };
  return tex;
}

const pkg = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, 'package.json'), 'utf8')) as {
  devDependencies: Record<string, string>;
  dependencies?: Record<string, string>;
};
assert.ok(pkg.devDependencies['@threlte/core'], '@threlte/core must be installed in apps/web devDependencies');
assert.ok(pkg.devDependencies['@threlte/extras'], '@threlte/extras must be installed in apps/web devDependencies');
assert.deepEqual(Object.keys(pkg.dependencies || {}), [], 'apps/web runtime dependencies must stay empty');

const viteCfg = fs.readFileSync(path.join(WEB_ROOT, 'vite.config.ts'), 'utf8');
assert.ok(viteCfg.includes("'@threlte/core'") && viteCfg.includes("'@threlte/extras'"), 'vite.config.ts must include Threlte in ssr.noExternal');

// Legacy imperative RasenganScene.ts must be gone and zero imperative WebGLRenderer or GLTFLoader instances may remain
assert.equal(fs.existsSync(path.join(SRC_ROOT, 'lib/RasenganScene.ts')), false, 'Imperative RasenganScene.ts must be replaced by Threlte');
const srcFiles = walkFiles(SRC_ROOT);
const imperativeRenderers: string[] = [];
const imperativeGltfLoaders: string[] = [];
for (const file of srcFiles) {
  const src = fs.readFileSync(file, 'utf8');
  if (/new\s+THREE\.WebGLRenderer\s*\(/.test(src)) {
    imperativeRenderers.push(path.relative(WEB_ROOT, file));
  }
  if (/new\s+(?:THREE\.)?GLTFLoader\s*\(/.test(src)) {
    imperativeGltfLoaders.push(path.relative(WEB_ROOT, file));
  }
}
assert.deepEqual(imperativeRenderers, [], `Found imperative THREE.WebGLRenderer instead of Threlte <Canvas>: ${imperativeRenderers.join(', ')}`);
assert.deepEqual(imperativeGltfLoaders, [], `Found imperative new GLTFLoader instead of @threlte/extras useGltf(): ${imperativeGltfLoaders.join(', ')}`);

// Verify Threlte declarative scenes exist, import @threlte/core, and stay <= 700 lines
for (const rel of [
  'lib/features/activity/FloatingVillageCanvas.svelte',
  'lib/features/activity/FloatingVillageScene.svelte',
  'lib/features/studio3d/ThreeViewport.svelte',
  'lib/features/studio3d/ThreeViewportScene.svelte',
  'lib/shared/ui/ThrelteNinja2DStage.svelte',
  'lib/shared/ui/ThrelteNinja2DScene.svelte'
]) {
  const abs = path.join(SRC_ROOT, rel);
  assert.ok(fs.existsSync(abs), `Missing Threlte component: ${rel}`);
  const content = fs.readFileSync(abs, 'utf8');
  assert.ok(content.includes('@threlte/core'), `${rel} must import from @threlte/core`);
  const lineCount = content.split('\n').length;
  assert.ok(lineCount <= 700, `${rel} exceeds 700-line cap (${lineCount} lines)`);
}

// Verify ThrelteNinja2DScene uses continuous kinematics + dual-plane cross-fade (no discrete slideshow timer)
const sceneSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/shared/ui/ThrelteNinja2DScene.svelte'), 'utf8');
assert.ok(sceneSrc.includes('evaluateNinjaKinematics'), 'ThrelteNinja2DScene must drive motion via evaluateNinjaKinematics');
assert.ok(sceneSrc.includes('prevTex') && sceneSrc.includes('currTex') && sceneSrc.includes('blendAlpha'), 'ThrelteNinja2DScene must cross-fade between prevTex and currTex planes');
assert.equal(/frameIndex\s*=\s*\(frameIndex\s*\+\s*1\)/.test(sceneSrc), false, 'ThrelteNinja2DScene must not use robotic discrete frameIndex snapping');

// Verify all 9 ninjas ship all 10 WebP animation assets (90 files) + Kage 3 depth layers (93 total)
const WEBP_RIFF = [0x52, 0x49, 0x46, 0x46];
type PoseFieldKey = keyof Pick<
  NinjaProfile,
  'frontSrc' | 'actionSrc' | 'walkSrc' | 'crouchSrc' | 'jumpSrc' | 'fallSrc' | 'dashSrc' | 'workSrc' | 'ultSrc' | 'vfxSrc'
>;
const REQUIRED_POSE_KEYS: PoseFieldKey[] = [
  'frontSrc',
  'actionSrc',
  'walkSrc',
  'crouchSrc',
  'jumpSrc',
  'fallSrc',
  'dashSrc',
  'workSrc',
  'ultSrc',
  'vfxSrc'
];
let checkedAssets = 0;
for (const ninja of NINJA_ROSTER) {
  for (const key of REQUIRED_POSE_KEYS) {
    const abs = path.join(STATIC_NINJAS, path.basename(ninja[key]));
    assert.ok(fs.existsSync(abs), `Missing 2D anime asset ${ninja.id}.${key}: ${abs}`);
    const bytes = fs.readFileSync(abs);
    assert.ok(bytes.length > 2000 && bytes.length < 180000, `${path.basename(abs)} size ${bytes.length} out of range`);
    assert.deepEqual(Array.from(bytes.subarray(0, 4)), WEBP_RIFF, `${path.basename(abs)} must be valid WebP`);
    checkedAssets += 1;
  }
}

const kage = getNinjaById('03_kage');
assert.ok(kage.depthLayers, '03_kage must expose 07_DEPTH_LAYERS parallax assets');
for (const layerUrl of [kage.depthLayers.bg, kage.depthLayers.mid, kage.depthLayers.fg]) {
  const abs = path.join(STATIC_NINJAS, path.basename(layerUrl));
  assert.ok(fs.existsSync(abs), `Missing Kage depth layer: ${abs}`);
  const bytes = fs.readFileSync(abs);
  assert.deepEqual(Array.from(bytes.subarray(0, 4)), WEBP_RIFF, `${path.basename(abs)} must be valid WebP`);
  checkedAssets += 1;
}
assert.equal(checkedAssets, 93, 'Expected 93 verified 2D ninja WebP sprites & depth layers');

// Verify distortion-free aspect containment across wide & tall sprites
const tallFit = computeContainFit(169 / 460, 2.42, 1.98);
assert.ok(Math.abs(tallFit.w / tallFit.h - 169 / 460) < 1e-6, 'Tall sprite aspect ratio must be preserved exactly');
assert.ok(tallFit.w <= 2.4201 && tallFit.h <= 1.9801, 'Tall sprite must fit inside stage bounds');
const wideFit = computeContainFit(480 / 258, 2.42, 1.98);
assert.ok(Math.abs(wideFit.w / wideFit.h - 480 / 258) < 1e-6, 'Wide combat sprite aspect ratio must be preserved exactly');
assert.ok(wideFit.w <= 2.4201 && wideFit.h <= 1.9801, 'Wide combat sprite must fit inside stage bounds');

// Verify smoothstep & mode normalization
assert.equal(smoothstep(0, 1, -1), 0);
assert.equal(smoothstep(0, 1, 0.5), 0.5);
assert.equal(smoothstep(0, 1, 2), 1);
assert.equal(normalizeMotionMode('patrol'), 'run');
assert.equal(normalizeMotionMode('jump'), 'jump');
assert.equal(normalizeMotionMode('dash'), 'combat');
assert.equal(normalizeMotionMode('unknown'), 'idle');

// Verify continuous 60fps kinematics across all 4 modes
const idleA = evaluateNinjaKinematics('idle', 0.2, 0, 0, false);
const idleB = evaluateNinjaKinematics('idle', 0.9, 0, 0, false);
assert.equal(idleA.poseKey, 'front');
assert.notEqual(idleA.y, idleB.y, 'Idle breathing must smoothly animate vertical elevation');

const runFwd = evaluateNinjaKinematics('run', 0.35, 0, 0, false);
const runBack = evaluateNinjaKinematics('run', 2.2, 0, 0, false);
assert.equal(runFwd.facing, 1);
assert.equal(runBack.facing, -1, 'Run sprint must smoothly reverse facing across lateral traverse');
assert.ok(runFwd.afterimageOpacity > 0.15, 'Sprint must emit velocity-trailing speed afterimages');

// Full parabolic Jump/Fall physics cycle (2.2s period)
const jumpCrouch = evaluateNinjaKinematics('jump', 0.16, 0, 0, false);
const jumpApex = evaluateNinjaKinematics('jump', 1.1, 0, 0, false);
const jumpFall = evaluateNinjaKinematics('jump', 1.58, 0, 0, false);
const jumpLand = evaluateNinjaKinematics('jump', 2.02, 0, 0, false);
assert.equal(jumpCrouch.poseKey, 'crouch', 'Jump anticipation must enter crouch coil');
assert.ok(jumpCrouch.scaleY < 0.95, 'Jump crouch must compress vertical scale');
assert.ok(jumpApex.y > 0.7, `Jump apex must reach parabolic peak height (got ${jumpApex.y})`);
assert.equal(jumpApex.poseKey, 'jump');
assert.equal(jumpFall.poseKey, 'fall', 'Descending jump arc must transition into falling pose');
assert.ok(jumpFall.vy < 0, 'Falling phase must have downward velocity');
assert.equal(jumpLand.phaseLabel, 'Landing Impact');
assert.ok(jumpLand.scaleY < 0.9, 'Landing impact must apply squash deformation');

// Combat dash & strike kinematics (2.6s period)
const combatDash = evaluateNinjaKinematics('combat', 0.72, 0, 0, false);
const combatStrike = evaluateNinjaKinematics('combat', 1.25, 0, 0, false);
const combatUlt = evaluateNinjaKinematics('combat', 1.72, 0, 0, false);
assert.equal(combatDash.poseKey, 'dash');
assert.ok(combatDash.afterimageOpacity > 0.4, 'Shadow Dash must produce strong motion afterimages');
assert.equal(combatStrike.poseKey, 'work');
assert.equal(combatUlt.poseKey, 'ult');

// Reduced motion & invalid/negative input safety
const reduced = evaluateNinjaKinematics('jump', 1.1, 0.8, -0.5, true);
assert.equal(reduced.x, 0);
assert.equal(reduced.y, 0);
assert.equal(reduced.afterimageOpacity, 0);
assert.equal(reduced.phaseLabel, 'Reduced Motion');
const safeInvalid = evaluateNinjaKinematics('bogus-mode', Number.NaN, Number.POSITIVE_INFINITY, -99, false);
assert.equal(safeInvalid.poseKey, 'front');
assert.ok(Number.isFinite(safeInvalid.x) && Number.isFinite(safeInvalid.y));

// Pose resolution across all 9 pose keys + fallback safety
const sannin = getNinjaById('01_sannin');
assert.equal(resolveNinjaPoseUrl(sannin, 'front'), sannin.frontSrc);
assert.equal(resolveNinjaPoseUrl(sannin, 'crouch'), sannin.crouchSrc);
assert.equal(resolveNinjaPoseUrl(sannin, 'jump'), sannin.jumpSrc);
assert.equal(resolveNinjaPoseUrl(sannin, 'fall'), sannin.fallSrc);
assert.equal(resolveNinjaPoseUrl(sannin, 'dash'), sannin.dashSrc);
assert.equal(resolveNinjaPoseUrl(sannin, 'work'), sannin.workSrc);
assert.equal(resolveNinjaPoseUrl(sannin, 'ult'), sannin.ultSrc);
assert.equal(resolveNinjaPoseUrl(sannin, 'unknown-pose'), sannin.frontSrc, 'Unknown pose key must safely fall back to frontSrc');

// Verify Yamanaka Threlte 3D anime shaders, cel-shading toggle, inverted-hull outline, lighting & orbit camera presets
assert.deepEqual(Object.keys(STUDIO_LIGHT_PRESETS), ['studio', 'anime-cel', 'sunset', 'cyberpunk']);
assert.deepEqual(Object.keys(CAMERA_ANGLE_PRESETS), ['hero', 'front', 'side', 'back', 'top']);
assert.equal(resolveStudioPreset('anime-cel').id, 'anime-cel');
assert.equal(resolveStudioPreset('unknown-preset').id, 'studio');
assert.equal(resolveCameraPreset('side').id, 'side');
assert.equal(resolveCameraPreset('invalid-angle').id, 'hero');

const toonGrad = createAnimeToonGradient(4);
assert.equal(toonGrad.image.width, 4, 'Toon gradient DataTexture must have 4 cel bands');
assert.equal(toonGrad.minFilter, THREE.NearestFilter, 'Toon gradient must use NearestFilter for crisp anime cel bands');

const outlineMat = createInvertedHullOutlineMaterial(0x090d16, 0.025);
assert.equal(outlineMat.side, THREE.BackSide, 'Inverted-hull ink outline shader must render BackSide');
assert.ok(outlineMat.vertexShader.includes('normalize(normal)'), 'Outline vertex shader must extrude along mesh normals');

const testGroup = new THREE.Group();
const origMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8 });
const testMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), origMat);
testGroup.add(testMesh);

applyAnimeShadingMode(testGroup, {
  celShading: true,
  inkOutline: true,
  wireframe: false,
  gradientMap: toonGrad,
  outlineMaterial: outlineMat
});
assert.ok(testMesh.material instanceof THREE.MeshToonMaterial, 'Cel-shading mode must swap MeshStandardMaterial to MeshToonMaterial');
const outlineChild = testMesh.children.find((c) => c.userData?.__animeOutline);
assert.ok(outlineChild && outlineChild.visible, 'Ink outline mode must attach visible inverted-hull outline child mesh');

applyAnimeShadingMode(testGroup, {
  celShading: false,
  inkOutline: false,
  wireframe: true,
  gradientMap: toonGrad,
  outlineMaterial: outlineMat
});
assert.equal(testMesh.material, origMat, 'Disabling cel-shading must restore original PBR material non-destructively');
assert.equal(origMat.wireframe, true, 'Wireframe toggle must propagate to active material');
assert.equal(outlineChild.visible, false, 'Disabling ink outline must hide outline mesh');

// Smooth orbit camera lerp convergence
const camPos = new THREE.Vector3(0, 0, 5);
const camTarget = new THREE.Vector3(0, 0, 0);
let converged = false;
for (let step = 0; step < 60; step++) {
  if (lerpCameraPose(camPos, camTarget, [3.85, 0.95, 0], [0, 0.72, 0], 0.2)) {
    converged = true;
    break;
  }
}
assert.equal(converged, true, 'lerpCameraPose must converge cleanly onto target orbit angle');
assert.ok(Math.abs(camPos.x - 3.85) < 1e-4 && Math.abs(camTarget.y - 0.72) < 1e-4);

// Verify studio3d viewport stays strictly 3D-only (no 2D anime stage mixing) & <= 700 lines
const viewportSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/ThreeViewport.svelte'), 'utf8');
const viewportSceneSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/ThreeViewportScene.svelte'), 'utf8');
assert.equal(viewportSrc.includes('ThrelteNinja2DStage') || viewportSrc.includes('Split 2D + 3D'), false, 'ThreeViewport must remain strictly 3D-only without 2D anime mixing');
assert.ok(viewportSrc.includes('ThreeViewportScene') && viewportSrc.includes('viewport-toggle-cel') && viewportSrc.includes('viewport-toggle-outline'), 'ThreeViewport must expose 3D scene, cel-shade, and ink-outline toggles');
assert.ok(viewportSrc.includes('syncedTurnaroundMode') && viewportSrc.includes('aria-pressed={fourViewEnabled}'), 'ThreeViewport turnaroundMode effect must track prop changes without reverting user 4-View toggles');
assert.ok(viewportSceneSrc.includes('untrack(() => currentModel)'), 'ThreeViewportScene GLB load effect must untrack currentModel to prevent infinite fetch/parse loops');
assert.ok(viewportSceneSrc.includes('AbortController') && viewportSceneSrc.includes('disposeObjectTree(gltf.scene)'), 'ThreeViewportScene must abort superseded GLB fetches and dispose superseded parsed scenes');
for (const rel of [
  'lib/features/studio3d/animeStudioShaders.ts',
  'lib/features/studio3d/Model3DDesign.svelte',
  'lib/features/studio3d/SynthesisModal.svelte'
]) {
  const lines = fs.readFileSync(path.join(SRC_ROOT, rel), 'utf8').split('\n').length;
  assert.ok(lines <= 700, `${rel} exceeds 700-line cap (${lines} lines)`);
}

toonGrad.dispose();
outlineMat.dispose();
testMesh.geometry.dispose();
origMat.dispose();

// Yamanaka 2D Cinematic Anime modular Threlte Episode components, Director, GLB Preview & Route checks
assert.equal(
  fs.existsSync(path.join(SRC_ROOT, 'lib/features/studio3d/ThrelteEpisodeStage.svelte')),
  false,
  'Superseded monolithic ThrelteEpisodeStage.svelte must be removed'
);
assert.equal(
  fs.existsSync(path.join(SRC_ROOT, 'lib/features/studio3d/ThrelteEpisodeScene.svelte')),
  false,
  'Superseded monolithic ThrelteEpisodeScene.svelte must be removed'
);

const MODULAR_ANIME_COMPONENTS = [
  'lib/features/studio3d/AnimeEpisodeStage.svelte',
  'lib/features/studio3d/AnimeEpisodeScene.svelte',
  'lib/features/studio3d/AnimeCameraDirector.svelte',
  'lib/features/studio3d/AnimeLightingRig.svelte',
  'lib/features/studio3d/AnimeEnvironmentStage.svelte',
  'lib/features/studio3d/AnimeCharacterRig.svelte',
  'lib/features/studio3d/AnimeVfxEmitter.svelte',
  'lib/features/studio3d/AnimePostComposer.svelte'
];

for (const rel of [
  'lib/features/studio3d/threlteEpisodeAssets.ts',
  'lib/features/studio3d/threlteEpisodeDirector.ts',
  'lib/features/studio3d/animeLayeredMotion.ts',
  'lib/features/studio3d/promptArtRenderer.ts',
  ...MODULAR_ANIME_COMPONENTS,
  'lib/features/studio3d/ThrelteGlbPreviewScene.svelte',
  'lib/features/studio3d/ThrelteGlbPreviewStage.svelte',
  'routes/3d/episode/+page.svelte',
  'routes/3d/preview/+page.svelte'
]) {
  const abs = path.join(SRC_ROOT, rel);
  assert.ok(fs.existsSync(abs), `Missing Yamanaka Threlte module: ${rel}`);
  const src = fs.readFileSync(abs, 'utf8');
  const lineCount = src.split('\n').length;
  assert.ok(lineCount <= 700, `${rel} exceeds 700-line cap (${lineCount} lines)`);
  assert.equal(/new\s+THREE\.WebGLRenderer\s*\(/.test(src), false, `${rel} must not instantiate WebGLRenderer`);
  if (rel.endsWith('.svelte')) {
    assert.equal(/^\s*\$:/m.test(src), false, `${rel} must use Svelte 5 runes only (no $: reactive labels)`);
  }
  if (MODULAR_ANIME_COMPONENTS.includes(rel)) {
    assert.ok(src.includes('@threlte/core'), `${rel} must import from @threlte/core`);
  }
}

const glbPreviewSceneSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/ThrelteGlbPreviewScene.svelte'), 'utf8');
assert.ok(glbPreviewSceneSrc.includes('@threlte/core') && glbPreviewSceneSrc.includes('@threlte/extras') && glbPreviewSceneSrc.includes('useGltf') && glbPreviewSceneSrc.includes('<T is={activeModel}') && glbPreviewSceneSrc.includes('RoomEnvironment') && glbPreviewSceneSrc.includes('__READY__') && glbPreviewSceneSrc.includes('__ERROR__'), 'ThrelteGlbPreviewScene must use declarative Threlte + @threlte/extras useGltf + <T is={activeModel}> + RoomEnvironment + __READY__/__ERROR__');
const glbPreviewStageSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/ThrelteGlbPreviewStage.svelte'), 'utf8');
assert.ok(glbPreviewStageSrc.includes('@threlte/core') && glbPreviewStageSrc.includes('renderMode="manual"'), 'ThrelteGlbPreviewStage must mount declarative Threlte <Canvas renderMode="manual">');

const episodeRouteSrc = fs.readFileSync(path.join(SRC_ROOT, 'routes/3d/episode/+page.svelte'), 'utf8');
assert.ok(episodeRouteSrc.includes('AnimeEpisodeStage'), 'routes/3d/episode/+page.svelte must mount AnimeEpisodeStage');

const animeStageSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimeEpisodeStage.svelte'), 'utf8');
assert.ok(
  animeStageSrc.includes('data-testid="anime-episode-stage"')
    && animeStageSrc.includes('__loadEpisodeSpec')
    && animeStageSrc.includes('__renderFrame')
    && animeStageSrc.includes('ACESFilmicToneMapping'),
  'AnimeEpisodeStage must mount Threlte Canvas with anime-episode-stage testid and __loadEpisodeSpec/__renderFrame'
);
assert.ok(
  animeStageSrc.includes('mix-blend-difference')
    && animeStageSrc.includes('episode-letterbox-top')
    && animeStageSrc.includes('data-testid="episode-subtitle"')
    && animeStageSrc.includes('activeSubtitle'),
  'AnimeEpisodeStage must include 2.39:1 letterbox bars, 1-frame impact flash, and synchronized subtitle overlay'
);

const animeSceneSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimeEpisodeScene.svelte'), 'utf8');
for (const childName of [
  'AnimeCameraDirector',
  'AnimeLightingRig',
  'AnimeEnvironmentStage',
  'AnimeCharacterRig',
  'AnimeVfxEmitter',
  'AnimePostComposer'
]) {
  assert.ok(animeSceneSrc.includes(childName), `AnimeEpisodeScene must compose ${childName}`);
}
assert.ok(
  animeSceneSrc.includes('evaluateEpisodeFrame')
    && animeSceneSrc.includes('useTask')
    && animeSceneSrc.includes('renderDeterministicFrame')
    && animeSceneSrc.includes('skyboxUrl={frameState.skyboxUrl}')
    && animeSceneSrc.includes('backdropPlates={frameState.backdropPlates}')
    && animeSceneSrc.includes('cameraX={frameState.cameraPosition[0]}')
    && animeSceneSrc.includes('cameraY={frameState.cameraPosition[1]}'),
  'AnimeEpisodeScene must orchestrate evaluateEpisodeFrame, useTask, renderDeterministicFrame, and pass skybox/parallax props'
);

const animeCameraSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimeCameraDirector.svelte'), 'utf8');
assert.ok(
  animeCameraSrc.includes('T.PerspectiveCamera')
    && animeCameraSrc.includes('CatmullRomCurve3')
    && animeCameraSrc.includes('rotateZ')
    && animeCameraSrc.includes('far={1000}'),
  'AnimeCameraDirector must manage declarative PerspectiveCamera (far >= 450 for skybox), CatmullRomCurve3 rail, and Dutch tilt'
);

const animeLightSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimeLightingRig.svelte'), 'utf8');
assert.ok(
  animeLightSrc.includes('T.AmbientLight') && animeLightSrc.includes('T.HemisphereLight') && animeLightSrc.includes('T.DirectionalLight') && animeLightSrc.includes('FogExp2'),
  'AnimeLightingRig must drive declarative lights and FogExp2 from STUDIO_LIGHT_PRESETS'
);

const animeEnvSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimeEnvironmentStage.svelte'), 'utf8');
assert.ok(
  animeEnvSrc.includes('applyAnimeShadingMode')
    && animeEnvSrc.includes('disposeObjectTree')
    && animeEnvSrc.includes('renderOrder={100}')
    && animeEnvSrc.includes('T.SphereGeometry args={[450, 32, 32]}')
    && animeEnvSrc.includes('THREE.BackSide')
    && animeEnvSrc.includes('parallaxFactor')
    && animeEnvSrc.includes('loadedTextures')
    && animeEnvSrc.includes('textureRevision'),
  'AnimeEnvironmentStage must support equirectangular skybox, parallax backdropPlates with non-reactive texture map, cel-shading, renderOrder=100, and GPU cleanup'
);

const animeCharSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimeCharacterRig.svelte'), 'utf8');
assert.ok(
  animeCharSrc.includes('textureCache') && animeCharSrc.includes('prevTex') && animeCharSrc.includes('currTex') && animeCharSrc.includes('computeContainFit'),
  'AnimeCharacterRig must use pre-warmed textureCache, dual-plane cross-fade, and computeContainFit'
);

const animeVfxSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimeVfxEmitter.svelte'), 'utf8');
assert.ok(
  animeVfxSrc.includes('T.InstancedMesh') && animeVfxSrc.includes('T.RingGeometry') && animeVfxSrc.includes('scratchDummy'),
  'AnimeVfxEmitter must render InstancedMesh particles, HDR RingGeometry seals, and pre-allocated scratchDummy'
);

const animePostSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/AnimePostComposer.svelte'), 'utf8');
assert.ok(
  animePostSrc.includes('EffectComposer') && animePostSrc.includes('RenderPass') && animePostSrc.includes('UnrealBloomPass') && animePostSrc.includes('BokehPass') && animePostSrc.includes('OutputPass'),
  'AnimePostComposer must wire three postprocessing EffectComposer pipeline'
);
assert.ok(
  animePostSrc.includes('autoRender.set(false)') && animePostSrc.includes('renderStage') && animePostSrc.includes('renderPostFrame'),
  'AnimePostComposer must take renderStage ownership with autoRender.set(false) and expose renderPostFrame'
);

// Multi-genre AnimeStorySpec + EpisodeSpec normalization, determinism & VFX theme gating
const fDefault1 = evaluateEpisodeFrame(DEFAULT_EPISODE_SPEC, 48, 144, 24);
const fDefault2 = evaluateEpisodeFrame(DEFAULT_EPISODE_SPEC, 48, 144, 24);
assert.deepEqual(fDefault1, fDefault2, 'evaluateEpisodeFrame must be bit-for-bit deterministic for identical inputs');
assert.equal(fDefault1.timeSec, 2);
assert.equal(fDefault1.sceneType, 'study_room');
assert.equal(fDefault1.vfxTheme, 'dust_motes');
assert.equal(fDefault1.impactFlash, false, 'Ordinary study/dialogue beatFrames must NEVER trigger monochrome impactFlash');
assert.equal(fDefault1.lightingPreset, 'sunset');

const fShot2 = evaluateEpisodeFrame(DEFAULT_EPISODE_SPEC, 96, 144, 24);
assert.equal(fShot2.shotId, 'shot-courtyard-dialogue');
assert.equal(fShot2.sceneType, 'dialogue');
assert.equal(fShot2.vfxTheme, 'petals');
assert.equal(fShot2.impactFlash, false);
for (const actor of fShot2.actors) {
  const area = actor.scaleX * actor.scaleY;
  assert.ok(Math.abs(area - 1.0) < 1e-6, `Actor ${actor.id} must preserve area Sx*Sy=1.0 (got ${area})`);
  assert.ok(Number.isFinite(actor.x) && Number.isFinite(actor.y) && Number.isFinite(actor.rotZ));
}

// AnimeStorySpec normalization across slice-of-life, rain drama, and explicit action impact cues
const storyDramaSpec = normalizeEpisodeSpec({
  id: 'rainy-drama-ep',
  sceneType: 'drama',
  biome: 'rain_alley',
  characters: ['kage', { id: 'lead-2', slug: 'chunin', mode: 'idle' }],
  shots: [{ id: 's1', name: 'Rain Walk', a: 0, b: 4, light: 'night' }],
  beatFrames: [24],
  motionCues: [{ type: 'dialogue_pause', time: 1.0 }]
});
const fRain = evaluateEpisodeFrame(storyDramaSpec, 24, 96, 24);
assert.equal(fRain.vfxTheme, 'rain');
assert.equal(fRain.lightingPreset, 'cyberpunk');
assert.equal(fRain.impactFlash, false, 'Dialogue/drama beats must never flash');
assert.equal(fRain.actors.length, 2);

const actionSpec = normalizeEpisodeSpec({
  id: 'action-burst',
  sceneType: 'action',
  vfxTheme: 'runic',
  shots: [{ id: 'clash', a: 0, b: 4, light: 'cyberpunk' }],
  motionCues: [{ type: 'impact_strike', frame: 30 }]
});
const fImpact = evaluateEpisodeFrame(actionSpec, 30, 96, 24);
assert.equal(fImpact.vfxTheme, 'runic');
assert.equal(fImpact.impactFlash, true, 'Explicit high-energy impact cue frame must trigger 1-frame impactFlash');
assert.ok(fImpact.trauma >= 0.9 && fImpact.beatPulse === 1);
const fPostImpact = evaluateEpisodeFrame(actionSpec, 31, 96, 24);
assert.equal(fPostImpact.impactFlash, false, 'Frame after impact must clear 1-frame impactFlash');
assert.ok(fPostImpact.trauma < fImpact.trauma);

assert.equal(inferVfxTheme('none', 'dialogue', ''), 'none');
assert.equal(inferVfxTheme(undefined, 'study_room', 'indoor'), 'dust_motes');
assert.equal(inferVfxTheme(undefined, 'slice_of_life', 'sakura_park'), 'petals');
assert.equal(inferVfxTheme(undefined, 'drama', 'rain_street'), 'rain');
assert.equal(inferVfxTheme(undefined, 'action', 'forge_embers'), 'embers');
assert.equal(inferVfxTheme(undefined, 'action', 'runic_shrine'), 'runic');

assert.ok(animeVfxSrc.includes('showRunicSeal') && animeVfxSrc.includes("vfxTheme !== 'none'"), 'AnimeVfxEmitter must gate runic seals and particles by frameState.vfxTheme');

// Quintic easing & negative/invalid input resilience
assert.equal(easeQuinticInOut(0), 0);
assert.equal(easeQuinticInOut(0.5), 0.5);
assert.equal(easeQuinticInOut(1), 1);
const fNeg = evaluateEpisodeFrame(null, -10, 0, -5);
assert.equal(fNeg.frameIndex, 0);
assert.ok(fNeg.fps > 0 && Number.isFinite(fNeg.fov) && fNeg.cameraPosition.every(Number.isFinite));

// Recursive GPU tree disposal preserves shared singletons while disposing mesh/material/PBR maps
let disposedGeo = 0;
let disposedMat = 0;
let disposedTex = 0;
let disposedShared = 0;
const sharedSingleton = { dispose: () => { disposedShared += 1; } };
const mockPbrMat = new THREE.MeshStandardMaterial({
  map: makeTrackedTexture(() => { disposedTex += 1; }),
  normalMap: makeTrackedTexture(() => { disposedTex += 1; }),
  roughnessMap: makeTrackedTexture(() => { disposedTex += 1; }),
  metalnessMap: makeTrackedTexture(() => { disposedTex += 1; }),
  aoMap: makeTrackedTexture(() => { disposedTex += 1; }),
  emissiveMap: makeTrackedTexture(() => { disposedTex += 1; }),
  alphaMap: makeTrackedTexture(() => { disposedTex += 1; })
});
const origMatDispose = mockPbrMat.dispose.bind(mockPbrMat);
mockPbrMat.dispose = () => {
  disposedMat += 1;
  origMatDispose();
};
const mockRoot = new THREE.Group();
const mockChild = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mockPbrMat);
const origGeoDispose = mockChild.geometry.dispose.bind(mockChild.geometry);
mockChild.geometry.dispose = () => {
  disposedGeo += 1;
  origGeoDispose();
};
mockChild.userData.__toonMaterial = sharedSingleton;
mockRoot.add(mockChild);
disposeObjectTree(mockRoot, new Set([sharedSingleton]));
assert.equal(disposedGeo, 1);
assert.equal(disposedMat, 1);
assert.equal(disposedTex, 7, 'disposeObjectTree must dispose all 7 PBR texture slots');
assert.equal(disposedShared, 0, 'disposeObjectTree must skip shared scene singletons');

// Verify skyboxUrl, backdropPlates, and deterministic activeSubtitle evaluation across shots & cues
const promptAnimeSpec = normalizeEpisodeSpec({
  id: 'prompt-to-anime-sky-plates',
  fps: 24,
  durationSec: 6,
  skyboxUrl: '/assets/sky_dusk.webp',
  backdropPlates: [
    { id: 'far-mountains', url: '/assets/mountains.webp', z: -42, width: 32, height: 16, parallaxFactor: 0.12 },
    { id: 'invalid-no-url', z: -20 }
  ],
  cues: [
    { id: 'c1', speaker: 'Sensei', text: 'The wind shifts before sunset.', start: 0.5, end: 2.5 },
    { id: 'c2', speaker: 'Aoi', subtitle: 'Let us walk along the river.', start: 2.5, end: 4.5 },
    { id: 'c3', speaker: 'Empty', text: '   ', start: 4.5, end: 5.5 }
  ],
  shots: [
    { id: 'shot-a', startSec: 0, endSec: 3, light: 'sunset' },
    { id: 'shot-b', startSec: 3, endSec: 6, light: 'night', skyboxUrl: '/assets/sky_night.webp', backdropPlates: [{ id: 'night-bridge', url: '/assets/bridge.webp', z: -26, width: 24, height: 12, parallaxFactor: 0.25 }] }
  ]
});
const fBeforeSub = evaluateEpisodeFrame(promptAnimeSpec, 0, 144, 24);
assert.equal(fBeforeSub.skyboxUrl, '/assets/sky_dusk.webp');
assert.equal(fBeforeSub.backdropPlates?.length, 1, 'Invalid backdropPlate without URL must be filtered out');
assert.equal(fBeforeSub.backdropPlates?.[0]?.parallaxFactor, 0.12);
assert.equal(fBeforeSub.activeSubtitle, null, 'Subtitle must be null before first cue startSec');

const fSub1A = evaluateEpisodeFrame(promptAnimeSpec, 24, 144, 24);
const fSub1B = evaluateEpisodeFrame(promptAnimeSpec, 24, 144, 24);
assert.deepEqual(fSub1A, fSub1B, 'Prompt-to-anime frame evaluation must be bit-for-bit deterministic');
assert.deepEqual(fSub1A.activeSubtitle, { speaker: 'Sensei', text: 'The wind shifts before sunset.' });

const fSub2 = evaluateEpisodeFrame(promptAnimeSpec, 84, 144, 24);
assert.equal(fSub2.shotId, 'shot-b');
assert.equal(fSub2.skyboxUrl, '/assets/sky_night.webp', 'Shot-level skyboxUrl must override episode skyboxUrl');
assert.equal(fSub2.backdropPlates?.[0]?.id, 'night-bridge', 'Shot-level backdropPlates must override root plates');
assert.deepEqual(fSub2.activeSubtitle, { speaker: 'Aoi', text: 'Let us walk along the river.' });

const fAfterSub = evaluateEpisodeFrame(promptAnimeSpec, 120, 144, 24);
assert.equal(fAfterSub.activeSubtitle, null, 'Whitespace-only subtitle cues must be ignored');

assert.equal(fDefault1.skyboxUrl, undefined);
assert.equal(fDefault1.backdropPlates, undefined);
assert.equal(fDefault1.activeSubtitle, null);

// AnimeStorySpec frame-indexed multi-shot progression, cameraRail slicing, motionCues & stage override
const multiShotSpec = normalizeEpisodeSpec({
  version: '4.0',
  title: '4-Shot Courier Sequence',
  preset: 'cinematic',
  stage: 'art',
  sceneType: 'action',
  vfxTheme: 'petals',
  fps: 24,
  totalFrames: 96,
  characters: [{ id: '01_lead', name: 'Aoi', species: 'shinobi', sourceType: 'procedural_svg' }],
  shots: [
    { id: 1, name: 'widescreen_establishing', a: 0, b: 24, light: 'anime-cel' },
    { id: 2, name: 'subject_tracking_shot', a: 24, b: 48, light: 'sunset' },
    { id: 3, name: 'dramatic_angle_shift', a: 48, b: 72, light: 'cyberpunk' },
    { id: 4, name: 'final_horizon_hold', a: 72, b: 96, light: 'sunset' }
  ],
  motionCues: [
    { id: 'm1', actor: '01_lead', motion: 'walk', start: 0, end: 1 },
    { id: 'm2', actor: '01_lead', motion: 'dash', start: 1, end: 2 },
    { id: 'm3', actor: '01_lead', motion: 'combat', start: 2, end: 3 },
    { id: 'm4', actor: '01_lead', motion: 'jump', start: 3, end: 4 }
  ],
  cameraRail: {
    easing: 'quintic',
    trauma: 0.45,
    keyframes: [
      { frame: 0, position: [-2.2, 1.3, 6.2], target: [0, 0.95, 0], dutchDeg: -3, fov: 44 },
      { frame: 48, position: [0.0, 1.9, 4.8], target: [0, 0.95, 0], dutchDeg: 4, fov: 38 },
      { frame: 96, position: [2.2, 1.3, 5.8], target: [0, 0.95, 0], dutchDeg: -2, fov: 42 }
    ]
  }
});
assert.equal(multiShotSpec.durationSec, 4, 'Frame-indexed AnimeStorySpec durationSec must equal totalFrames / fps');
assert.equal(multiShotSpec.stage, 'art');
assert.deepEqual(
  [0, 30, 54, 84].map((f) => evaluateEpisodeFrame(multiShotSpec, f, 96, 24).shotIndex),
  [0, 1, 2, 3],
  'Multi-shot AnimeStorySpec must progress across all 4 shots instead of locking on shot 0'
);
const shot3Frame = evaluateEpisodeFrame(multiShotSpec, 54, 96, 24);
assert.equal(shot3Frame.stage, 'art');
assert.equal(shot3Frame.activeMotion, 'combat');
assert.ok(Math.abs(shot3Frame.dutchDeg) > 0.1, 'Sliced cameraRail dutchDeg must drive multi-shot frame tilt');

// Explicit stage routing override vs heuristic fallback
assert.equal(shouldUseNinjaSpriteStage('Sunlit mug', 'product_shot', 'sprite'), true);
assert.equal(shouldUseNinjaSpriteStage('Ninja duel', 'character', 'art'), false);

// Layered SVG depth parsing & parallax hierarchy
const groupedLayers = extractSvgDepthLayers(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><g id="layer-bg"><rect width="640" height="360"/></g><g id="layer-mid"><rect x="10" y="10" width="50" height="50"/></g><g id="layer-hero"><circle cx="320" cy="180" r="40"/></g><g id="layer-fg"><path d="M0 0 L20 20"/></g></svg>'
);
assert.equal(groupedLayers.mode, 'grouped_svg');
assert.ok(groupedLayers.bg && groupedLayers.mid && groupedLayers.hero && groupedLayers.fg);
assert.ok(groupedLayers.hero.includes('<defs>'), 'Extracted SVG layers must retain <defs> gradients');

const autoSplitLayers = extractSvgDepthLayers(
  '<svg viewBox="0 0 640 360"><rect width="640" height="360"/><rect y="200" width="640" height="160"/><circle cx="100" cy="90" r="30"/><path d="M10 10 L50 50"/><path d="M50 50 L90 90"/><rect x="300" y="120" width="40" height="80"/><circle cx="320" cy="100" r="20"/><line x1="0" y1="0" x2="20" y2="20"/></svg>'
);
assert.equal(autoSplitLayers.mode, 'auto_split');
assert.ok(autoSplitLayers.bg && autoSplitLayers.mid && autoSplitLayers.hero && autoSplitLayers.fg);

const motionPlan = computeAnimeCameraMotionPlan(shot3Frame, resolveShotFraming(2, 'dramatic_angle_shift'), 1280, 720);
assert.ok(motionPlan.layers.fg.scale > motionPlan.layers.bg.scale, 'Foreground layer must have deeper zoom parallax than background');
assert.ok(Math.abs(motionPlan.layers.fg.offsetX) >= Math.abs(motionPlan.layers.bg.offsetX), 'Foreground horizontal parallax must exceed background');

// Multilingual anime prompt detection, framing cap, primitive SVG guard, and box stripping
const siblingPlan = analyzePromptVisuals('Kakak Beradik', 'product_shot');
assert.equal(siblingPlan.category, 'character');
assert.equal(resolvePromptAnimeCast('Kakak Beradik').map((c) => c.name).join(','), 'Kakak,Adik');
assert.ok(resolveShotFraming(1, 'closeup', 'character').zoom <= 1.2);
const strippedLayers = extractSvgDepthLayers(
  '<svg viewBox="0 0 640 360"><g id="layer-bg"><rect width="640" height="360"/></g><g id="layer-hero"><rect x="200" y="90" width="90" height="190" fill-opacity="0.2"/><circle cx="245" cy="120" r="24"/></g></svg>'
);
assert.equal(Boolean(strippedLayers.hero?.includes('fill-opacity="0.2"')), false);
assert.equal(isLowDetailPrimitiveSvg('<svg viewBox="0 0 640 360"><circle cx="200" cy="120" r="28"/><polygon points="180,150 220,150 230,260 170,260"/><circle cx="400" cy="130" r="24"/><polygon points="380,155 420,155 430,260 370,260"/></svg>', 'character'), true);

console.log('✅ threlte_anime: Threlte v8/v9 + 60fps 2D kinematics + studio3d cel/outline shaders + episode stage/director/assets verified, 0 imperative WebGLRenderers, 93 valid WebP frames/depth layers clean');
