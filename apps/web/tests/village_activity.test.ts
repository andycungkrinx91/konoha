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
import { NINJA_ROSTER, getNinjaBySlug, type NinjaProfile } from '../src/lib/shared/ui/ninjaRoster.ts';
import {
  VIEW_W,
  VIEW_H,
  CENTER_X,
  CENTER_Y,
  VILLAGE_RING,
  VILLAGE_STATIONS,
  classifyToolWeapon,
  computeGraphPositions,
  computeVillageChakras,
  isNodeWorking,
  resolveNodeDisplayStatus,
  resolveNodeFilterState
} from '../src/lib/features/activity/spiderLayout.ts';
import {
  parseSseActivityPayload,
  applySseActivityHint,
  createActivityRealtimeController,
  type ActivityEventSourceLike,
  type ActivityStreamStatus,
  type SseActivityEvent
} from '../src/lib/features/activity/liveActivityStream.ts';
import {
  DASH_DURATION_SEC,
  TRAIL_DURATION_SEC,
  FOCUS_ZOOM_LEVEL,
  IDLE_BREATH_PERIOD_SEC,
  BLINK_PERIOD_SEC,
  createAgentDash,
  evaluateAgentDash,
  pruneAndFadeTrail,
  triggerLandingShake,
  evaluateScreenShake,
  createTokenBurst,
  evaluateTokenParticles,
  evaluateTokenCallouts,
  createLandingDustPuff,
  evaluateLandingDustPuffs,
  resolveDashRunPoseKey,
  evaluateBlinkState,
  evaluateFootDustOrbit,
  evaluateTreeSwayDeg,
  evaluateLampFlicker,
  createAmbientMoteSeeds,
  evaluateAmbientMotes,
  computeNodeCameraTarget,
  evaluateBreathingMod,
  type DashTrailSample
} from '../src/lib/features/activity/villageDynamics.ts';
import {
  CROSSFADE_SEC,
  evaluateCourtyardPatrol,
  stepSpriteCrossfades,
  resolveCrossfadeOpacities,
  stepSmoothCamera,
  computeCursorZoomTarget,
  buildSpiderAgentMotionStates,
  type SpriteCrossfadeState
} from '../src/lib/features/activity/villageSmoothMotion.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');
const STATIC_NINJAS = path.join(WEB_ROOT, 'static', 'ninjas');
const WEBP_RIFF = [0x52, 0x49, 0x46, 0x46];

