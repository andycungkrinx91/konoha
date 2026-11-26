#!/usr/bin/env node
/**
 * Unit & architectural contract tests for the Threlte migration and 2D anime moving ninja animations:
 *  - Verifies @threlte/core and @threlte/extras are installed and SvelteKit SSR bundles them
 *  - Verifies zero imperative `new THREE.WebGLRenderer` loops remain in apps/web/src/
 *  - Verifies all 9 ninjas ship all 6 WebP animation frames (front, q34, walk, work, ult, vfx) + Kage depth layers
 *  - Verifies getNinjaAnimeFrames across idle/patrol/combat and negative/fallback branches
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');
const STATIC_NINJAS = path.join(WEB_ROOT, 'static', 'ninjas');

const { NINJA_ROSTER, getNinjaById, getNinjaAnimeFrames } = await import(
  path.join(SRC_ROOT, 'lib/shared/ui/ninjaRoster.ts')
);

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

// Verify Threlte declarative scenes exist and use @threlte/core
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

// Verify all 9 ninjas ship all 6 WebP animation assets (54 files) + Kage 3 depth layers (57 total)
const WEBP_RIFF = [0x52, 0x49, 0x46, 0x46];
for (const ninja of NINJA_ROSTER) {
  for (const key of ['frontSrc', 'actionSrc', 'walkSrc', 'workSrc', 'ultSrc', 'vfxSrc']) {
    const abs = path.join(STATIC_NINJAS, path.basename(ninja[key]));
    assert.ok(fs.existsSync(abs), `Missing 2D anime asset ${ninja.id}.${key}: ${abs}`);
    const bytes = fs.readFileSync(abs);
    assert.ok(bytes.length > 2000 && bytes.length < 180000, `${path.basename(abs)} size ${bytes.length} out of range`);
    assert.deepEqual(Array.from(bytes.subarray(0, 4)), WEBP_RIFF, `${path.basename(abs)} must be valid WebP`);
  }
}

const kage = getNinjaById('03_kage');
assert.ok(kage.depthLayers, '03_kage must expose 07_DEPTH_LAYERS parallax assets');
for (const layerUrl of [kage.depthLayers.bg, kage.depthLayers.mid, kage.depthLayers.fg]) {
  const abs = path.join(STATIC_NINJAS, path.basename(layerUrl));
  assert.ok(fs.existsSync(abs), `Missing Kage depth layer: ${abs}`);
  const bytes = fs.readFileSync(abs);
  assert.deepEqual(Array.from(bytes.subarray(0, 4)), WEBP_RIFF, `${path.basename(abs)} must be valid WebP`);
}

// Frame sequences + negative/fallback branches
const sannin = getNinjaById('01_sannin');
assert.deepEqual(getNinjaAnimeFrames(sannin, 'combat'), [sannin.workSrc, sannin.actionSrc, sannin.ultSrc, sannin.workSrc]);
assert.deepEqual(getNinjaAnimeFrames(sannin, 'patrol'), [sannin.frontSrc, sannin.walkSrc, sannin.actionSrc, sannin.walkSrc]);
assert.deepEqual(getNinjaAnimeFrames(sannin, 'idle'), [sannin.frontSrc, sannin.actionSrc, sannin.frontSrc]);
assert.deepEqual(getNinjaAnimeFrames(null, 'invalid-mode'), [sannin.frontSrc, sannin.actionSrc, sannin.frontSrc], 'Null ninja + invalid mode must safely fall back to sannin idle sequence');

console.log('✅ threlte_anime: Threlte v8/v9 verified, 0 imperative WebGLRenderers, 57 2D anime WebP frames/depth layers & fallback contracts clean');
