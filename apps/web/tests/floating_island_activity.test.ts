#!/usr/bin/env node
/**
 * Unit & architectural contract tests for the 3D Floating-Island Konoha Ninja Village (`/activity`):
 *  - Verifies 4-island coordinates, all 9 ninja division assignments, and 3 elevated spline routes
 *  - Verifies operational state derivation (working, waiting_for_user, needs_look, standby),
 *    Operations summary (backend-provided + derived fallback), and live handoff arc activation
 *  - Verifies radar minimap projection (in-bounds, clamping, NaN fallback) and adaptive DPR ladder
 *  - Verifies liveActivityStream `server_metrics_updated` SSE handling and `full_state` short-circuit
 *  - Verifies <=700-line cap, zero raw WebGLRenderer, zero empty catch blocks, and clean disposal
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ISLAND_DEFINITIONS,
  ISLAND_BY_ID,
  SPLINE_ROUTES,
  CAMERA_PRESETS,
  computeAgentFocusCamera,
  resolveIslandForAgent,
  resolveAgentWorldPosition,
  resolveAgentOperationalState,
  deriveOperationsSummary,
  deriveActiveHandoffs,
  projectWorldToRadar,
  computeAdaptiveDpr,
  type IslandId
} from '../src/lib/features/activity/islandLayout.ts';
import {
  applyServerMetricsUpdate,
  applySseActivityHint,
  createActivityRealtimeController,
  type ActivityEventSourceLike,
  type SseServerMetricsEvent
} from '../src/lib/features/activity/liveActivityStream.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');

// 4 Floating Islands match canonical spatial staging
assert.equal(ISLAND_DEFINITIONS.length, 4, 'Must define exactly 4 floating division islands');
assert.deepEqual(ISLAND_BY_ID.command.position, [0, 0, 0]);
assert.deepEqual(ISLAND_BY_ID.engineering.position, [-56, 8, -36]);
assert.deepEqual(ISLAND_BY_ID.intel.position, [56, 5, -36]);
assert.deepEqual(ISLAND_BY_ID.security.position, [0, -10, 56]);

// All 9 ninjas map to expected division islands + negative fallback
const expectedDivision: Record<string, IslandId> = {
  sannin: 'command',
  kage: 'command',
  'tokubetsu-jonin': 'command',
  anbu: 'engineering',
  jonin: 'engineering',
  yamanaka: 'engineering',
  chunin: 'intel',
  genin: 'intel',
  akatsuki: 'security'
};
for (const [slug, islandId] of Object.entries(expectedDivision)) {
  assert.equal(resolveIslandForAgent(slug), islandId, `@${slug} must map to ${islandId} island`);
  const pos = resolveAgentWorldPosition(slug);
  assert.equal(pos.length, 3);
  assert.ok(pos.every((v) => Number.isFinite(v)), `World pos for @${slug} must be finite`);
}
assert.equal(resolveIslandForAgent('unknown-ninja'), 'command', 'Unknown slug must fall back to command');
assert.equal(resolveIslandForAgent('sannin', 'intel'), 'intel', 'Explicit backend squad/island overrides default');

// Spline routes and camera presets
assert.equal(SPLINE_ROUTES.length, 3, 'Must connect Command Center to all 3 outer islands');
for (const route of SPLINE_ROUTES) {
  assert.equal(route.from, 'command');
  assert.equal(route.controlPoints.length, 4, `Route ${route.id} must define 4 Catmull-Rom control points`);
  const startY = route.controlPoints[0][1];
  const peakY = route.controlPoints[1][1];
  assert.ok(peakY > startY + 5, `Route ${route.id} must arch gracefully above the island deck`);
}
assert.ok(CAMERA_PRESETS.overview.position[1] >= 60 && CAMERA_PRESETS.overview.position[2] >= 100);
const focusPose = computeAgentFocusCamera([-56, 9, -36]);
assert.deepEqual(focusPose.target, [-56, 11.4, -36]);

// Operational states, Operations summary (explicit & derived), and Handoffs
assert.equal(resolveAgentOperationalState({ active: true, working: true, status: 'executing' }), 'working');
assert.equal(resolveAgentOperationalState({ active: false, working: false, execution_status: 'awaiting-approval' }), 'waiting_for_user');
assert.equal(resolveAgentOperationalState({ active: false, working: false, execution_status: 'failed' }), 'needs_look');
assert.equal(resolveAgentOperationalState({ operational_state: 'waiting_for_user' }), 'waiting_for_user');
assert.equal(resolveAgentOperationalState({ active: false, status: 'standby' }), 'standby');
assert.equal(resolveAgentOperationalState(null), 'standby');

const derivedOps = deriveOperationsSummary({
  summary: { total_agents: 9 },
  graph: {
    nodes: [
      { id: 'agent:jonin', key: 'jonin', type: 'agent', active: true, working: true, status: 'executing' },
      { id: 'agent:kage', key: 'kage', type: 'agent', active: false, working: false, execution_status: 'awaiting-approval' },
      { id: 'agent:akatsuki', key: 'akatsuki', type: 'agent', active: false, working: false, execution_status: 'failed' },
      { id: 'agent:sannin', key: 'sannin', type: 'agent', active: false, working: false, status: 'standby' }
    ]
  }
});
assert.deepEqual(derivedOps, {
  working: 1,
  waiting_for_user: 1,
  needs_look: 1,
  standby: 6,
  team_load: 3,
  total_agents: 9
});

const backendOps = deriveOperationsSummary({
  operations: { working: 2, waiting_for_user: 1, needs_look: 0, standby: 6, team_load: 3, total_agents: 9 }
});
assert.deepEqual(backendOps, {
  working: 2,
  waiting_for_user: 1,
  needs_look: 0,
  standby: 6,
  team_load: 3,
  total_agents: 9
});

const handoffList = deriveActiveHandoffs({
  handoffs: [
    { from_agent: 'sannin', to_agent: 'jonin', tool: 'code_search', active: true },
    { from_agent: 'sannin', to_agent: 'akatsuki', tool: 'audit', active: false }
  ],
  graph: {
    nodes: [{ id: 'agent:chunin', key: 'chunin', type: 'agent', active: true, working: true, last_tool: 'web_search' }],
    edges: [{ id: 'h1', source: 'agent:sannin', target: 'agent:chunin', kind: 'handoff', active: true }]
  }
});
assert.equal(handoffList.find((h) => h.routeId === 'command-engineering')?.active, true);
assert.equal(handoffList.find((h) => h.routeId === 'command-intel')?.active, true);
assert.equal(handoffList.find((h) => h.routeId === 'command-security')?.active, false, 'Inactive handoff must not illuminate spline');

// Radar projection & Adaptive DPR ladder (happy + edge/negative)
const centerPt = projectWorldToRadar(0, 0, 156, 78);
assert.deepEqual(centerPt, { x: 78, y: 78 });
const clampedPt = projectWorldToRadar(999, -999, 156, 78);
assert.ok(Math.hypot(clampedPt.x - 78, clampedPt.y - 78) <= 65, 'Out-of-range radar dot must clamp inside disc');
assert.deepEqual(projectWorldToRadar(Number.NaN, Number.NaN, 156, 78), { x: 78, y: 78 });

assert.equal(computeAdaptiveDpr(6, 2), 2);
assert.equal(computeAdaptiveDpr(12, 2), 1.5);
assert.equal(computeAdaptiveDpr(16, 2), 1);
assert.equal(computeAdaptiveDpr(24, 2), 0.75);
assert.equal(computeAdaptiveDpr(6, 1), 1, 'Adaptive DPR must respect hardware dprCap');
assert.equal(computeAdaptiveDpr(-1, 2), 1.5, 'Invalid frame time falls back safely');

// SSE `server_metrics_updated` & rich `agent_activity_updated` integration
interface MockActivitySnap {
  ok?: boolean;
  seq?: number;
  summary?: { active_agents: number; total_agents: number; runtime_state: string };
  graph?: { nodes: Array<Record<string, unknown>>; edges: unknown[] };
  server?: SseServerMetricsEvent;
  operations?: Record<string, unknown>;
  handoffs?: unknown[];
}

const baseSnap: MockActivitySnap = {
  ok: true,
  summary: { active_agents: 0, total_agents: 9, runtime_state: 'standby' },
  graph: { nodes: [{ id: 'agent:jonin', key: 'jonin', type: 'agent', active: false, working: false, status: 'standby' }], edges: [] }
};
const withServer = applyServerMetricsUpdate(baseSnap, { cpu_pct: 18.4, delay_ms: 2.1, rss_mb: 142 }) as MockActivitySnap;
assert.equal(withServer.server?.cpu_pct, 18.4);
assert.equal(withServer.server?.delay_ms, 2.1);

const withRichHint = applySseActivityHint(baseSnap, {
  live_agents: ['jonin'],
  operations: { working: 1, waiting_for_user: 0, needs_look: 0, standby: 8, team_load: 1, total_agents: 9 },
  server: { cpu_pct: 22.5, delay_ms: 1.8, rss_mb: 150 },
  handoffs: [{ from_agent: 'sannin', to_agent: 'jonin', tool: 'build' }]
}) as MockActivitySnap;
assert.equal(withRichHint.operations?.working, 1);
assert.equal(withRichHint.server?.cpu_pct, 22.5);
assert.equal(withRichHint.handoffs?.length, 1);

type FakeEventSource = ActivityEventSourceLike & {
  emit: (type: string, payload: unknown) => void;
};
const fakeSources: FakeEventSource[] = [];
const serverMetricsEvents: SseServerMetricsEvent[] = [];
const receivedSnaps: MockActivitySnap[] = [];
let httpFetchCount = 0;
const ctrl = createActivityRealtimeController({
  pollMs: 60_000,
  targetWindow: null,
  targetDocument: null,
  createEventSource: () => {
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const es: FakeEventSource = {
      readyState: 1,
      onopen: null,
      onerror: null,
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type)?.push(fn);
      },
      emit(type: string, payload: unknown) {
        for (const fn of listeners.get(type) ?? []) fn(payload);
      },
      close() { this.readyState = 2; }
    };
    fakeSources.push(es);
    return es;
  },
  fetchSnapshot: async () => {
    httpFetchCount += 1;
    return { ok: true, seq: httpFetchCount, graph: { nodes: [], edges: [] } };
  },
  onSnapshot: (snap: MockActivitySnap) => { receivedSnaps.push(snap); },
  onServerMetrics: (m) => { serverMetricsEvents.push(m); }
});
ctrl.start();
await new Promise((r) => setTimeout(r, 20));
assert.equal(httpFetchCount, 1);
fakeSources[0].emit('connected', {
  data: JSON.stringify({ server: { cpu_pct: 11.1, delay_ms: 0.8, rss_mb: 120 } })
});
assert.equal(serverMetricsEvents.length, 1, 'connected SSE event must seed initial server metrics');
assert.equal(serverMetricsEvents[0].cpu_pct, 11.1);
fakeSources[0].emit('server_metrics_updated', {
  data: JSON.stringify({
    seq: 4,
    timestamp: '2026-11-27T08:00:00Z',
    operations: { working: 1, waiting_for_user: 0, needs_look: 0, standby: 8, team_load: 1, total_agents: 9 },
    server: { cpu_pct: 14.2, delay_ms: 1.4, rss_mb: 128, active_connections: 3 }
  })
});
assert.equal(serverMetricsEvents.length, 2);
assert.equal(serverMetricsEvents[1].server?.cpu_pct, 14.2);
const nestedApplied = applyServerMetricsUpdate(baseSnap, serverMetricsEvents[1]) as MockActivitySnap;
assert.equal(nestedApplied.server?.cpu_pct, 14.2);
assert.equal(nestedApplied.operations?.working, 1);
assert.equal(httpFetchCount, 1, 'server_metrics_updated must NOT trigger redundant HTTP snapshot polls');

fakeSources[0].emit('agent_activity_updated', {
  data: JSON.stringify({ full_state: true, seq: 99, graph: { nodes: [{ id: 'agent:sannin', type: 'agent' }], edges: [] } })
});
assert.equal(receivedSnaps.at(-1)?.seq, 99, 'full_state SSE payload must update snapshot immediately');
assert.equal(httpFetchCount, 1, 'full_state SSE payload must skip redundant HTTP snapshot poll');
ctrl.destroy();

// File-length caps, zero raw WebGLRenderer, zero empty catch blocks, clean GPU disposal
const moduleFiles = [
  'lib/features/activity/islandLayout.ts',
  'lib/features/activity/activityTelemetryStore.svelte.ts',
  'lib/features/activity/FloatingVillageCanvas.svelte',
  'lib/features/activity/FloatingVillageScene.svelte',
  'lib/features/activity/IslandPlatform.svelte',
  'lib/features/activity/SakuraAtmosphere.svelte',
  'lib/features/activity/ChakraSplineArc.svelte',
  'lib/features/activity/HokageMonolith.svelte',
  'lib/features/activity/NinjaAvatar3D.svelte',
  'lib/features/activity/ActivityTopBar.svelte',
  'lib/features/activity/ActivityGlassHud.svelte',
  'lib/features/activity/RadarMinimap.svelte',
  'lib/features/activity/TeamQuickJumpBar.svelte',
  'components/AgentActivity.svelte'
];
const emptyCatchRe = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)?\s*\}/;
for (const rel of moduleFiles) {
  const abs = path.join(SRC_ROOT, rel);
  assert.ok(fs.existsSync(abs), `Missing 3D activity module: ${rel}`);
  const src = fs.readFileSync(abs, 'utf8');
  const lines = src.split('\n').length;
  assert.ok(lines <= 700, `${rel} exceeds 700-line ceiling (${lines} lines)`);
  assert.ok(!/new\s+THREE\.WebGLRenderer\s*\(/.test(src), `${rel} must never instantiate raw THREE.WebGLRenderer`);
  assert.ok(!emptyCatchRe.test(src), `${rel} must not contain silent empty catch blocks`);
  assert.ok(!src.includes('animate-ping') && !src.includes('Live SSE'), `${rel} must remain zero-slop`);
}
const canvasSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/activity/FloatingVillageCanvas.svelte'), 'utf8');
assert.ok(canvasSrc.includes('themeState') && !canvasSrc.includes('nightMode={true}') && !canvasSrc.includes('#05070e'), 'FloatingVillageCanvas must respect chosen light/dark theme in 3D, fullscreen & 2D fallback');
for (const rel of [
  'lib/features/activity/IslandPlatform.svelte',
  'lib/features/activity/SakuraAtmosphere.svelte',
  'lib/features/activity/HokageMonolith.svelte',
  'lib/features/activity/ChakraSplineArc.svelte',
  'lib/features/activity/NinjaAvatar3D.svelte'
]) {
  const src = fs.readFileSync(path.join(SRC_ROOT, rel), 'utf8');
  assert.ok(src.includes('.dispose()'), `${rel} must dispose Three.js GPU resources on unmount`);
}

// Verify Blender-authored Konohagakure 3D GLB districts & twilight sky panorama assets
const MODELS_DIR = path.join(WEB_ROOT, 'static', 'models');
for (const glbName of ['konoha_command.glb', 'konoha_engineering.glb', 'konoha_intel.glb', 'konoha_security.glb']) {
  const full = path.join(MODELS_DIR, glbName);
  assert.ok(fs.existsSync(full), `Missing 3D village model: ${glbName}`);
  const buf = fs.readFileSync(full);
  assert.ok(buf.length > 5000 && buf.length < 600_000, `${glbName} size ${buf.length} outside expected web budget`);
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'glTF', `${glbName} must carry valid glTF binary header`);
}
const skyPath = path.join(MODELS_DIR, 'konoha_sky.webp');
assert.ok(fs.existsSync(skyPath), 'Missing Konoha twilight sky panorama WebP');
const skyBuf = fs.readFileSync(skyPath);
assert.equal(skyBuf.subarray(0, 4).toString('ascii'), 'RIFF', 'konoha_sky.webp must carry valid WebP header');
assert.ok(skyBuf.length > 5000 && skyBuf.length < 350_000, `konoha_sky.webp size ${skyBuf.length} outside budget`);

const layoutSrc = fs.readFileSync(path.join(SRC_ROOT, 'routes/+layout.svelte'), 'utf8');
assert.ok(layoutSrc.includes('!authState.isAuthenticated') && layoutSrc.includes('new EventSource(konohaApi.eventsUrl()'), '+layout.svelte must gate /api/v1/events EventSource on authState.isAuthenticated');

console.log('✅ floating_island_activity: 4-island staging, spline handoffs, HUD/radar math, SSE server metrics & clean Threlte disposal verified');
