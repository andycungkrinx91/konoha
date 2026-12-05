/**
 * Pure spatial geometry, division mapping, camera presets, operational state derivation,
 * and radar projection for the 3D Floating-Island Konoha Ninja Village.
 */

import { isNodeWorking } from './spiderLayout.ts';

export type IslandId = 'command' | 'engineering' | 'intel' | 'security';
export type CameraPresetId = 'overview' | IslandId;
export type AgentOperationalState = 'working' | 'waiting_for_user' | 'needs_look' | 'standby';

export interface IslandDefinition {
  id: IslandId;
  title: string;
  shortLabel: string;
  subtitle: string;
  position: readonly [number, number, number];
  radius: number;
  accent: string;
  glowHex: string;
  members: readonly string[];
  landmark: 'monolith' | 'workstations' | 'archives' | 'gate';
}

export interface AgentIslandSlot {
  slug: string;
  islandId: IslandId;
  localPosition: readonly [number, number, number];
  deskOffset: readonly [number, number, number];
  deskYaw: number;
}

export interface CameraPose {
  position: readonly [number, number, number];
  target: readonly [number, number, number];
}

export interface SplineRouteDefinition {
  id: string;
  from: IslandId;
  to: IslandId;
  accent: string;
  controlPoints: readonly (readonly [number, number, number])[];
}

export interface VillageOperationsSummary {
  working: number;
  waiting_for_user: number;
  needs_look: number;
  standby: number;
  team_load: number;
  total_agents: number;
}

export interface IslandHandoffActivity {
  routeId: string;
  from: IslandId;
  to: IslandId;
  active: boolean;
  intensity: number;
  pulseCount: number;
  latestTool: string;
}

export const STATE_COLORS: Record<AgentOperationalState, string> = {
  working: '#10b981',
  waiting_for_user: '#f59e0b',
  needs_look: '#f43f5e',
  standby: '#38bdf8'
};

export const ISLAND_DEFINITIONS: readonly IslandDefinition[] = [
  {
    id: 'command',
    title: 'Command Center',
    shortLabel: 'Command',
    subtitle: 'Hokage Monolith & Council',
    position: [0, 0, 0],
    radius: 20,
    accent: '#38bdf8',
    glowHex: '#0ea5e9',
    members: ['sannin', 'kage', 'tokubetsu-jonin'],
    landmark: 'monolith'
  },
  {
    id: 'engineering',
    title: 'Engineering & Labs',
    shortLabel: 'Engineering',
    subtitle: 'Forge Desks & Holo-Screens',
    position: [-56, 8, -36],
    radius: 17,
    accent: '#a855f7',
    glowHex: '#9333ea',
    members: ['anbu', 'jonin', 'yamanaka'],
    landmark: 'workstations'
  },
  {
    id: 'intel',
    title: 'Intel Courtyard',
    shortLabel: 'Intel',
    subtitle: 'Archives & Scout Glider',
    position: [56, 5, -36],
    radius: 16,
    accent: '#10b981',
    glowHex: '#059669',
    members: ['chunin', 'genin'],
    landmark: 'archives'
  },
  {
    id: 'security',
    title: 'Security Perimeter',
    shortLabel: 'Security',
    subtitle: 'Barrier Gate & Sealing Obelisks',
    position: [0, -10, 56],
    radius: 15,
    accent: '#f43f5e',
    glowHex: '#e11d48',
    members: ['akatsuki'],
    landmark: 'gate'
  }
] as const;

export const ISLAND_BY_ID: Record<IslandId, IslandDefinition> = {
  command: ISLAND_DEFINITIONS[0],
  engineering: ISLAND_DEFINITIONS[1],
  intel: ISLAND_DEFINITIONS[2],
  security: ISLAND_DEFINITIONS[3]
};