// All 9 ninjas have front, q34, work, and vfx WebP files with real RIFF headers
assert.equal(NINJA_ROSTER.length, 9, 'NINJA_ROSTER must define all 9 ninjas');
const spriteFields: Array<keyof Pick<NinjaProfile, 'frontSrc' | 'actionSrc' | 'workSrc' | 'vfxSrc'>> = [
  'frontSrc',
  'actionSrc',
  'workSrc',
  'vfxSrc'
];
for (const ninja of NINJA_ROSTER) {
  for (const field of spriteFields) {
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

// Slug normalization & negative fallback branches
assert.equal(getNinjaBySlug('tokubetsu-jonin').id, '08_tokubetsu');
assert.equal(getNinjaBySlug('@anbu').id, '07_anbu');
assert.equal(getNinjaBySlug('agent:kage').id, '03_kage');
assert.equal(getNinjaBySlug('').id, '01_sannin', 'Empty slug must fall back to sannin');
assert.equal(getNinjaBySlug('unknown_custom_agent').id, '01_sannin', 'Unknown slug must fall back safely');

// Weapon classification across all 5 archetypes + fallback
assert.equal(classifyToolWeapon('anti_slop').type, 'seal');
assert.equal(classifyToolWeapon('find_skill').type, 'scroll');
assert.equal(classifyToolWeapon('code_search').type, 'shuriken');
assert.equal(classifyToolWeapon('build_from_text').type, 'katana');
assert.equal(classifyToolWeapon('read_file_range').type, 'kunai');
assert.equal(classifyToolWeapon('').type, 'kunai', 'Empty tool name must fall back to kunai');
assert.equal(classifyToolWeapon(null).type, 'kunai', 'Null tool name must fall back to kunai');

// Strict live working state detection (backend live contract + negative/stale cases)
assert.equal(isNodeWorking({ active: true, working: true, status: 'executing' }), true);
assert.equal(isNodeWorking({ active: true, working: true, status: 'active' }), true);
assert.equal(isNodeWorking({ active: false, working: false, in_flight: 1, status: 'standby' }), true);
assert.equal(isNodeWorking({ active: false, working: false, status: 'standby', execution_status: 'running' }), false, 'Stale execution_status=running must NEVER trigger combat mode when working=false');
assert.equal(isNodeWorking({ active: false, status: 'standby', execution_status: 'running' }), false, 'active=false must NOT trigger combat mode from stale execution_status');
assert.equal(isNodeWorking({ active: false, working: false, status: 'standby', execution_status: 'awaiting-approval' }), false);
assert.equal(isNodeWorking({ status: 'executing' }), true, 'Partial node without boolean flags falls back to status');
assert.equal(isNodeWorking({ active: false, status: 'standby' }), false);
assert.equal(isNodeWorking(null), false);

assert.equal(resolveNodeDisplayStatus({ type: 'agent', active: true, working: true, status: 'executing', execution_status: 'running' }), 'executing');
assert.equal(resolveNodeDisplayStatus({ type: 'agent', active: false, working: false, status: 'standby', execution_status: 'running' }), 'standby');
assert.equal(resolveNodeDisplayStatus({ type: 'agent', active: false, working: false, status: 'standby', execution_status: 'awaiting-approval' }), 'awaiting-approval');
assert.equal(resolveNodeFilterState({ type: 'agent', active: false, working: false, status: 'standby', execution_status: 'running' }), 'paused');
assert.equal(resolveNodeFilterState({ type: 'agent', active: true, working: true, status: 'executing' }), 'running');

// Village graph positioning & malformed input resilience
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
      { id: 'agent:yamanaka', key: 'yamanaka', type: 'agent', label: '@yamanaka', status: 'standby', active: false },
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
assert.equal(layout.nodes.length, 12);
assert.equal(layout.edges.length, 2, 'Broken edge with missing endpoints must be filtered out');

const coordSet = new Set<string>();
for (const n of layout.nodes) {
  assert.ok(n.x > 40 && n.x < VIEW_W - 40, `Node ${n.id} x=${n.x} out of village bounds`);
  assert.ok(n.y > 60 && n.y < VIEW_H - 60, `Node ${n.id} y=${n.y} out of village bounds`);
  coordSet.add(`${n.x},${n.y}`);
}
assert.equal(coordSet.size, layout.nodes.length, 'All village stations, clients, and weapons must have distinct coordinates');

// All 8 outer ninjas (including @yamanaka on the South arc) must sit on the perimeter circle with non-overlapping nameplates
const outerSlugs = ['kage', 'anbu', 'jonin', 'genin', 'chunin', 'akatsuki', 'tokubetsu-jonin', 'yamanaka'];
const outerStations = outerSlugs.map((slug) => VILLAGE_STATIONS[slug]);
for (const st of outerStations) {
  const normR = Math.hypot((st.x - VILLAGE_RING.cx) / VILLAGE_RING.rx, (st.y - VILLAGE_RING.cy) / VILLAGE_RING.ry);
  assert.ok(normR >= 0.98 && normR <= 1.02, `Outer station ${st.slug} (${st.x},${st.y}) must lie on perimeter ellipse (normR=${normR.toFixed(3)})`);
}
assert.equal(VILLAGE_STATIONS.yamanaka.x, VILLAGE_RING.cx, '@yamanaka must sit centered on the South perimeter arc');
assert.ok(
  VILLAGE_STATIONS.yamanaka.y > VILLAGE_STATIONS.akatsuki.y && VILLAGE_STATIONS.yamanaka.y > VILLAGE_STATIONS['tokubetsu-jonin'].y,
  '@yamanaka must sit on the South perimeter below @akatsuki and @tokubetsu-jonin, not inside the central plaza'
);
assert.ok(
  VILLAGE_STATIONS.yamanaka.y - (CENTER_Y + 76) >= 150,
  '@yamanaka must stay clear of the central Hokage Leaf Seal'
);
for (let i = 0; i < outerStations.length; i += 1) {
  for (let j = i + 1; j < outerStations.length; j += 1) {
    const a = outerStations[i];
    const b = outerStations[j];
    const xOverlap = Math.abs(a.x - b.x) < 118;
    const yOverlap = Math.abs(a.y - b.y) < 30;
    assert.ok(!(xOverlap && yOverlap), `Outer stations ${a.slug} and ${b.slug} nameplates must not overlap`);
  }
}
assert.equal(layout.nodeById.get('tool:code_search')?.weapon?.type, 'shuriken');
assert.equal(layout.nodeById.get('tool:anti_slop')?.weapon?.type, 'seal');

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

// Verify SpiderCanvas uses real 2D ninja sprites & weapons with no abstract spider body primitives
const canvasSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/activity/SpiderCanvas.svelte'), 'utf8');
assert.ok(canvasSrc.includes('VillageBackdropSvg') && canvasSrc.includes('WeaponIconSvg'), 'SpiderCanvas must render Konoha Village backdrop and WeaponIconSvg');
assert.ok(canvasSrc.includes('evaluateNinjaKinematics') && canvasSrc.includes('resolveNinjaPoseUrl') && canvasSrc.includes('ninja.vfxSrc'), 'SpiderCanvas must drive 2D ninja sprites via evaluateNinjaKinematics, resolveNinjaPoseUrl, and ninja.vfxSrc');
assert.ok(!canvasSrc.includes('spider-body-gradient') && !canvasSrc.includes('spider-leg-gradient'), 'Abstract spider body/leg gradients must be removed');

// Realtime SSE payload parsing, optimistic delta hint, out-of-order fetch guard & reconnect backoff
assert.equal(parseSseActivityPayload('{not-json'), null, 'Malformed SSE JSON must return null safely');
assert.equal(parseSseActivityPayload(''), null);
const parsedHint = parseSseActivityPayload(JSON.stringify({
  reason: 'live_agents_fs',
  live_agents: ['chunin'],
  active_count: 1,
  timestamp: '2026-11-26T12:00:00.000Z'
}));
assert.ok(parsedHint, 'Valid SSE payload must parse');
assert.deepEqual(parsedHint.live_agents, ['chunin']);

interface MockAgentNode {
  id: string;
  key: string;
  type: string;
  label: string;
  status: string;
  active: boolean;
  working: boolean;
  task_id?: string;
  call_count?: number;
  live_source?: string;
}

interface MockActivitySnap {
  ok: boolean;
  seq: number;
  timestamp?: string;
  summary: { active_agents?: number; active_live_agents: number; live_agents?: string[]; runtime_state?: string };
  graph?: { nodes: MockAgentNode[]; edges: unknown[] };
}

const standbySnap: MockActivitySnap = {
  ok: true,
  seq: 1,
  timestamp: '2026-11-26T11:59:00.000Z',
  summary: { active_agents: 0, active_live_agents: 0, live_agents: [], runtime_state: 'standby' },
  graph: {
    nodes: [
      { id: 'agent:sannin', key: 'sannin', type: 'agent', label: '@sannin', status: 'standby', active: false, working: false, task_id: 'T-1' },
      { id: 'agent:chunin', key: 'chunin', type: 'agent', label: '@chunin', status: 'standby', active: false, working: false, call_count: 7, live_source: 'openbot_mcp' }
    ],
    edges: []
  }
};
const afterChuninLive = applySseActivityHint(standbySnap, parsedHint) as MockActivitySnap;
const chuninHintNode = afterChuninLive.graph?.nodes.find((n) => n.id === 'agent:chunin');
const sanninHintNode = afterChuninLive.graph?.nodes.find((n) => n.id === 'agent:sannin');
assert.equal(chuninHintNode?.working, true, 'SSE live_agents hint must immediately promote @chunin');
assert.equal(chuninHintNode?.call_count, 7, 'SSE hint must preserve existing node metadata');
assert.equal(sanninHintNode?.working, false, 'SSE live_agents hint for @chunin must NOT promote @sannin');
assert.equal(afterChuninLive.summary.active_live_agents, 1);
assert.equal(afterChuninLive.summary.runtime_state, 'executing');

const afterDecay = applySseActivityHint(afterChuninLive, {
  reason: 'live_agents_fs',
  live_agents: [],
  active_count: 0,
  timestamp: '2026-11-26T12:00:10.000Z'
}) as MockActivitySnap;
assert.equal(afterDecay.graph?.nodes.find((n) => n.id === 'agent:chunin')?.working, false, 'SSE heartbeat removal must clear @chunin');
assert.equal(afterDecay.summary.runtime_state, 'standby');
assert.equal(applySseActivityHint(null, parsedHint), null);

// Controller test: coalesced refreshes, SSE hint + reconnect backoff + clean destroy
type FakeEventSource = ActivityEventSourceLike & {
  emit: (type: string, payload: unknown) => void;
  closed: boolean;
};
const fakeSources: FakeEventSource[] = [];
const receivedSnapshots: MockActivitySnap[] = [];
const receivedHints: SseActivityEvent[] = [];
const statusEvents: ActivityStreamStatus[] = [];
let fetchCalls = 0;

const ctrl = createActivityRealtimeController({
  pollMs: 60_000,
  maxReconnectDelayMs: 1000,
  targetWindow: null,
  targetDocument: null,
  createEventSource: () => {
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const es: FakeEventSource = {
      readyState: 1,
      onopen: null,
      onerror: null,
      closed: false,
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type)?.push(fn);
      },
      emit(type: string, payload: unknown) {
        for (const fn of listeners.get(type) ?? []) fn(payload);
      },
      close() {
        this.closed = true;
        this.readyState = 2;
      }
    };
    fakeSources.push(es);
    return es;
  },
  fetchSnapshot: async () => {
    fetchCalls += 1;
    const seq = fetchCalls;
    await new Promise((r) => setTimeout(r, 10));
    return { ok: true, seq, summary: { active_live_agents: seq } };
  },
  onSnapshot: (snap: MockActivitySnap) => { receivedSnapshots.push(snap); },
  onSseHint: (hint) => { receivedHints.push(hint); },
  onStreamStatus: (st) => { statusEvents.push(st); }
});

