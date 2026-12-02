/**
 * Konoha 2D Village spatial layout, weapon-tool classification, and chakra tether calculation.
 * Maps live activity nodes into village stations, West Client Gateposts, and East Shinobi Armory weapons.
 */

import { getNinjaBySlug, type WeaponArchetype } from '#lib/shared/ui/ninjaRoster.ts';

export const POLL_MS = 4500;
export const VIEW_W = 1280;
export const VIEW_H = 760;
export const CENTER_X = 640;
export const CENTER_Y = 380;
export const VILLAGE_RING = { cx: 640, cy: 400, rx: 264, ry: 234 } as const;

export interface VillageStationAnchor {
  slug: string;
  x: number;
  y: number;
  station: string;
  zone: string;
}

export const VILLAGE_STATIONS: Record<string, VillageStationAnchor> = {
  sannin: { slug: 'sannin', x: 640, y: 372, station: 'Hokage Command Tower', zone: 'Central Plaza' },
  kage: { slug: 'kage', x: 640, y: 166, station: 'Kage Council Spire', zone: 'North Terrace' },
  anbu: { slug: 'anbu', x: 453, y: 235, station: 'ANBU Shadow Barracks', zone: 'West Fortress' },
  jonin: { slug: 'jonin', x: 827, y: 235, station: 'Craft & Motion Pavilion', zone: 'East Terrace' },
  genin: { slug: 'genin', x: 376, y: 400, station: 'Scout Training Grounds', zone: 'West Dojo' },
  chunin: { slug: 'chunin', x: 904, y: 400, station: 'Intel Courtyard', zone: 'East Quarter' },
  akatsuki: { slug: 'akatsuki', x: 453, y: 565, station: 'Barrier Watchtower', zone: 'South-West Gate' },
  'tokubetsu-jonin': { slug: 'tokubetsu-jonin', x: 827, y: 565, station: 'Archive Library', zone: 'South-East Hall' },
  tokubetsu: { slug: 'tokubetsu', x: 827, y: 565, station: 'Archive Library', zone: 'South-East Hall' },
  yamanaka: { slug: 'yamanaka', x: 640, y: 634, station: 'Illusion Atelier', zone: 'South Pavilion' }
};

export interface ToolWeaponSpec {
  type: WeaponArchetype;
  label: string;
  color: string;
}

const WEAPON_META: Record<WeaponArchetype, ToolWeaponSpec> = {
  kunai: { type: 'kunai', label: 'Kunai Blade', color: 'var(--theme-grad-1)' },
  shuriken: { type: 'shuriken', label: 'Wind Shuriken', color: 'var(--theme-grad-2)' },
  scroll: { type: 'scroll', label: 'Summoning Scroll', color: 'var(--theme-grad-3)' },
  katana: { type: 'katana', label: 'Shinobi Katana', color: 'var(--theme-grad-4)' },
  seal: { type: 'seal', label: 'Chakra Seal', color: 'var(--theme-success)' }
};

export function classifyToolWeapon(rawTool: string | null | undefined): ToolWeaponSpec {
  const name = String(rawTool || '').trim().toLowerCase();
  if (!name) return WEAPON_META.kunai;
  if (/(slop|security|akatsuki|audit|guard|auth|check|readiness|gate|lint|verify)/.test(name)) {
    return WEAPON_META.seal;
  }
  if (/(skill|doc|memory|context|plan|report|soul|presentation|spreadsheet|scribe|scroll)/.test(name)) {
    return WEAPON_META.scroll;
  }
  if (/(code_|search|symbol|impact|related|grep|find|index|web_|image_)/.test(name)) {
    return WEAPON_META.shuriken;
  }
  if (/(build|sannin|kage|anbu|jonin|deploy|qa_|codify|exec|run|write|edit)/.test(name)) {
    return WEAPON_META.katana;
  }
  return WEAPON_META.kunai;
}

export function clientLogoHref(clientKey: string | null | undefined): string {
  const key = String(clientKey || '').trim().toLowerCase();
  const map: Record<string, string> = {
    antigravity: '/logos/antigravity.svg',
    cursor: '/logos/cursor.svg',
    claudecode: '/logos/claude.svg',
    opencode: '/logos/opencode.svg',
    commandcode: '/logos/commandcode.svg',
    codex: '/logos/codex.svg',
    pi: '/logos/pi.svg',
    omp: '/logos/omp.svg'
  };
  return map[key] || '';
}

export function isNodeWorking(node: Record<string, any> | null | undefined): boolean {
  if (!node) return false;
  if (Number(node.in_flight || 0) > 0) return true;
  if (typeof node.working === 'boolean') return node.working;
  if (typeof node.active === 'boolean') return node.active;
  const st = String(node.status || '').trim().toLowerCase();
  return st === 'running' || st === 'executing' || st === 'active' || st === 'in_progress' || st === 'orchestrating';
}

