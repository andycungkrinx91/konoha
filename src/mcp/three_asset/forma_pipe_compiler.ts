'use strict';

/**
 * Pure SceneSpec -> Forma-Pipe compiler for Stage-1 Yamanaka 3D geometry.
 * Translates Y-up Three.js scene specs (including lathe, tube, capsule, CSG,
 * and part.size hints) into strict watertight Z-up Forma-Pipe scripts.
 */

const RESERVED_FORMA_IDS = new Set([
  'box', 'cyl', 'cone', 'sphere', 'torus', 'pipe', 'revolve', 'extrude2d', 'loft',
  'sheet', 'gear', 'arc_tube', 'tube', 'thread', 'text3d', 'add', 'cut', 'intersect',
  'mirror', 'array', 'radial', 'shell', 'subsurf', 'bevel', 'extrude', 'inset',
  'move', 'rot', 'scale', 'align', 'on', 'align_z0', 'mat', 'color', 'smooth',
  'flat', 'group', 'inst', 'units', 'clearance', 'section', 'def', 'for', 'in',
  'range', 'del', 'true', 'false', 'load'
]);

export interface FormaCompileResult {
  script: string;
  partNames: string[];
  warnings: string[];
}

export interface SpecNodeLike {
  name?: string;
  part?: { primitive?: string; size?: number[] };
  geometry?: { type?: string; params?: Record<string, unknown> };
  material?: {
    color?: string;
    roughness?: number;
    metalness?: number;
    emissive?: string;
    transmission?: number;
  };
  transform?: {
    position?: number[];
    rotation?: number[];
    scale?: number[];
  };
  csg?: {
    op?: string;
    operands?: SpecNodeLike[];
  };
}

export interface SceneSpecLike {
  name?: string;
  forma_pipe?: string;
  style?: { bevel?: number };
  nodes?: SpecNodeLike[];
  [key: string]: unknown;
}

function safeNum(val: unknown, fallback: number, min = -1000, max = 1000): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.max(min, Math.min(max, n)).toFixed(4));
}

function posNum(val: unknown, fallback: number, min = 0.01, max = 200): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Number(Math.max(min, Math.min(max, n)).toFixed(4));
}