ctrl.start();
assert.equal(fakeSources.length, 1);
fakeSources[0].emit('connected', { data: '{"ok":true}' });
assert.equal(statusEvents.at(-1), 'connected');

// Burst 3 SSE events while initial fetch is in-flight -> coalesces cleanly with trailing fetch
fakeSources[0].emit('agent_activity_updated', { data: JSON.stringify({ reason: 'live_agents_fs', live_agents: ['chunin'], active_count: 1 }) });
fakeSources[0].emit('agent_activity_updated', { data: JSON.stringify({ reason: 'live_agents_fs', live_agents: ['chunin'], active_count: 1 }) });
await new Promise((r) => setTimeout(r, 60));
assert.equal(receivedHints.length, 2);
assert.equal(fetchCalls, 2, 'Rapid SSE bursts during in-flight fetch must coalesce into one follow-up fetch');
assert.equal(receivedSnapshots.at(-1)?.seq, 2, 'Latest applied snapshot must be monotonic');

// Simulate EventSource close error -> switches to reconnecting
fakeSources[0].readyState = 2;
fakeSources[0].onerror?.();
assert.equal(statusEvents.at(-1), 'reconnecting');

ctrl.destroy();
assert.equal(fakeSources[0].closed, true, 'destroy() must close EventSource cleanly');