export function resolveNodeDisplayStatus(node: Record<string, any> | null | undefined): string {
  if (!node) return 'standby';
  const working = isNodeWorking(node);
  const rawStatus = String(node.status || '').trim().toLowerCase();
  const rawExec = String(node.execution_status || '').trim().toLowerCase();

  if (working) {
    if (rawStatus === 'executing' || rawStatus === 'active' || rawStatus === 'orchestrating' || rawStatus === 'running') {
      return rawStatus;
    }
    return 'executing';
  }

  if (node.type === 'agent') {
    if (rawExec === 'awaiting-approval' || rawExec === 'queued' || rawExec === 'failed') {
      return rawExec;
    }
    if (rawStatus && rawStatus !== 'running' && rawStatus !== 'executing' && rawStatus !== 'active') {
      return rawStatus;
    }
    return 'standby';
  }

  if (rawStatus && rawStatus !== 'running' && rawStatus !== 'executing') {
    return rawStatus;
  }
  return 'idle';
}

export function resolveNodeFilterState(node: Record<string, any> | null | undefined): string {
  if (!node) return 'paused';
  if (isNodeWorking(node)) return 'running';
  const rawExec = String(node.execution_status || '').trim().toLowerCase();
  if (rawExec === 'awaiting-approval' || rawExec === 'queued' || rawExec === 'completed' || rawExec === 'failed' || rawExec === 'paused') {
    return rawExec;
  }
  return 'paused';
}

export interface RawGraphNode {
  id: string;
  key?: string;
  label?: string;
  type?: string;
  active?: boolean;
  working?: boolean;
  weapon?: { type?: string };
  [key: string]: unknown;
}

export interface RawGraphEdge {
  source?: string;
  target?: string;
  [key: string]: unknown;
}

export interface PositionedGraphNode extends RawGraphNode {
  x: number;
  y: number;
}

