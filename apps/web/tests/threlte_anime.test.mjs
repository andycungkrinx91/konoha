#!/usr/bin/env node
/**
 * Unit & architectural contract tests for Threlte 2D anime kinematics & sprite pipelines:
 *  - Verifies @threlte/core and @threlte/extras are installed and SvelteKit SSR bundles them
 *  - Verifies zero imperative `new THREE.WebGLRenderer` loops remain in apps/web/src/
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');
const STATIC_NINJAS = path.join(WEB_ROOT, 'static', 'ninjas');

const { NINJA_ROSTER, getNinjaById } = await import(
  path.join(SRC_ROOT, 'lib/shared/ui/ninjaRoster.ts')
);
const {
  normalizeMotionMode,
  smoothstep,
  computeContainFit,
  resolveNinjaPoseUrl,
  evaluateNinjaKinematics
} = await import(path.join(SRC_ROOT, 'lib/shared/ui/ninjaKinematics.ts'));
const THREE = await import('three');
const {
  STUDIO_LIGHT_PRESETS,
  CAMERA_ANGLE_PRESETS,
  resolveStudioPreset,
  resolveCameraPreset,
  createAnimeToonGradient,
  createInvertedHullOutlineMaterial,
  applyAnimeShadingMode,
  lerpCameraPose
} = await import(path.join(SRC_ROOT, 'lib/features/studio3d/animeStudioShaders.ts'));

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.(svelte|ts|js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const pkg = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, 'package.json'), 'utf8'));
assert.ok(pkg.devDependencies['@threlte/core'], '@threlte/core must be installed in apps/web devDependencies');
assert.ok(pkg.devDependencies['@threlte/extras'], '@threlte/extras must be installed in apps/web devDependencies');
assert.deepEqual(Object.keys(pkg.dependencies || {}), [], 'apps/web runtime dependencies must stay empty');

const viteCfg = fs.readFileSync(path.join(WEB_ROOT, 'vite.config.js'), 'utf8');
assert.ok(viteCfg.includes("'@threlte/core'") && viteCfg.includes("'@threlte/extras'"), 'vite.config.js must include Threlte in ssr.noExternal');

// Legacy imperative RasenganScene.ts must be gone and zero imperative WebGLRenderer instances may remain
assert.equal(fs.existsSync(path.join(SRC_ROOT, 'lib/RasenganScene.ts')), false, 'Imperative RasenganScene.ts must be replaced by Threlte');
const srcFiles = walkFiles(SRC_ROOT);
const imperativeRenderers = [];
for (const file of srcFiles) {
  const src = fs.readFileSync(file, 'utf8');
  if (/new\s+THREE\.WebGLRenderer\s*\(/.test(src)) {
    imperativeRenderers.push(path.relative(WEB_ROOT, file));
  }
}
assert.deepEqual(imperativeRenderers, [], `Found imperative THREE.WebGLRenderer instead of Threlte <Canvas>: ${imperativeRenderers.join(', ')}`);

// Verify Threlte declarative scenes exist, import @threlte/core, and stay <= 700 lines
for (const rel of [
  'lib/shared/ui/SharedRasenganBackground.svelte',
  'lib/rasengan/ThrelteRasenganScene.svelte',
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
const REQUIRED_POSE_KEYS = [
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

// Verify studio3d viewport exposes seamless 3D / Split 2D+3D / 2D Anime modes & stays <= 700 lines
const viewportSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/ThreeViewport.svelte'), 'utf8');
assert.ok(viewportSrc.includes('ThrelteNinja2DStage') && viewportSrc.includes('Split 2D + 3D'), 'ThreeViewport must support synchronized Split 2D + 3D anime preview');
assert.ok(viewportSrc.includes('viewport-toggle-cel') && viewportSrc.includes('viewport-toggle-outline'), 'ThreeViewport must expose cel-shade and ink-outline toggles');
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

console.log('✅ threlte_anime: Threlte v8/v9 + 60fps 2D kinematics + studio3d cel/outline shaders verified, 0 imperative WebGLRenderers, 93 valid WebP frames/depth layers clean');