// Night Mission Village Dynamics: physical dash, 1s trail, landing micro-shake, token bursts, ambient micro-motion & camera framing
assert.equal(
  createAgentDash({ agentId: 'agent:kage', agentKey: 'kage', fromX: 640, fromY: 170, toX: 642, toY: 171, nowSec: 1.0 }),
  null,
  'Tiny movement (<6px) must not spawn a dash transition'
);
const dash = createAgentDash({
  agentId: 'agent:jonin',
  agentKey: 'jonin',
  fromX: 640,
  fromY: 372,
  toX: 858,
  toY: 248,
  nowSec: 2.0,
  tone: '#38bdf8'
});
assert.ok(dash, 'Cross-village agent shift must create physical dash transition');
const midDash = evaluateAgentDash(dash, 2.0 + DASH_DURATION_SEC * 0.5, false);
assert.equal(midDash.active, true, 'Dash mid-flight must be active (no instant teleport)');
assert.ok(midDash.x > 640 && midDash.x < 858, `Mid-flight x=${midDash.x} must interpolate smoothly between desks`);
assert.equal(midDash.facing, 1);
const endDash = evaluateAgentDash(dash, 2.0 + DASH_DURATION_SEC + 0.05, false);
assert.equal(endDash.active, false);
assert.equal(endDash.justLanded, true);
assert.equal(endDash.x, 858);
assert.equal(endDash.y, 248);
const reducedDash = evaluateAgentDash(dash, 2.1, true);
assert.equal(reducedDash.active, false, 'Reduced motion must resolve dash without transit animation');
assert.equal(evaluateAgentDash(null, 1.0, false).active, false);