export interface GraphSnapshotLike {
  graph?: {
    nodes?: RawGraphNode[];
    edges?: RawGraphEdge[];
  };
  summary?: {
    spider_leg_count?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export function computeGraphPositions(snap: GraphSnapshotLike | null | undefined) {
  if (!snap?.graph?.nodes || !Array.isArray(snap.graph.nodes)) {
    return { nodes: [] as PositionedGraphNode[], edges: [] as Array<Record<string, unknown>>, nodeById: new Map<string, PositionedGraphNode>() };
  }
  const rawNodes: RawGraphNode[] = snap.graph.nodes;
  const rawEdges: RawGraphEdge[] = Array.isArray(snap.graph.edges) ? snap.graph.edges : [];
  const agentNodes = rawNodes.filter((n) => n && n.type === 'agent' && n.id !== 'agent:sannin');
  const clientNodes = rawNodes.filter((n) => n && n.type === 'client');
  const toolNodes = rawNodes.filter((n) => n && n.type === 'tool');

  const positioned: PositionedGraphNode[] = [];
  const nodeById = new Map<string, PositionedGraphNode>();

  const hubRaw = rawNodes.find((n) => n?.id === 'agent:sannin') || {
    id: 'agent:sannin',
    key: 'sannin',
    type: 'agent',
    label: '@sannin',
    role: 'MCP Router & Orchestrator',
    status: 'standby',
    active: false,
    call_count: 0,
    tokens_saved: 0
  };
  const sanninProfile = getNinjaBySlug('sannin');
  const hubAnchor = VILLAGE_STATIONS.sannin;
  const hubNode = {
    ...hubRaw,
    x: hubAnchor.x,
    y: hubAnchor.y,
    ring: 0,
    station: hubAnchor.station,
    zone: hubAnchor.zone,
    ninja: sanninProfile
  };
  positioned.push(hubNode);
  nodeById.set(hubNode.id, hubNode);

  let extraIdx = 0;
  agentNodes.forEach((node) => {
    const key = String(node.key || node.id || '').replace(/^agent:/, '').toLowerCase();
    const anchor = VILLAGE_STATIONS[key];
    const ninja = getNinjaBySlug(key);
    let x = CENTER_X;
    let y = CENTER_Y;
    let station = ninja.stationName;
    let zone = ninja.stationZone;
    if (anchor) {
      x = anchor.x;
      y = anchor.y;
      station = anchor.station;
      zone = anchor.zone;
    } else {
      const angle = (-Math.PI / 2) + ((extraIdx++ / Math.max(1, agentNodes.length)) * Math.PI * 2);
      x = Math.round(CENTER_X + Math.cos(angle) * 215);
      y = Math.round(CENTER_Y + Math.sin(angle) * 195);
    }
    const item = { ...node, x, y, ring: 1, station, zone, ninja };
    positioned.push(item);
    nodeById.set(item.id, item);
  });

  // West Village Gate — Client Harnesses staggered cleanly in two columns if > 6
  const clientCount = clientNodes.length;
  clientNodes.forEach((node, idx) => {
    const t = clientCount <= 1 ? 0.5 : idx / (clientCount - 1);
    const y = Math.round(138 + t * 504);
    const curveOffset = Math.sin(t * Math.PI) * 34;
    const x = Math.round(118 + curveOffset);
    const item = {
      ...node,
      x,
      y,
      ring: 2,
      logoSrc: clientLogoHref(node.key),
      station: 'West Village Gate'
    };
    positioned.push(item);
    nodeById.set(item.id, item);
  });

  // East Shinobi Armory — MCP Tool Weapons arranged in clean vertical armory columns
  const toolCount = toolNodes.length;
  const useTwoCols = toolCount > 8;
  toolNodes.forEach((node, idx) => {
    const col = useTwoCols ? idx % 2 : 0;
    const rowsInCol = useTwoCols ? Math.ceil(toolCount / 2) : toolCount;
    const row = useTwoCols ? Math.floor(idx / 2) : idx;
    const t = rowsInCol <= 1 ? 0.5 : row / (rowsInCol - 1);
    const y = Math.round(136 + t * 508 + (col === 1 ? 18 : 0));
    const curveOffset = Math.sin(t * Math.PI) * 24;
    const x = Math.round((useTwoCols ? (col === 0 ? 1052 : 1170) : 1136) - curveOffset);
    const weapon = classifyToolWeapon(node.key || node.label);
    const item = {
      ...node,
      x,
      y,
      ring: 2,
      weapon,
      station: `Armory · ${weapon.label}`
    };
    positioned.push(item);
    nodeById.set(item.id, item);
  });

  const positionedEdges = rawEdges
    .map((edge) => {
      if (!edge || !edge.source || !edge.target) return null;
      const src = nodeById.get(edge.source);
      const tgt = nodeById.get(edge.target);
      if (!src || !tgt) return null;
      const mx = (src.x + tgt.x) / 2;
      const my = (src.y + tgt.y) / 2 - 22;
      return {
        ...edge,
        x1: src.x,
        y1: src.y,
        x2: tgt.x,
        y2: tgt.y,
        curvePath: `M ${src.x.toFixed(1)} ${src.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${tgt.x.toFixed(1)} ${tgt.y.toFixed(1)}`
      };
    })
    .filter(Boolean);

  return { nodes: positioned, edges: positionedEdges, nodeById };
}

/**
 * Computes chakra weapon-tether vectors from working/focused ninjas to connected tools and stations.
 * Exported as both computeVillageChakras and computeSpiderLegs for seamless compatibility.
 */
export function computeVillageChakras({
  graphLayout,
  snapshot,
  sx,
  sy,
  phase,
  targetNodeId,
  reducedMotion
}: {
  graphLayout: { nodes: PositionedGraphNode[]; edges: ReadonlyArray<unknown> };
  snapshot: GraphSnapshotLike | null | undefined;
  sx: number;
  sy: number;
  phase: number;
  targetNodeId: string;
  reducedMotion: boolean;
}) {
  const nodes = graphLayout?.nodes || [];
  const toolAndAgentNodes = nodes.filter((n) => n.id !== targetNodeId && (n.type === 'tool' || n.type === 'agent'));
  const activeTargets = toolAndAgentNodes.filter((n) => isNodeWorking(n));
  const candidates = activeTargets.length >= 3 ? activeTargets : toolAndAgentNodes;
  const maxLinks = Math.max(6, Math.min(12, snapshot?.summary?.spider_leg_count || 8));

  const sorted = [...candidates]
    .map((n) => ({ node: n, dist: Math.hypot(n.x - sx, n.y - sy) }))
    .sort((a, b) => (isNodeWorking(b.node) ? 1 : 0) - (isNodeWorking(a.node) ? 1 : 0) || a.dist - b.dist)
    .slice(0, maxLinks);

  return sorted.map((entry, idx) => {
    const tx = entry.node.x;
    const ty = entry.node.y;
    const mx = (sx + tx) / 2;
    const wave = reducedMotion ? 0 : Math.sin(phase * 1.9 + idx * 0.9) * 14;
    const my = (sy + ty) / 2 - 28 + wave;
    const active = isNodeWorking(entry.node);

    return {
      id: `chakra-${idx}-${entry.node.id}`,
      path: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`,
      filamentPath: `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`,
      footX: tx,
      footY: ty,
      active,
      weaponType: entry.node.weapon?.type || 'kunai'
    };
  });
}

export function nodeTone(node: PositionedGraphNode | Record<string, unknown> | null | undefined): string {
  if (!node) return 'var(--color-primary)';
  if (node.type === 'agent') return isNodeWorking(node) ? 'var(--theme-grad-1)' : 'var(--color-primary)';
  if (node.type === 'client') return node.active ? 'var(--theme-success)' : 'var(--theme-grad-2)';
  return node.active ? 'var(--theme-grad-3)' : 'var(--theme-grad-4)';
}

export function formatRelativeTime(ts: unknown): string {
  if (!ts) return 'Standby';
  const raw = String(ts).trim();
  const ms = Date.parse(raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`);
  if (!Number.isFinite(ms)) return raw;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}