export const AGENT_ISLAND_SLOTS: Record<string, AgentIslandSlot> = {
  sannin: { slug: 'sannin', islandId: 'command', localPosition: [0, 0.9, 8.6], deskOffset: [0, 0.45, -2.6], deskYaw: 0 },
  kage: { slug: 'kage', islandId: 'command', localPosition: [-8.6, 0.9, -4.8], deskOffset: [2.2, 0.45, 1.4], deskYaw: 0.65 },
  'tokubetsu-jonin': { slug: 'tokubetsu-jonin', islandId: 'command', localPosition: [8.6, 0.9, -4.8], deskOffset: [-2.2, 0.45, 1.4], deskYaw: -0.65 },
  tokubetsu: { slug: 'tokubetsu-jonin', islandId: 'command', localPosition: [8.6, 0.9, -4.8], deskOffset: [-2.2, 0.45, 1.4], deskYaw: -0.65 },
  anbu: { slug: 'anbu', islandId: 'engineering', localPosition: [-6.6, 0.9, -3.4], deskOffset: [1.8, 0.45, 1.4], deskYaw: 0.55 },
  jonin: { slug: 'jonin', islandId: 'engineering', localPosition: [0.6, 0.9, 6.4], deskOffset: [0, 0.45, -2.2], deskYaw: 0 },
  yamanaka: { slug: 'yamanaka', islandId: 'engineering', localPosition: [6.8, 0.9, -3.2], deskOffset: [-1.8, 0.45, 1.4], deskYaw: -0.55 },
  chunin: { slug: 'chunin', islandId: 'intel', localPosition: [-5.8, 0.9, 2.8], deskOffset: [1.9, 0.45, -1.2], deskYaw: -0.45 },
  genin: { slug: 'genin', islandId: 'intel', localPosition: [5.8, 0.9, -2.2], deskOffset: [-1.9, 0.45, 1.2], deskYaw: 0.45 },
  akatsuki: { slug: 'akatsuki', islandId: 'security', localPosition: [0, 0.9, -2.4], deskOffset: [0, 0.45, 2.8], deskYaw: Math.PI }
};

export const CAMERA_PRESETS: Record<CameraPresetId, CameraPose> = {
  overview: { position: [0, 78, 138], target: [0, -2, 8] },
  command: { position: [0, 22, 36], target: [0, 3, 0] },
  engineering: { position: [-76, 27, -2], target: [-56, 9.5, -36] },
  intel: { position: [76, 24, -2], target: [56, 6.5, -36] },
  security: { position: [0, 13, 88], target: [0, -8, 56] }
};

export function normalizeNinjaSlug(raw: unknown): string {
  const clean = String(raw || '').trim().toLowerCase().replace(/^@+/, '').replace(/^agent:/, '');
  if (clean === 'tokubetsu') return 'tokubetsu-jonin';
  return clean;
}

export function resolveIslandForAgent(rawSlug: unknown, rawSquad?: unknown): IslandId {
  const squad = String(rawSquad || '').trim().toLowerCase();
  if (squad === 'command' || squad === 'engineering' || squad === 'intel' || squad === 'security') {
    return squad;
  }
  const slug = normalizeNinjaSlug(rawSlug);
  return AGENT_ISLAND_SLOTS[slug]?.islandId || 'command';
}

export function resolveAgentWorldPosition(rawSlug: unknown, rawSquad?: unknown): [number, number, number] {
  const slug = normalizeNinjaSlug(rawSlug);
  const slot = AGENT_ISLAND_SLOTS[slug];
  const islandId = resolveIslandForAgent(slug, rawSquad);
  const island = ISLAND_BY_ID[islandId];
  const local = slot ? slot.localPosition : [0, 0.9, 0];
  return [
    island.position[0] + local[0],
    island.position[1] + local[1],
    island.position[2] + local[2]
  ];
}

export function computeAgentFocusCamera(worldPos: readonly [number, number, number]): CameraPose {
  const [x, y, z] = worldPos;
  return {
    position: [x + 9.5, y + 10.5, z + 19],
    target: [x, y + 2.4, z]
  };
}

export function computeSplineControlPoints(
  from: IslandId,
  to: IslandId
): readonly (readonly [number, number, number])[] {
  const a = ISLAND_BY_ID[from].position;
  const b = ISLAND_BY_ID[to].position;
  const dx = b[0] - a[0];
  const dz = b[2] - a[2];
  const dist = Math.hypot(dx, dz) || 1;
  const ux = dx / dist;
  const uz = dz / dist;
  const rA = ISLAND_BY_ID[from].radius * 0.86;
  const rB = ISLAND_BY_ID[to].radius * 0.86;

  const start: [number, number, number] = [a[0] + ux * rA, a[1] + 0.6, a[2] + uz * rA];
  const end: [number, number, number] = [b[0] - ux * rB, b[1] + 0.6, b[2] - uz * rB];
  const peakY = Math.max(a[1], b[1]) + 13;

  const mid1: [number, number, number] = [
    start[0] + (end[0] - start[0]) * 0.33,
    peakY,
    start[2] + (end[2] - start[2]) * 0.33
  ];
  const mid2: [number, number, number] = [
    start[0] + (end[0] - start[0]) * 0.67,
    peakY - 1.5,
    start[2] + (end[2] - start[2]) * 0.67
  ];
  return [start, mid1, mid2, end];
}