const trailSamples: DashTrailSample[] = [
  { id: 't1', agentId: 'agent:jonin', x: 660, y: 350, createdAt: 1.5, tone: '#facc15', radius: 5 },
  { id: 't2', agentId: 'agent:jonin', x: 740, y: 300, createdAt: 2.2, tone: '#facc15', radius: 5 },
  { id: 't3', agentId: 'agent:jonin', x: 820, y: 260, createdAt: 2.8, tone: '#facc15', radius: 5 }
];
const fadedTrail = pruneAndFadeTrail(trailSamples, 2.5 + 0.01, TRAIL_DURATION_SEC);
assert.equal(fadedTrail.length, 1, 'Trail samples older than TTL or in the future must be pruned');
assert.equal(fadedTrail[0].id, 't2');
assert.ok(fadedTrail[0].opacity > 0 && fadedTrail[0].opacity < 0.85, 'Fading trail must smoothly decay over TTL');
assert.equal(DASH_DURATION_SEC, 0.5, 'Tower dash duration must be 0.5s ease-out');
assert.equal(IDLE_BREATH_PERIOD_SEC, 3.0, 'Idle breathing loop period must be 3.0s');
assert.equal(BLINK_PERIOD_SEC, 5.0, 'Eye blink cycle period must be 5.0s');
assert.equal(resolveDashRunPoseKey(0.1), 'walk');
assert.equal(resolveDashRunPoseKey(0.35), 'dash');
assert.equal(resolveDashRunPoseKey(0.6), 'walk');
assert.equal(resolveDashRunPoseKey(0.85), 'dash');

const dustPuffs = createLandingDustPuff({ x: 858, y: 248, nowSec: 3.0, seq: 1, reducedMotion: false });
assert.equal(dustPuffs.length, 8, 'Landing dust puff must spawn 8 radial foot dust particles');
assert.equal(evaluateLandingDustPuffs(dustPuffs, 3.15).length, 8, 'Active landing dust puffs must expand smoothly');
assert.equal(evaluateLandingDustPuffs(dustPuffs, 4.0).length, 0, 'Expired landing dust puffs must clear');
assert.deepEqual(createLandingDustPuff({ x: 858, y: 248, nowSec: 3.0, reducedMotion: true }), [], 'Reduced motion must suppress landing dust puffs');
assert.deepEqual(createLandingDustPuff({ x: Number.NaN, y: 248, nowSec: 3.0 }), [], 'Invalid coordinates must safely produce empty dust puffs');

const shake = triggerLandingShake(4.0);
const activeShake = evaluateScreenShake(shake, 4.05, false);
assert.equal(activeShake.active, true, 'Landing shake must be active right after landing');
assert.ok(Math.abs(activeShake.x) <= 3.5 && Math.abs(activeShake.y) <= 3.5, 'Micro screen-shake must stay subtle');
assert.equal(evaluateScreenShake(shake, 4.5, false).active, false, 'Micro screen-shake must expire cleanly');
assert.equal(evaluateScreenShake(shake, 4.05, true).active, false, 'Reduced motion must suppress screen-shake');

