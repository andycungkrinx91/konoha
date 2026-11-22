export const POLL_MS = 4500;
export const VIEW_W = 1200;
export const VIEW_H = 740;
export const CENTER_X = 600;
export const CENTER_Y = 370;

export function computeGraphPositions(snap) {
  if (!snap?.graph?.nodes) return { nodes: [], edges: [], nodeById: new Map() };
  const rawNodes = snap.graph.nodes;
  const rawEdges = snap.graph.edges || [];
  const agentNodes = rawNodes.filter((n) => n.type === 'agent' && n.id !== 'agent:sannin');
  const clientNodes = rawNodes.filter((n) => n.type === 'client');
  const toolNodes = rawNodes.filter((n) => n.type === 'tool');

  const positioned = [];
  const nodeById = new Map();

  const hub = rawNodes.find((n) => n.id === 'agent:sannin') || {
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
  const hubNode = { ...hub, x: CENTER_X, y: CENTER_Y, ring: 0 };
  positioned.push(hubNode);
  nodeById.set(hubNode.id, hubNode);

  const agentCount = Math.max(1, agentNodes.length);
  agentNodes.forEach((node, idx) => {
    const angle = (-Math.PI / 2) + ((idx / agentCount) * Math.PI * 2);
    const item = { ...node, x: CENTER_X + Math.cos(angle) * 172, y: CENTER_Y + Math.sin(angle) * 156, angle, ring: 1 };
    positioned.push(item);
    nodeById.set(item.id, item);
  });

  const clientCount = Math.max(1, clientNodes.length);
  clientNodes.forEach((node, idx) => {
    const t = clientCount === 1 ? 0.5 : idx / (clientCount - 1);
    const angle = (Math.PI * 0.62) + t * (Math.PI * 0.76);
    const item = { ...node, x: CENTER_X + Math.cos(angle) * 430, y: CENTER_Y + Math.sin(angle) * 265, angle, ring: 2 };
    positioned.push(item);
    nodeById.set(item.id, item);
  });

  const toolCount = Math.max(1, toolNodes.length);
  toolNodes.forEach((node, idx) => {
    const t = toolCount === 1 ? 0.5 : idx / (toolCount - 1);
    const angle = (-Math.PI * 0.38) + t * (Math.PI * 0.76);
    const item = { ...node, x: CENTER_X + Math.cos(angle) * 440, y: CENTER_Y + Math.sin(angle) * 270, angle, ring: 2 };
    positioned.push(item);
    nodeById.set(item.id, item);
  });

  const positionedEdges = rawEdges
    .map((edge) => {
      const src = nodeById.get(edge.source);
      const tgt = nodeById.get(edge.target);
      return src && tgt ? { ...edge, x1: src.x, y1: src.y, x2: tgt.x, y2: tgt.y } : null;
    })
    .filter(Boolean);

  return { nodes: positioned, edges: positionedEdges, nodeById };
}

export function computeSpiderLegs({ graphLayout, snapshot, sx, sy, phase, targetNodeId, reducedMotion }) {
  const allNodes = graphLayout.nodes.filter((n) => n.id !== targetNodeId);
  const activeTargets = allNodes.filter((n) => n.active);
  const candidates = activeTargets.length >= 4 ? activeTargets : allNodes;
  const legCount = Math.max(8, Math.min(12, snapshot?.summary?.spider_leg_count || 8));

  const sorted = [...candidates]
    .map((n) => ({ node: n, dist: Math.hypot(n.x - sx, n.y - sy) }))
    .sort((a, b) => (b.node.active ? 1 : 0) - (a.node.active ? 1 : 0) || a.dist - b.dist)
    .slice(0, legCount);

  return sorted.map((entry, idx) => {
    const side = idx % 2 === 0 ? 1 : -1;
    const tx = entry.node.x;
    const ty = entry.node.y;
    const dx = tx - sx;
    const dy = ty - sy;
    const reach = Math.min(Math.max(40, Math.hypot(dx, dy)) * 0.68, 155);
    const baseAngle = Math.atan2(dy, dx);
    const stride = reducedMotion ? 0 : Math.sin(phase * 2.4 + idx * 0.85) * 9;
    const footX = sx + Math.cos(baseAngle) * reach + Math.cos(baseAngle + Math.PI / 2) * stride;
    const footY = sy + Math.sin(baseAngle) * reach + Math.sin(baseAngle + Math.PI / 2) * stride;
    const kneeDist = reach * 0.54;
    const kneeLift = 26 * side + (reducedMotion ? 0 : Math.cos(phase * 2.4 + idx) * 6);
    const kneeX = sx + Math.cos(baseAngle) * kneeDist - Math.sin(baseAngle) * kneeLift;
    const kneeY = sy + Math.sin(baseAngle) * kneeDist + Math.cos(baseAngle) * kneeLift;

    return {
      id: `leg-${idx}-${entry.node.id}`,
      path: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${kneeX.toFixed(1)} ${kneeY.toFixed(1)} ${footX.toFixed(1)} ${footY.toFixed(1)}`,
      filamentPath: `M ${footX.toFixed(1)} ${footY.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`,
      footX,
      footY,
      active: entry.node.active
    };
  });
}

export function nodeTone(node) {
  if (node.type === 'agent') return node.active ? 'var(--theme-grad-1)' : 'var(--color-primary)';
  if (node.type === 'client') return node.active ? 'var(--theme-success)' : 'var(--theme-grad-2)';
  return node.active ? 'var(--theme-grad-3)' : 'var(--theme-grad-4)';
}

export function formatRelativeTime(ts) {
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