export const SPLINE_ROUTES: readonly SplineRouteDefinition[] = [
  {
    id: 'command-engineering',
    from: 'command',
    to: 'engineering',
    accent: '#a855f7',
    controlPoints: computeSplineControlPoints('command', 'engineering')
  },
  {
    id: 'command-intel',
    from: 'command',
    to: 'intel',
    accent: '#10b981',
    controlPoints: computeSplineControlPoints('command', 'intel')
  },
  {
    id: 'command-security',
    from: 'command',
    to: 'security',
    accent: '#f43f5e',
    controlPoints: computeSplineControlPoints('command', 'security')
  }
];

export function resolveAgentOperationalState(node: Record<string, any> | null | undefined): AgentOperationalState {
  if (!node) return 'standby';
  const explicit = String(node.operational_state || node.harness_state || '').trim().toLowerCase();
  if (explicit === 'working' || explicit === 'waiting_for_user' || explicit === 'needs_look' || explicit === 'standby') {
    return explicit;
  }
  if (isNodeWorking(node)) return 'working';
  const exec = String(node.execution_status || '').trim().toLowerCase();
  const status = String(node.status || '').trim().toLowerCase();
  if (node.needs_look === true || exec === 'failed' || status === 'failed' || status === 'error') {
    return 'needs_look';
  }
  if (node.waiting_for_user === true || exec === 'awaiting-approval' || status === 'awaiting-approval' || status === 'waiting_for_user') {
    return 'waiting_for_user';
  }
  return 'standby';
}

interface SnapshotNodeLike {
  id?: string;
  key?: string;
  type?: string;
  island?: string;
  squad?: string;
  last_tool?: string;
  tool?: string;
  [key: string]: unknown;
}

interface SnapshotLike {
  operations?: Record<string, unknown>;
  summary?: Record<string, unknown>;
  handoffs?: Array<Record<string, unknown>>;
  graph?: {
    nodes?: SnapshotNodeLike[];
    edges?: Array<Record<string, unknown>>;
  };
  [key: string]: unknown;
}

export function deriveOperationsSummary(
  snapshot: SnapshotLike | null | undefined,
  agentNodes: readonly SnapshotNodeLike[] = []
): VillageOperationsSummary {
  const ops = snapshot?.operations;
  if (ops && typeof ops === 'object' && Number.isFinite(Number(ops.total_agents))) {
    const working = Math.max(0, Number(ops.working || 0));
    const waiting = Math.max(0, Number(ops.waiting_for_user || 0));
    const needsLook = Math.max(0, Number(ops.needs_look || 0));
    const total = Math.max(1, Number(ops.total_agents || 9));
    const standby = Number.isFinite(Number(ops.standby))
      ? Math.max(0, Number(ops.standby))
      : Math.max(0, total - working - waiting - needsLook);
    const teamLoad = Number.isFinite(Number(ops.team_load))
      ? Math.max(0, Number(ops.team_load))
      : working + waiting + needsLook;
    return { working, waiting_for_user: waiting, needs_look: needsLook, standby, team_load: teamLoad, total_agents: total };
  }

  const agents = agentNodes.length > 0
    ? agentNodes.filter((n) => n && n.type === 'agent')
    : Array.isArray(snapshot?.graph?.nodes)
      ? snapshot.graph.nodes.filter((n) => n && n.type === 'agent')
      : [];

  let working = 0;
  let waiting = 0;
  let needsLook = 0;
  let standby = 0;
  for (const agent of agents) {
    const st = resolveAgentOperationalState(agent);
    if (st === 'working') working += 1;
    else if (st === 'waiting_for_user') waiting += 1;
    else if (st === 'needs_look') needsLook += 1;
    else standby += 1;
  }
  const totalAgents = Math.max(agents.length, Number(snapshot?.summary?.total_agents || 0), 9);
  if (agents.length < totalAgents) {
    standby += totalAgents - agents.length;
  }
  return {
    working,
    waiting_for_user: waiting,
    needs_look: needsLook,
    standby,
    team_load: working + waiting + needsLook,
    total_agents: totalAgents
  };
}