const emptyBurst = createTokenBurst({ x: 640, y: 372, delta: 0, nowSec: 5.0 });
assert.deepEqual(emptyBurst.particles, []);
assert.equal(emptyBurst.callout, null, 'Non-positive token delta must not spawn burst');
const liveBurst = createTokenBurst({ x: 858, y: 248, delta: 2400, nowSec: 5.0, seq: 1, reducedMotion: false });
assert.ok(liveBurst.particles.length >= 10 && liveBurst.particles.length <= 18);
assert.ok(liveBurst.callout, 'Positive token delta must create callout');
assert.equal(liveBurst.callout.delta, 2400);
const burstFrame = evaluateTokenParticles(liveBurst.particles, 5.25);
assert.equal(burstFrame.length, liveBurst.particles.length);
assert.equal(evaluateTokenParticles(liveBurst.particles, 8.0).length, 0, 'Expired burst particles must clear');
const calloutFrame = evaluateTokenCallouts([liveBurst.callout], 5.3);
assert.equal(calloutFrame.length, 1);
assert.ok(calloutFrame[0].y < liveBurst.callout.y, 'Token callout must float upward');
const reducedBurst = createTokenBurst({ x: 858, y: 248, delta: 500, nowSec: 5.0, reducedMotion: true });
assert.equal(reducedBurst.particles.length, 0, 'Reduced motion must omit burst particles while keeping callout');
assert.ok(reducedBurst.callout);

for (let i = 0; i < 6; i += 1) {
  const sway = evaluateTreeSwayDeg(3.2, i, false);
  assert.ok(Math.abs(sway) <= 1.25, `Tree sway ${sway} deg must stay gentle (~1 deg)`);
  const flick = evaluateLampFlicker(3.2, i, false);
  assert.ok(flick >= 0.72 && flick <= 1.0, `Lamp flicker ${flick} must stay in [0.72, 1.0]`);
}
assert.equal(evaluateTreeSwayDeg(3.2, 0, true), 0);
assert.equal(evaluateLampFlicker(3.2, 0, true), 0.92);

const motes = evaluateAmbientMotes(createAmbientMoteSeeds(18), 4.5, false);
assert.equal(motes.length, 18);
assert.ok(motes.some((m) => m.kind === 'dust') && motes.some((m) => m.kind === 'grass'), 'Ambient motes must include dust and grass');
const idleBreathLow = evaluateBreathingMod(0, 0, false, false);
const idleBreathPeak = evaluateBreathingMod(1.5, 0, false, false);
assert.equal(idleBreathLow.scaleY, 1, 'Idle breathing must start at scaleY 1.0');
assert.equal(idleBreathPeak.scaleY, 1.03, 'Idle breathing must peak at scaleY 1.03 at half of 3.0s loop');
const workBreath = evaluateBreathingMod(0.575, 0, false, true);
assert.ok(workBreath.offsetY < -3 && workBreath.scaleY > 1.02, 'Working state must bounce and breathe faster');
assert.deepEqual(evaluateBreathingMod(1.2, 0, true, true), { scaleY: 1, offsetY: 0 });

assert.equal(evaluateBlinkState(1.0, 0, false).blinking, false, 'Eyes stay open between 5s blink windows');
assert.equal(evaluateBlinkState(4.775, 0, false).blinking, true, 'Eyes must blink during the 5s blink window');
assert.equal(evaluateBlinkState(4.775, 0, true).blinking, false, 'Reduced motion must suppress eye blink');

const footDust = evaluateFootDustOrbit(1.2, 0, false);
assert.equal(footDust.length, 6, 'Working ninja must have 6 faint dust particles circling feet');
assert.deepEqual(evaluateFootDustOrbit(1.2, 0, true), [], 'Reduced motion must suppress circling foot dust');

const camTarget = computeNodeCameraTarget({ x: 422, y: 248 }, { offsetLeftPx: 140 });
assert.equal(camTarget.zoom, FOCUS_ZOOM_LEVEL);
assert.ok(camTarget.panX > 0 && camTarget.panY > 0, 'Focusing north-west station must pan camera smoothly toward it');
assert.deepEqual(computeNodeCameraTarget(null), { zoom: 1, panX: 0, panY: 0 });

// Smooth 60fps courtyard patrol, sprite cross-fading, damped camera & 2D Konoha dojo-office architecture
assert.equal(CROSSFADE_SEC, 0.22);
const patrolWalk = evaluateCourtyardPatrol({ slug: 'kage', timeSec: 1.8, working: false, reducedMotion: false });
const patrolWork = evaluateCourtyardPatrol({ slug: 'jonin', timeSec: 1.2, working: true, reducedMotion: false });
const patrolReduced = evaluateCourtyardPatrol({ slug: 'jonin', timeSec: 1.2, working: true, reducedMotion: true });
assert.ok(Number.isFinite(patrolWalk.offsetX) && Number.isFinite(patrolWalk.turnScaleX));
assert.equal(patrolWork.poseKey, 'work');
assert.deepEqual(
  { x: patrolReduced.offsetX, y: patrolReduced.offsetY, pose: patrolReduced.poseKey },
  { x: 0, y: 0, pose: 'work' }
);
const invalidPatrol = evaluateCourtyardPatrol({ slug: '', timeSec: Number.NaN, working: false, reducedMotion: false });
assert.ok(Number.isFinite(invalidPatrol.offsetX) && Number.isFinite(invalidPatrol.offsetY), 'NaN time must resolve safely');