function hexToRgbTuple(hex: unknown): [number, number, number] {
  const raw = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : '';
  const expanded = raw.length === 3
    ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`
    : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) return [0.72, 0.74, 0.78];
  return [
    Number((parseInt(expanded.slice(0, 2), 16) / 255).toFixed(3)),
    Number((parseInt(expanded.slice(2, 4), 16) / 255).toFixed(3)),
    Number((parseInt(expanded.slice(4, 6), 16) / 255).toFixed(3))
  ];
}

function sanitizeIdentifier(raw: string | undefined, index: number, used: Set<string>): string {
  let base = String(raw || `part_${index + 1}`)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '');
  if (!base || !/^[a-z]/.test(base) || RESERVED_FORMA_IDS.has(base)) {
    base = `p_${base || index + 1}`;
  }
  let candidate = base.slice(0, 40);
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 34)}_${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function extractSizeHint(node: SpecNodeLike): [number, number, number] | null {
  const raw = Array.isArray(node.geometry?.params?.size)
    ? (node.geometry?.params?.size as unknown[])
    : Array.isArray(node.part?.size)
      ? node.part.size
      : null;
  if (!raw || raw.length < 3) return null;
  return [posNum(raw[0], 0.5), posNum(raw[1], 0.5), posNum(raw[2], 0.5)];
}

function compileLatheProfile(profile: unknown): string | null {
  if (!Array.isArray(profile) || profile.length < 2) return null;
  const pts: Array<[number, number]> = [];
  for (const entry of profile) {
    if (Array.isArray(entry) && entry.length >= 2) {
      pts.push([posNum(entry[0], 0.08, 0.005, 50), safeNum(entry[1], 0, -50, 50)]);
    } else if (entry && typeof entry === 'object') {
      const obj = entry as { x?: unknown; r?: unknown; y?: unknown; z?: unknown };
      pts.push([posNum(obj.r ?? obj.x, 0.08, 0.005, 50), safeNum(obj.z ?? obj.y, 0, -50, 50)]);
    }
  }
  const deduped: Array<[number, number]> = [];
  for (const pt of pts) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.abs(pt[0] - prev[0]) > 0.001 || Math.abs(pt[1] - prev[1]) > 0.001) {
      deduped.push(pt);
    }
  }
  if (deduped.length < 2) return null;
  return `revolve([${deduped.map(([r, z]) => `(${r}, ${z})`).join(', ')}], segs=32)`;
}

function compileTubePoints(points: unknown, radius: number): string | null {
  if (!Array.isArray(points) || points.length < 2) return null;
  const pts: string[] = [];
  for (const entry of points) {
    if (Array.isArray(entry) && entry.length >= 3) {
      pts.push(`(${safeNum(entry[0], 0)}, ${safeNum(-Number(entry[2] || 0), 0)}, ${safeNum(entry[1], 0)})`);
    }
  }
  if (pts.length < 2) return null;
  return `tube([${pts.join(', ')}], r=${posNum(radius, 0.05, 0.005, 10)})`;
}

function compilePrimitiveExpr(node: SpecNodeLike, styleBevel: number): { expr: string; warning?: string } {
  const geoType = String(node.geometry?.type || node.part?.primitive || 'box').toLowerCase();
  const p = node.geometry?.params || {};
  const sizeHint = extractSizeHint(node);

  if (geoType === 'lathe') {
    const rev = compileLatheProfile(p.profile ?? p.points);
    if (rev) return { expr: rev };
    const r = sizeHint ? posNum(Math.max(sizeHint[0], sizeHint[2]) / 2, 0.35) : posNum(p.radius ?? p.r, 0.35);
    const h = sizeHint ? sizeHint[1] : posNum(p.height ?? p.h, 0.7);
    return { expr: `cyl(${r}, ${h}, segs=32)` };
  }
  if (geoType === 'tube') {
    const tb = compileTubePoints(p.points ?? p.path, Number(p.radius ?? p.r) || 0.06);
    if (tb) return { expr: tb };
    const r = posNum(p.radius ?? p.r, sizeHint ? Math.min(sizeHint[0], sizeHint[2]) / 2 : 0.08);
    const h = sizeHint ? sizeHint[1] : posNum(p.height ?? p.h ?? p.length ?? p.len, 0.8);
    return { expr: `cyl(${r}, ${h}, segs=24)` };
  }
  if (geoType === 'sphere' || geoType === 'dodecahedron' || geoType === 'icosahedron' || geoType === 'metaball') {
    const r = posNum(p.radius ?? p.r, sizeHint ? Math.max(sizeHint[0], sizeHint[1], sizeHint[2]) / 2 : 0.5);
    return { expr: `sphere(${r})` };
  }
  if (geoType === 'capsule') {
    const r = posNum(p.radius ?? p.r, sizeHint ? Math.min(sizeHint[0], sizeHint[2]) / 2 : 0.18);
    const bodyH = posNum(p.length ?? p.len ?? p.height ?? p.h, sizeHint ? Math.max(0.05, sizeHint[1] - r * 2) : 0.6);
    const half = Number((bodyH / 2).toFixed(4));
    return { expr: `cyl(${r}, ${bodyH}, segs=28) | add(sphere(${r}), at=(0, 0, ${half})) | add(sphere(${r}), at=(0, 0, -${half}))` };
  }
  if (geoType === 'cylinder') {
    const rTop = posNum(p.radiusTop ?? p.rTop ?? p.r_top ?? p.radius ?? p.r, sizeHint ? Math.max(sizeHint[0], sizeHint[2]) / 2 : 0.35);
    const rBot = posNum(p.radiusBottom ?? p.rBot ?? p.rBottom ?? p.r_bottom ?? p.radius ?? p.r, rTop);
    const h = posNum(p.height ?? p.h ?? p.length ?? p.len, sizeHint ? sizeHint[1] : 1.0);
    return Math.abs(rTop - rBot) > 0.005 ? { expr: `cone(${rBot}, ${rTop}, ${h})` } : { expr: `cyl(${rTop}, ${h}, segs=32)` };
  }
  if (geoType === 'cone') {
    const r = posNum(p.radius ?? p.r ?? p.radiusBottom ?? p.rBot, sizeHint ? Math.max(sizeHint[0], sizeHint[2]) / 2 : 0.4);
    const h = posNum(p.height ?? p.h, sizeHint ? sizeHint[1] : 1.0);
    return { expr: `cone(${r}, 0.005, ${h})` };
  }
  if (geoType === 'torus' || geoType === 'torusknot') {
    const major = posNum(p.radius ?? p.r, sizeHint ? Math.max(sizeHint[0], sizeHint[2]) / 2 : 0.5, 0.02);
    const minor = posNum(p.tube ?? p.tubeRadius, Math.min(0.15, major * 0.35), 0.008, major * 0.85);
    return { expr: `torus(${major}, ${minor})` };
  }
  if (geoType === 'plane') {
    const w = posNum(p.width ?? p.w, sizeHint ? sizeHint[0] : 1.0);
    const h = posNum(p.height ?? p.h ?? p.depth ?? p.d, sizeHint ? sizeHint[2] : 1.0);
    return { expr: `box(${w}, ${h}, 0.04)` };
  }

  const sx = posNum(p.width ?? p.w ?? p.sx, sizeHint ? sizeHint[0] : 1.0);
  const sz = posNum(p.height ?? p.h ?? p.sy, sizeHint ? sizeHint[1] : 1.0);
  const sy = posNum(p.depth ?? p.d ?? p.sz, sizeHint ? sizeHint[2] : 1.0);
  const minDim = Math.min(sx, sy, sz);
  const rawBevel = geoType === 'roundedbox'
    ? posNum(p.radius, Math.max(styleBevel, minDim * 0.06), 0.005)
    : styleBevel > 0
      ? styleBevel
      : 0;
  const bevelWidth = rawBevel > 0 ? Number(Math.min(rawBevel, minDim * 0.12).toFixed(4)) : 0;
  const base = `box(${sx}, ${sy}, ${sz})`;
  return { expr: bevelWidth >= 0.005 ? `${base} | bevel(vertical, ${bevelWidth})` : base };
}

function compileTransformAndMaterial(node: SpecNodeLike, matIndex: number): string[] {
  const ops: string[] = [];
  const mat = node.material;
  if (mat) {
    const [r, g, b] = hexToRgbTuple(mat.color);
    const metallic = safeNum(mat.metalness, 0.1, 0, 1);
    const roughness = safeNum(mat.roughness, 0.45, 0.02, 1);
    const extras: string[] = [];
    if (mat.emissive) {
      const [er, eg, eb] = hexToRgbTuple(mat.emissive);
      extras.push(`emissive=(${er}, ${eg}, ${eb})`);
    }
    if (typeof mat.transmission === 'number' && mat.transmission > 0.05) {
      extras.push(`transmission=${safeNum(mat.transmission, 0, 0, 1)}`);
    }
    const extraSuffix = extras.length ? `, ${extras.join(', ')}` : '';
    ops.push(`mat("m_${matIndex}", color=(${r}, ${g}, ${b}), metallic=${metallic}, roughness=${roughness}${extraSuffix})`);
  }

  const sc = node.transform?.scale;
  if (Array.isArray(sc) && sc.length >= 3) {
    const sx = posNum(sc[0], 1, 0.02, 50);
    const sy = posNum(sc[2], 1, 0.02, 50);
    const sz = posNum(sc[1], 1, 0.02, 50);
    if (Math.abs(sx - 1) > 0.001 || Math.abs(sy - 1) > 0.001 || Math.abs(sz - 1) > 0.001) {
      ops.push(`scale(${sx}, ${sy}, ${sz})`);
    }
  }

  const rot = node.transform?.rotation;
  if (Array.isArray(rot) && rot.length >= 3) {
    const degX = safeNum((Number(rot[0]) || 0) * (180 / Math.PI), 0, -360, 360);
    const degY = safeNum(-(Number(rot[2]) || 0) * (180 / Math.PI), 0, -360, 360);
    const degZ = safeNum((Number(rot[1]) || 0) * (180 / Math.PI), 0, -360, 360);
    if (Math.abs(degX) > 0.1 || Math.abs(degY) > 0.1 || Math.abs(degZ) > 0.1) {
      ops.push(`rot(${degX}, ${degY}, ${degZ})`);
    }
  }

  const pos = node.transform?.position;
  if (Array.isArray(pos) && pos.length >= 3) {
    const mx = safeNum(pos[0], 0);
    const my = safeNum(-Number(pos[2] || 0), 0);
    const mz = safeNum(pos[1], 0);
    if (Math.abs(mx) > 0.0005 || Math.abs(my) > 0.0005 || Math.abs(mz) > 0.0005) {
      ops.push(`move(${mx}, ${my}, ${mz})`);
    }
  }
  return ops;
}

function compileNodeExpression(node: SpecNodeLike, styleBevel: number, matIndex: number, warnings: string[]): string {
  if (node.csg && Array.isArray(node.csg.operands) && node.csg.operands.length > 0) {
    const opRaw = String(node.csg.op || 'union').toLowerCase();
    const formaOp = opRaw === 'subtract' ? 'cut' : opRaw === 'intersect' ? 'intersect' : 'add';
    const [first, ...rest] = node.csg.operands;
    let acc = compileNodeExpression(first, styleBevel, matIndex, warnings);
    for (let i = 0; i < rest.length; i += 1) {
      const sub = compileNodeExpression(rest[i], styleBevel, matIndex + i + 1, warnings);
      acc = `(${acc}) | ${formaOp}(${sub})`;
    }
    return acc;
  }
  const prim = compilePrimitiveExpr(node, styleBevel);
  if (prim.warning) warnings.push(prim.warning);
  const ops = compileTransformAndMaterial(node, matIndex);
  return ops.length > 0 ? `${prim.expr} | ${ops.join(' | ')}` : prim.expr;
}

export function compileSpecToFormaPipe(spec: SceneSpecLike | null | undefined): FormaCompileResult {
  if (!spec || typeof spec !== 'object') {
    throw new Error('Cannot compile empty scene spec to Forma-Pipe');
  }
  if (typeof spec.forma_pipe === 'string' && spec.forma_pipe.trim().length > 0) {
    return { script: spec.forma_pipe.trim(), partNames: ['forma_pipe_direct'], warnings: [] };
  }
  const nodes = Array.isArray(spec.nodes) ? spec.nodes.filter(Boolean) : [];
  if (nodes.length === 0) {
    throw new Error('Scene spec has no geometry nodes to compile to Forma-Pipe');
  }
  const styleBevel = safeNum(spec.style?.bevel, 0, 0, 0.25);
  const usedNames = new Set<string>();
  const lines: string[] = [];
  const partNames: string[] = [];
  const warnings: string[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const id = sanitizeIdentifier(nodes[i].name, i, usedNames);
    const expr = compileNodeExpression(nodes[i], styleBevel, i + 1, warnings);
    lines.push(`${id} = ${expr}`);
    partNames.push(id);
  }
  return { script: `${lines.join('\n')}\n`, partNames, warnings };
}