export function deriveActiveHandoffs(
  snapshot: SnapshotLike | null | undefined,
  agentNodes: readonly SnapshotNodeLike[] = []
): IslandHandoffActivity[] {
  const byRoute = new Map<string, IslandHandoffActivity>();
  for (const route of SPLINE_ROUTES) {
    byRoute.set(route.id, {
      routeId: route.id,
      from: route.from,
      to: route.to,
      active: false,
      intensity: 0.28,
      pulseCount: 2,
      latestTool: ''
    });
  }

  const markRoute = (a: IslandId, b: IslandId, tool = '', weight = 1) => {
    const targetIsland = a === 'command' ? b : b === 'command' ? a : b;
    if (targetIsland === 'command') return;
    const key = `command-${targetIsland}`;
    const entry = byRoute.get(key);
    if (!entry) return;
    entry.active = true;
    entry.intensity = Math.min(1, Math.max(entry.intensity, 0.72 + weight * 0.14));
    entry.pulseCount = Math.min(10, Math.max(entry.pulseCount, 4 + Math.min(6, weight * 2)));
    if (tool && !entry.latestTool) entry.latestTool = tool;
  };

  if (Array.isArray(snapshot?.handoffs)) {
    for (const h of snapshot.handoffs) {
      if (!h || h.active === false) continue;
      const fromIsland = resolveIslandForAgent(h.from_agent || h.source, h.from_island as string | undefined);
      const toIsland = resolveIslandForAgent(h.to_agent || h.target, h.to_island as string | undefined);
      markRoute(fromIsland, toIsland, String(h.tool || ''), 2);
    }
  }

  if (Array.isArray(snapshot?.graph?.edges)) {
    for (const e of snapshot.graph.edges) {
      if (!e || !e.active) continue;
      const src = String(e.source || '');
      const tgt = String(e.target || '');
      if (src.startsWith('agent:') && tgt.startsWith('agent:')) {
        markRoute(resolveIslandForAgent(src), resolveIslandForAgent(tgt), String(e.label || ''), e.kind === 'handoff' ? 2 : 1);
      }
    }
  }

  const agents = agentNodes.length > 0
    ? agentNodes
    : Array.isArray(snapshot?.graph?.nodes)
      ? snapshot.graph.nodes.filter((n) => n && n.type === 'agent')
      : [];
  for (const agent of agents) {
    if (!agent || !isNodeWorking(agent)) continue;
    const isl = resolveIslandForAgent(agent.key || agent.id, agent.island || agent.squad);
    if (isl !== 'command') {
      markRoute('command', isl, String(agent.last_tool || agent.tool || ''), 1);
    }
  }

  return Array.from(byRoute.values());
}

export function projectWorldToRadar(
  x: number,
  z: number,
  radarSize = 156,
  worldRange = 78
): { x: number; y: number } {
  const half = radarSize / 2;
  const maxR = half - 14;
  const nx = Number.isFinite(x) ? x / worldRange : 0;
  const nz = Number.isFinite(z) ? z / worldRange : 0;
  const mag = Math.hypot(nx, nz);
  const clampedScale = mag > 1 ? 1 / mag : 1;
  return {
    x: Number((half + nx * clampedScale * maxR).toFixed(1)),
    y: Number((half + nz * clampedScale * maxR).toFixed(1))
  };
}

export function computeAdaptiveDpr(avgFrameMs: number, maxDpr = 2): number {
  const cap = Math.max(0.75, Math.min(2, Number.isFinite(maxDpr) ? maxDpr : 1));
  if (!Number.isFinite(avgFrameMs) || avgFrameMs <= 0) return Math.min(cap, 1.5);
  let target = 2;
  if (avgFrameMs > 18) target = 0.75;
  else if (avgFrameMs > 14) target = 1;
  else if (avgFrameMs >= 10) target = 1.5;
  return Math.min(cap, target);
}
