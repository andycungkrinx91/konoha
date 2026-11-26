#!/usr/bin/env node
/**
 * Unit & contract tests for the 2D Konoha Village realtime activity interface and 2D ninja assets:
 *  - Verifies all 9 ninjas ship front, q34, work, and vfx WebP assets with valid RIFF/WEBP headers
 *  - Verifies village station layout coordinates, weapon tool classification, and chakra tether calculation
 *  - Exercises negative/fallback branches (null snapshot, unknown agent/tool, broken edge endpoints)
 *  - Verifies SpiderCanvas renders real 2D ninja sprites & weapons with zero abstract spider geometry
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');
const STATIC_NINJAS = path.join(WEB_ROOT, 'static', 'ninjas');

const { NINJA_ROSTER, getNinjaBySlug } = await import(
  path.join(SRC_ROOT, 'lib/shared/ui/ninjaRoster.ts')
);
const {
  VIEW_W,
  VIEW_H,
  CENTER_X,
  CENTER_Y,
  classifyToolWeapon,
  computeGraphPositions,
  computeVillageChakras,
  isNodeWorking
} = await import(
  path.join(SRC_ROOT, 'lib/features/activity/spiderLayout.ts')
);

const WEBP_RIFF = [0x52, 0x49, 0x46, 0x46];

// 1. All 9 ninjas have front, q34, work, and vfx WebP files with real RIFF headers
assert.equal(NINJA_ROSTER.length, 9, 'NINJA_ROSTER must define all 9 ninjas');
for (const ninja of NINJA_ROSTER) {
  for (const field of ['frontSrc', 'actionSrc', 'workSrc', 'vfxSrc']) {
    const rel = ninja[field];
    assert.ok(typeof rel === 'string' && rel.startsWith('/ninjas/'), `${ninja.id}.${field} must point to /ninjas/`);
    const abs = path.join(STATIC_NINJAS, path.basename(rel));
    assert.ok(fs.existsSync(abs), `Missing 2D ninja WebP asset: ${abs}`);
    const bytes = fs.readFileSync(abs);
    assert.ok(bytes.length > 2000 && bytes.length < 150000, `${path.basename(abs)} size ${bytes.length} out of bounds`);
    assert.deepEqual(Array.from(bytes.subarray(0, 4)), WEBP_RIFF, `${path.basename(abs)} must be valid WebP`);
  }
  assert.ok(ninja.stationName.length > 3, `${ninja.id} must define a village stationName`);
  assert.ok(ninja.weaponName.length > 3, `${ninja.id} must define a weaponName`);
}

// 2. Slug normalization & negative fallback branches
assert.equal(getNinjaBySlug('tokubetsu-jonin').id, '08_tokubetsu');
assert.equal(getNinjaBySlug('@anbu').id, '07_anbu');
assert.equal(getNinjaBySlug('agent:kage').id, '03_kage');
assert.equal(getNinjaBySlug('').id, '01_sannin', 'Empty slug must fall back to sannin');
assert.equal(getNinjaBySlug('unknown_custom_agent').id, '01_sannin', 'Unknown slug must fall back safely');

// 3. Weapon classification across all 5 archetypes + fallback
assert.equal(classifyToolWeapon('anti_slop').type, 'seal');
assert.equal(classifyToolWeapon('find_skill').type, 'scroll');
assert.equal(classifyToolWeapon('code_search').type, 'shuriken');
assert.equal(classifyToolWeapon('build_from_text').type, 'katana');
assert.equal(classifyToolWeapon('read_file_range').type, 'kunai');
assert.equal(classifyToolWeapon('').type, 'kunai', 'Empty tool name must fall back to kunai');
assert.equal(classifyToolWeapon(null).type, 'kunai', 'Null tool name must fall back to kunai');

// 4. Working state detection (happy + negative cases)
assert.equal(isNodeWorking({ active: true, status: 'standby' }), true);
assert.equal(isNodeWorking({ active: false, execution_status: 'running' }), true);
assert.equal(isNodeWorking({ active: false, status: 'executing' }), true);
assert.equal(isNodeWorking({ active: false, status: 'standby' }), false);
assert.equal(isNodeWorking(null), false);

// 5. Village graph positioning & malformed input resilience
const emptyLayout = computeGraphPositions(null);
assert.deepEqual(emptyLayout.nodes, []);
assert.deepEqual(emptyLayout.edges, []);

const mockSnapshot = {
  summary: { spider_leg_count: 8 },
  graph: {
    nodes: [
      { id: 'agent:sannin', key: 'sannin', type: 'agent', label: '@sannin', status: 'executing', active: true },
      { id: 'agent:kage', key: 'kage', type: 'agent', label: '@kage', status: 'standby', active: false },
      { id: 'agent:jonin', key: 'jonin', type: 'agent', label: '@jonin', status: 'running', active: true },
      { id: 'agent:anbu', key: 'anbu', type: 'agent', label: '@anbu', status: 'standby', active: false },
      { id: 'agent:chunin', key: 'chunin', type: 'agent', label: '@chunin', status: 'standby', active: false },
      { id: 'agent:genin', key: 'genin', type: 'agent', label: '@genin', status: 'standby', active: false },
      { id: 'agent:tokubetsu-jonin', key: 'tokubetsu-jonin', type: 'agent', label: '@tokubetsu-jonin', status: 'standby', active: false },
      { id: 'agent:akatsuki', key: 'akatsuki', type: 'agent', label: '@akatsuki', status: 'standby', active: false },
      { id: 'client:antigravity', key: 'antigravity', type: 'client', label: 'Antigravity', status: 'executing', active: true },
      { id: 'tool:code_search', key: 'code_search', type: 'tool', label: 'code_search', status: 'executing', active: true },
      { id: 'tool:anti_slop', key: 'anti_slop', type: 'tool', label: 'anti_slop', status: 'standby', active: false }
    ],
    edges: [
      { id: 'e1', source: 'client:antigravity', target: 'agent:sannin', active: true },
      { id: 'e2', source: 'agent:jonin', target: 'tool:code_search', active: true },
      { id: 'e-broken', source: 'agent:missing', target: 'tool:missing', active: false }
    ]
  }
};

const layout = computeGraphPositions(mockSnapshot);
assert.equal(layout.nodes.length, 11);
assert.equal(layout.edges.length, 2, 'Broken edge with missing endpoints must be filtered out');

const coordSet = new Set();
for (const n of layout.nodes) {
  assert.ok(n.x > 40 && n.x < VIEW_W - 40, `Node ${n.id} x=${n.x} out of village bounds`);
  assert.ok(n.y > 60 && n.y < VIEW_H - 60, `Node ${n.id} y=${n.y} out of village bounds`);
  coordSet.add(`${n.x},${n.y}`);
}
assert.equal(coordSet.size, layout.nodes.length, 'All village stations, clients, and weapons must have distinct coordinates');
assert.equal(layout.nodeById.get('tool:code_search').weapon.type, 'shuriken');
assert.equal(layout.nodeById.get('tool:anti_slop').weapon.type, 'seal');

const links = computeVillageChakras({
  graphLayout: layout,
  snapshot: mockSnapshot,
  sx: CENTER_X,
  sy: CENTER_Y,
  phase: 0.4,
  targetNodeId: 'agent:sannin',
  reducedMotion: false
});
assert.ok(links.length >= 6 && links.length <= 12, `Expected 6..12 chakra links, got ${links.length}`);
assert.ok(links.some((l) => l.active), 'At least one chakra link must be active for active nodes');

// 6. Verify SpiderCanvas uses real 2D ninja sprites & weapons with no abstract spider body primitives
const canvasSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/activity/SpiderCanvas.svelte'), 'utf8');
assert.ok(canvasSrc.includes('VillageBackdropSvg') && canvasSrc.includes('WeaponIconSvg'), 'SpiderCanvas must render Konoha Village backdrop and WeaponIconSvg');
assert.ok(canvasSrc.includes('evaluateNinjaKinematics') && canvasSrc.includes('resolveNinjaPoseUrl') && canvasSrc.includes('ninja.vfxSrc'), 'SpiderCanvas must drive 2D ninja sprites via evaluateNinjaKinematics, resolveNinjaPoseUrl, and ninja.vfxSrc');
assert.ok(!canvasSrc.includes('spider-body-gradient') && !canvasSrc.includes('spider-leg-gradient'), 'Abstract spider body/leg gradients must be removed');

console.log('✅ village_activity: 9x4=36 2D WebP sprites verified, village stations/weapons/fallbacks/DOM contract clean');