let xf: Record<string, SpriteCrossfadeState> = stepSpriteCrossfades({}, { 'agent:sannin': '/ninjas/01_sannin_front.webp' }, 0.016, false);
xf = stepSpriteCrossfades(xf, { 'agent:sannin': '/ninjas/01_sannin_work.webp' }, 0.05, false);
const midBlend = resolveCrossfadeOpacities(xf['agent:sannin'], '/ninjas/01_sannin_front.webp');
assert.equal(midBlend.prevHref, '/ninjas/01_sannin_front.webp');
assert.equal(midBlend.currHref, '/ninjas/01_sannin_work.webp');
assert.ok(midBlend.prevOpacity > 0 && midBlend.currOpacity > 0 && midBlend.currOpacity < 1, 'Sprite transition must cross-fade smoothly');
xf = stepSpriteCrossfades(xf, { 'agent:sannin': '/ninjas/01_sannin_work.webp' }, 0.25, true);
assert.equal(resolveCrossfadeOpacities(xf['agent:sannin'], '').prevOpacity, 0, 'Reduced motion cross-fade must complete immediately');

const camMid = stepSmoothCamera({ zoom: 1, panX: 0, panY: 0 }, { zoom: 1.65, panX: 120, panY: -80 }, 0.05, false);
assert.ok(camMid.zoom > 1 && camMid.zoom < 1.65, 'Damped camera must interpolate smoothly toward target');
const camReduced = stepSmoothCamera({ zoom: 1, panX: 0, panY: 0 }, { zoom: 1.65, panX: 120, panY: -80 }, 0.05, true);
assert.equal(camReduced.zoom, 1.65, 'Reduced motion camera must snap cleanly');
const wheelZoom = computeCursorZoomTarget({
  clientX: 400,
  clientY: 220,
  rect: { left: 0, top: 0, width: 1280, height: 760 },
  currentZoom: 1,
  currentPanX: 0,
  currentPanY: 0,
  deltaY: -120
});
assert.ok(wheelZoom.zoom > 1 && Number.isFinite(wheelZoom.panX) && Number.isFinite(wheelZoom.panY));
const fallbackZoom = computeCursorZoomTarget({
  clientX: Number.NaN,
  clientY: Number.NaN,
  rect: null,
  currentZoom: 1,
  currentPanX: 0,
  currentPanY: 0,
  deltaY: -120
});
assert.ok(fallbackZoom.zoom > 1 && fallbackZoom.panX === 0 && fallbackZoom.panY === 0, 'Null rect / NaN pointer must fall back safely');

const motionFrames = buildSpiderAgentMotionStates({
  visibleNodes: layout.nodes,
  villageTime: 1.5,
  villageMotionMode: 'auto',
  spiderFlipped: false,
  reducedMotion: false,
  activeDash: null
});
assert.ok(motionFrames['agent:sannin'] && motionFrames['agent:jonin']);

