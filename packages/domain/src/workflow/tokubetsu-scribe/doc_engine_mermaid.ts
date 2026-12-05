/**
 * Mermaid emitter for the diagram model `diagramCreate` already accepts.
 *
 * Pure: no I/O, no dependency. The same model must always produce the same
 * bytes, so a regenerated `.mmd` can be diffed against the committed copy.
 */

export interface DiagramNode {
  id?: unknown;
  label?: unknown;
  type?: unknown;
  group?: unknown;
  [key: string]: unknown;
}

export interface DiagramEdge {
  from?: unknown;
  to?: unknown;
  label?: unknown;
  [key: string]: unknown;
}

export interface DiagramGroup {
  id?: unknown;
  label?: unknown;
  nodes?: unknown;
  [key: string]: unknown;
}

export interface DiagramModel {
  title?: unknown;
  nodes?: unknown;
  edges?: unknown;
  groups?: unknown;
  direction?: unknown;
  [key: string]: unknown;
}

const SHAPE_WRAPPERS: Readonly<Record<string, readonly [string, string]>> = {
  decision: ['{{', '}}'],
  terminal: ['([', '])'],
  start: ['([', '])'],
  end: ['([', '])'],
  database: ['[(', ')]'],
  storage: ['[(', ')]']
};

const DEFAULT_SHAPE: readonly [string, string] = ['[', ']'];

// Mermaid reads `->`, `>`, quotes and the `|` of an edge label as syntax. Labels
// are caller prose, so encode rather than reject.
function escapeLabel(value: unknown): string {
  return String(value == null ? '' : value)
    .replace(/&/g, '#amp;')
    .replace(/"/g, '#quot;')
    .replace(/</g, '#lt;')
    .replace(/>/g, '#gt;')
    .replace(/\|/g, '#124;')
    .replace(/\r?\n/g, ' ')
    .trim();
}

/**
 * Mermaid ids are far stricter than the model's: `api gateway`, `svc:auth` and
 * `2fa` are all legal inputs and all illegal ids. Sanitise, then disambiguate so
 * two distinct nodes can never collapse into one id.
 */
function buildIdMap(nodes: readonly DiagramNode[]): Map<string, string> {
  const idMap = new Map<string, string>();
  const used = new Set<string>();
  for (const node of nodes) {
    const raw = String(node.id == null ? '' : node.id).trim();
    if (!raw) throw new Error('buildMermaid: every node needs a non-empty id');
    if (idMap.has(raw)) throw new Error(`buildMermaid: duplicate node id "${raw}"`);
    let base = raw.replace(/[^A-Za-z0-9_]/g, '_');
    if (!base) base = 'n';
    if (/^[0-9]/.test(base)) base = `n_${base}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) candidate = `${base}_${suffix++}`;
    used.add(candidate);
    idMap.set(raw, candidate);
  }
  return idMap;
}

function renderNode(node: DiagramNode, id: string): string {
  const label = escapeLabel(node.label != null ? node.label : node.id);
  const [open, close] = SHAPE_WRAPPERS[String(node.type || '').toLowerCase()] || DEFAULT_SHAPE;
  return `    ${id}${open}"${label}"${close}`;
}

function renderEdges(edges: readonly DiagramEdge[], idMap: Map<string, string>): string[] {
  const lines: string[] = [];
  for (const edge of edges) {
    const from = idMap.get(String(edge.from));
    const to = idMap.get(String(edge.to));
    if (!from || !to) {
      throw new Error(`buildMermaid: edge ${edge.from} -> ${edge.to} names a node the model does not hold`);
    }
    const label = escapeLabel(edge.label);
    lines.push(label ? `    ${from} -->|${label}| ${to}` : `    ${from} --> ${to}`);
  }
  return lines;
}

function groupMembers(group: DiagramGroup): string[] {
  return Array.isArray(group.nodes) ? group.nodes.map((n: unknown) => String(n)) : [];
}

function renderGroups(
  groups: readonly DiagramGroup[],
  nodes: readonly DiagramNode[],
  idMap: Map<string, string>,
  groupedIds: Set<string>
): string[] {
  const lines: string[] = [];
  groups.forEach((group, idx) => {
    const members = groupMembers(group);
    if (!members.length) return;
    const groupId = `g${idx}_${String(group.id || group.label || idx).replace(/[^A-Za-z0-9_]/g, '_') || 'group'}`;
    lines.push(`    subgraph ${groupId}["${escapeLabel(group.label || group.id || groupId)}"]`);
    for (const member of members) {
      const id = idMap.get(member);
      if (!id) throw new Error(`buildMermaid: group "${group.id || groupId}" names an unknown node "${member}"`);
      if (groupedIds.has(member)) continue;
      groupedIds.add(member);
      const node = nodes.find((candidate) => String(candidate.id) === member);
      if (node) lines.push(`  ${renderNode(node, id)}`);
    }
    lines.push('    end');
  });
  return lines;
}

/**
 * @param {object} model
 * @param {string} [model.title]
 * @param {Array}  [model.nodes]
 * @param {Array}  [model.edges]
 * @param {Array}  [model.groups]  { id, label, nodes: [ids] }
 * @param {string} [model.direction] 'TD' | 'LR' | 'BT' | 'RL'
 * @returns {string} Mermaid source, newline-terminated
 */
export function buildMermaid(model: Record<string, unknown> = {}): string {
  const nodes: DiagramNode[] = Array.isArray(model.nodes) ? (model.nodes as DiagramNode[]) : [];
  const edges: DiagramEdge[] = Array.isArray(model.edges) ? (model.edges as DiagramEdge[]) : [];
  const groups: DiagramGroup[] = Array.isArray(model.groups) ? (model.groups as DiagramGroup[]) : [];
  const direction = ['TD', 'TB', 'LR', 'RL', 'BT'].includes(String(model.direction || '').toUpperCase())
    ? String(model.direction).toUpperCase().replace('TB', 'TD')
    : 'TD';

  const idMap = buildIdMap(nodes);
  const lines: string[] = [];
  const title = escapeLabel(model.title);
  if (title) {
    lines.push('---', `title: ${title}`, '---');
  }
  lines.push(`flowchart ${direction}`);

  const groupedIds = new Set<string>();
  lines.push(...renderGroups(groups, nodes, idMap, groupedIds));
  for (const node of nodes) {
    if (groupedIds.has(String(node.id))) continue;
    const mapped = idMap.get(String(node.id));
    if (mapped) lines.push(renderNode(node, mapped));
  }
  lines.push(...renderEdges(edges, idMap));

  return `${lines.join('\n')}\n`;
}