// Structural verification of fullscreen night mission village, anti-slop cleanup & living ninja animations
const modalSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/activity/SpiderFullscreenModal.svelte'), 'utf8');
const summarySrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/activity/SpiderSummaryStrip.svelte'), 'utf8');
const backdropSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/activity/VillageBackdropSvg.svelte'), 'utf8');
const districtSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/activity/VillageDistrictBuildings.svelte'), 'utf8');
const petalSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/activity/VillagePetalCanvas.svelte'), 'utf8');
const dashSrc = fs.readFileSync(path.join(SRC_ROOT, 'components/Dashboard.svelte'), 'utf8');
const activitySrc = fs.readFileSync(path.join(SRC_ROOT, 'components/AgentActivity.svelte'), 'utf8');
const layoutSrc = fs.readFileSync(path.join(SRC_ROOT, 'routes/+layout.svelte'), 'utf8');
const heroSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/shared/ui/PageHero.svelte'), 'utf8');
assert.ok(modalSrc.includes('portalToBody') && modalSrc.includes('w-[100vw]') && modalSrc.includes('h-[100dvh]') && modalSrc.includes('overflow-clip'), 'Fullscreen modal must portal to body and cover 100vw/100vh without scrollbars');
assert.ok(modalSrc.includes('themeState') && !modalSrc.includes('nightMode={true}') && !modalSrc.includes('#050811'), 'Fullscreen modal must follow chosen theme appearance instead of forcing dark mode');
assert.ok(modalSrc.includes('village-night-vignette') && modalSrc.includes('fullscreen-detail-card') && modalSrc.includes('fullscreen-clean-counters'), 'Fullscreen modal must include theme edge vignette, slide-in detail card & clean counters');
assert.ok(!modalSrc.includes('animate-ping') && !modalSrc.includes('rounded-full'), 'Fullscreen header must have zero pulsing/colored status dots');
assert.ok(!summarySrc.includes('animate-ping') && !summarySrc.includes('rounded-full') && summarySrc.includes('Ninjas:') && summarySrc.includes('Weapons:') && summarySrc.includes('Clients:') && summarySrc.includes('Saved:'), 'Summary strip must render clean Ninjas/Weapons/Clients/Saved counters with zero dots');
assert.ok(!dashSrc.includes('Pulse Active') && !dashSrc.includes('telemetry-lamp-beacon') && !dashSrc.includes('>LIVE<') && !activitySrc.includes('Live SSE'), 'Overview and Activity must remove debug LIVE/Live SSE/Pulse Active slop');
assert.ok(!layoutSrc.includes('w-1.5 h-1.5 rounded-full') && !layoutSrc.includes('w-2 h-2 rounded-full') && !heroSrc.includes('w-1.5 h-1.5 rounded-full'), 'Shared layout and PageHero must have zero decorative title dots');
assert.ok(backdropSrc.includes('village-depth-fog') && backdropSrc.includes('desk-soft-shadow') && backdropSrc.includes('data-village-tree-sway') && backdropSrc.includes('data-village-lamp') && backdropSrc.includes('ambient-particles') && backdropSrc.includes('VillageDistrictBuildings'), 'VillageBackdropSvg must render depth fog, soft desk shadows, tree sway, lamp flicker, ambient particles & dojo-office districts');
assert.ok(districtSrc.includes('konoha-2d-districts') && districtSrc.includes('konoha-southern-river'), 'VillageDistrictBuildings must render Konoha dojo-office buildings & river');
assert.ok(petalSrc.includes('village-petal-canvas') && petalSrc.includes('reducedMotion'), 'VillagePetalCanvas must render sakura petals & fireflies with reducedMotion guard');
assert.ok(canvasSrc.includes('working-ring-') && canvasSrc.includes('working-foot-dust-') && canvasSrc.includes('village-dash-trail') && canvasSrc.includes('landing-dust-puff') && canvasSrc.includes('data-ninja-blink-cycle="5s"') && canvasSrc.includes('token-burst-layer') && canvasSrc.includes('data-nameplate-glow') && canvasSrc.includes('village-ground-surface') && canvasSrc.includes('VillagePetalCanvas'), 'SpiderCanvas must render working ring, circling foot dust, yellow dash trail, landing dust puff, 5s blink, token bursts, hover glow, ground surface & petal atmosphere');

const weaponIconSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/activity/WeaponIconSvg.svelte'), 'utf8');
assert.ok(!weaponIconSrc.includes('0,-9 8,5 -8,5') && !weaponIconSrc.includes('0,9 8,-5 -8,-5'), 'WeaponIconSvg must not render a six-pointed hexagram star for seal/akatsuki');
assert.ok(weaponIconSrc.includes('M 0,-12.5 L 10.5,-8.5') && weaponIconSrc.includes('var(--theme-focus)') && weaponIconSrc.includes('var(--theme-success)'), 'WeaponIconSvg must render a theme-token security shield emblem');

console.log('✅ village_activity: 9x4=36 2D WebP sprites, strict live contract, SSE coalescing, anti-slop cleanup & living ninja dynamics clean');
