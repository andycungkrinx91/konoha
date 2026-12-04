'use strict';

/**
 * Stage-1 3D geometry and zero-GPU studio preview engine backed by wrong-nebula/forma
 * (`forma-3d` CLI / `forma-mcp` stdio server). Invoked as an external process so Konoha
 * stays Apache-2.0 clean while producing strict watertight GLB + studio PNG outputs that
 * feed directly into the Stage-2 Blender (`dcc-mcp-blender`) finisher.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { validateGlbHeader } from './exporter';
import { findManagedFormaBinary } from '../../forma_installer';

const execFileAsync = promisify(execFile);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const DEFAULT_TIMEOUT_MS = 60000;
const RESERVED_FORMA_IDS = new Set([
  'box', 'cyl', 'cone', 'sphere', 'torus', 'pipe', 'revolve', 'extrude2d', 'loft',
  'sheet', 'gear', 'arc_tube', 'tube', 'thread', 'text3d', 'add', 'cut', 'intersect',
  'mirror', 'array', 'radial', 'shell', 'subsurf', 'bevel', 'extrude', 'inset',
  'move', 'rot', 'scale', 'align', 'on', 'align_z0', 'mat', 'color', 'smooth',
  'flat', 'group', 'inst', 'units', 'clearance', 'section', 'def', 'for', 'in',
  'range', 'del', 'true', 'false', 'load'
]);

export type FormaInvocationMode = 'native_bin' | 'npx' | 'disabled' | 'unavailable';

export interface FormaToolchainStatus {
  available: boolean;
  installed: boolean;
  mode: FormaInvocationMode;
  command: string | null;
  argsPrefix: string[];
  mcpCommand: string | null;
  mcpArgs: string[];
  ready_state: string;
}

export interface FormaMcpServerConfig {
  name: string;
  command: string;
  args: string[];
  transport: 'stdio';
  tools: readonly string[];
}

export interface FormaCompileResult {
  script: string;
  partNames: string[];
  warnings: string[];
}

export interface FormaPartStats {
  verts?: number;
  tris?: number;
  watertight?: boolean;
  non_manifold_edges?: number;
}

export interface FormaEvalObservation {
  ok?: boolean;
  elapsed_ms?: number;
  parts?: Record<string, FormaPartStats>;
  warnings?: string[];
  text?: string;
}

export interface FormaBuildOptions {
  stagingDir: string;
  baseGlbPath?: string;
  previewPngPath?: string;
  previewSize?: number;
  view?: 'quad' | 'front' | 'back' | 'right' | 'left' | 'top' | 'iso';
  timeoutMs?: number;
  strict?: boolean;
  commandOverride?: { command: string; argsPrefix?: string[] };
}

export interface FormaBuildResult {
  ok: boolean;
  engine: 'forma_3d';
  mode: FormaInvocationMode;
  scriptPath: string | null;
  glbPath: string | null;
  previewPngPath: string | null;
  vertexCount: number;
  triangleCount: number;
  meshCount: number;
  watertight: boolean;
  nonManifoldEdges: number;
  elapsedMs: number;
  warnings: string[];
  error?: string;
}

interface SpecNodeLike {
  name?: string;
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

interface SceneSpecLike {
  name?: string;
  forma_pipe?: string;
  style?: { bevel?: number };
  nodes?: SpecNodeLike[];
  [key: string]: unknown;
}

function resolveInDir(dir: string, name: string, exts: readonly string[]): string | null {
  for (const ext of exts) {
    const fileName = ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? `${name}${ext}` : name;
    const full = path.join(dir, fileName);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    } catch {
      // Ignore unreadable PATH entries
    }
  }
  return null;
}

function findExecutableOnPath(candidates: readonly string[]): string | null {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];

  for (const name of candidates) {
    for (const dir of dirs) {
      const hit = resolveInDir(dir, name, exts);
      if (hit) return hit;
    }
  }
  return null;
}

function buildNativeStatus(binPath: string, label: string): FormaToolchainStatus {
  const mcpBin = findExecutableOnPath(['forma-mcp', 'forma-3d-mcp']);
  return {
    available: true,
    installed: true,
    mode: 'native_bin',
    command: binPath,
    argsPrefix: [],
    mcpCommand: mcpBin || binPath,
    mcpArgs: mcpBin ? [] : ['mcp'],
    ready_state: `Ready (${label}: ${path.basename(binPath)})`
  };
}

function buildInactiveStatus(mode: 'disabled' | 'unavailable', readyState: string): FormaToolchainStatus {
  return {
    available: false,
    installed: false,
    mode,
    command: null,
    argsPrefix: [],
    mcpCommand: null,
    mcpArgs: [],
    ready_state: readyState
  };
}

export function getFormaStatus(): FormaToolchainStatus {
  if (process.env.KONOHA_FORMA_DISABLE === '1' || process.env.KONOHA_FORMA_DISABLE === 'true') {
    return buildInactiveStatus('disabled', 'Disabled via KONOHA_FORMA_DISABLE');
  }

  const envBin = (process.env.KONOHA_FORMA_BIN || '').trim();
  if (envBin && fs.existsSync(envBin)) {
    return buildNativeStatus(envBin, 'configured binary');
  }

  const managedBin = findManagedFormaBinary();
  if (managedBin) {
    return buildNativeStatus(managedBin, 'managed CLI');
  }

  const nativeBin = findExecutableOnPath(['forma', 'forma-3d']);
  if (nativeBin) {
    return buildNativeStatus(nativeBin, 'native CLI');
  }

  const npxBin = findExecutableOnPath(['npx']);
  if (npxBin) {
    return {
      available: true,
      installed: false,
      mode: 'npx',
      command: npxBin,
      argsPrefix: ['-y', 'forma-3d'],
      mcpCommand: npxBin,
      mcpArgs: ['-y', '-p', 'forma-3d', 'forma-3d-mcp'],
      ready_state: 'Ready (npx forma-3d WASM)'
    };
  }

  return buildInactiveStatus('unavailable', 'Missing (install forma-3d or ensure npx is on PATH)');
}

export function getFormaMcpServerConfig(): FormaMcpServerConfig {
  const status = getFormaStatus();
  if (status.mcpCommand) {
    return {
      name: 'forma',
      command: status.mcpCommand,
      args: status.mcpArgs,
      transport: 'stdio',
      tools: ['eval', 'inspect', 'tx', 'export']
    };
  }
  return {
    name: 'forma',
    command: 'npx',
    args: ['-y', '-p', 'forma-3d', 'forma-3d-mcp'],
    transport: 'stdio',
    tools: ['eval', 'inspect', 'tx', 'export']
  };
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

function compilePrimitiveExpr(
  node: SpecNodeLike,
  styleBevel: number
): { expr: string; warning?: string } {
  const geoType = String(node.geometry?.type || 'box').toLowerCase();
  const p = node.geometry?.params || {};

  if (geoType === 'sphere' || geoType === 'dodecahedron' || geoType === 'icosahedron' || geoType === 'metaball') {
    const r = posNum(p.radius, 0.5);
    return { expr: `sphere(${r})` };
  }
  if (geoType === 'cylinder' || geoType === 'capsule') {
    const rTop = posNum(p.radiusTop ?? p.radius, 0.35);
    const rBot = posNum(p.radiusBottom ?? p.radius, rTop);
    const h = posNum(p.height ?? p.length, 1.0);
    if (Math.abs(rTop - rBot) > 0.005) {
      return { expr: `cone(${rBot}, ${rTop}, ${h})` };
    }
    return { expr: `cyl(${rTop}, ${h}, segs=32)` };
  }
  if (geoType === 'cone') {
    const r = posNum(p.radius ?? p.radiusBottom, 0.4);
    const h = posNum(p.height, 1.0);
    return { expr: `cone(${r}, 0.005, ${h})` };
  }
  if (geoType === 'torus' || geoType === 'torusknot') {
    const major = posNum(p.radius, 0.5, 0.05);
    const minor = posNum(p.tube, Math.min(0.15, major * 0.35), 0.01, major * 0.85);
    return { expr: `torus(${major}, ${minor})` };
  }
  if (geoType === 'plane') {
    const w = posNum(p.width, 1.0);
    const h = posNum(p.height ?? p.depth, 1.0);
    return { expr: `box(${w}, ${h}, 0.04)` };
  }

  // Box / roundedBox / fallback solid: map Y-up (width, height, depth) -> Z-up (width, depth, height)
  const sx = posNum(p.width ?? p.sx, 1.0);
  const sz = posNum(p.height ?? p.sy, 1.0);
  const sy = posNum(p.depth ?? p.sz, 1.0);
  const minDim = Math.min(sx, sy, sz);
  const rawBevel = geoType === 'roundedbox'
    ? posNum(p.radius, Math.max(styleBevel, minDim * 0.06), 0.005)
    : styleBevel > 0
      ? styleBevel
      : 0;
  const bevelWidth = rawBevel > 0 ? Number(Math.min(rawBevel, minDim * 0.12).toFixed(4)) : 0;
  const base = `box(${sx}, ${sy}, ${sz})`;
  return {
    expr: bevelWidth >= 0.005 ? `${base} | bevel(vertical, ${bevelWidth})` : base
  };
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

  return {
    script: `${lines.join('\n')}\n`,
    partNames,
    warnings
  };
}

function isValidPngFile(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, head, 0, 4, 0);
    fs.closeSync(fd);
    return bytesRead === 4 && head.equals(PNG_MAGIC);
  } catch {
    return false;
  }
}

function summarizeObservation(obs: FormaEvalObservation | null): {
  vertexCount: number;
  triangleCount: number;
  meshCount: number;
  watertight: boolean;
  nonManifoldEdges: number;
  elapsedMs: number;
  warnings: string[];
} {
  const parts = obs?.parts && typeof obs.parts === 'object' ? Object.values(obs.parts) : [];
  let vertexCount = 0;
  let triangleCount = 0;
  let watertight = parts.length > 0;
  let nonManifoldEdges = 0;
  for (const part of parts) {
    vertexCount += Number(part.verts) || 0;
    triangleCount += Number(part.tris) || 0;
    if (part.watertight === false) watertight = false;
    nonManifoldEdges += Number(part.non_manifold_edges) || 0;
  }
  return {
    vertexCount,
    triangleCount,
    meshCount: parts.length,
    watertight,
    nonManifoldEdges,
    elapsedMs: Number(obs?.elapsed_ms) || 0,
    warnings: Array.isArray(obs?.warnings) ? obs.warnings.map(String) : []
  };
}

function failedFormaBuild(
  mode: FormaInvocationMode,
  scriptPath: string | null,
  error: string,
  warnings: string[] = []
): FormaBuildResult {
  return {
    ok: false,
    engine: 'forma_3d',
    mode,
    scriptPath,
    glbPath: null,
    previewPngPath: null,
    vertexCount: 0,
    triangleCount: 0,
    meshCount: 0,
    watertight: false,
    nonManifoldEdges: 0,
    elapsedMs: 0,
    warnings,
    error
  };
}

export async function buildBaseMeshWithForma(
  spec: SceneSpecLike,
  options: FormaBuildOptions
): Promise<FormaBuildResult> {
  const status = getFormaStatus();
  const cmd = options.commandOverride?.command || status.command;
  const prefix = options.commandOverride?.argsPrefix ?? status.argsPrefix;
  const mode: FormaInvocationMode = options.commandOverride ? 'native_bin' : status.mode;

  if (!cmd) {
    return failedFormaBuild(mode, null, `forma-3d unavailable (${status.ready_state})`);
  }

  let compiled: FormaCompileResult;
  try {
    compiled = compileSpecToFormaPipe(spec);
  } catch (err) {
    return failedFormaBuild(mode, null, (err as Error).message);
  }

  fs.mkdirSync(options.stagingDir, { recursive: true });
  const scriptPath = path.join(options.stagingDir, 'scene.forma');
  const glbPath = options.baseGlbPath || path.join(options.stagingDir, 'base.glb');
  const previewPngPath = options.previewPngPath || path.join(options.stagingDir, 'forma_preview.png');
  const previewSize = Math.max(128, Math.min(2048, Math.round(options.previewSize || 512)));
  fs.writeFileSync(scriptPath, compiled.script, 'utf8');

  const cliArgs = [
    ...prefix,
    'eval',
    '--scene',
    options.strict === false ? '--no-strict' : '--strict',
    '--out',
    glbPath,
    '--render',
    previewPngPath,
    '--view',
    options.view || 'quad',
    '--size',
    String(previewSize),
    '--json',
    scriptPath
  ];

  try {
    const { stdout } = await execFileAsync(cmd, cliArgs, {
      timeout: options.timeoutMs || DEFAULT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });

    if (!fs.existsSync(glbPath)) {
      throw new Error(`forma-3d completed without writing ${glbPath}`);
    }
    const glbBuf = fs.readFileSync(glbPath);
    validateGlbHeader(glbBuf);

    let parsed: FormaEvalObservation | null = null;
    try {
      const trimmed = String(stdout || '').trim();
      if (trimmed) parsed = JSON.parse(trimmed) as FormaEvalObservation;
    } catch {
      parsed = null;
    }

    const stats = summarizeObservation(parsed);
    const validPreview = isValidPngFile(previewPngPath) ? previewPngPath : null;

    return {
      ok: true,
      engine: 'forma_3d',
      mode,
      scriptPath,
      glbPath,
      previewPngPath: validPreview,
      vertexCount: stats.vertexCount,
      triangleCount: stats.triangleCount,
      meshCount: stats.meshCount || compiled.partNames.length,
      watertight: stats.watertight,
      nonManifoldEdges: stats.nonManifoldEdges,
      elapsedMs: stats.elapsedMs,
      warnings: [...compiled.warnings, ...stats.warnings]
    };
  } catch (err) {
    const execErr = err as Error & { stderr?: string; stdout?: string };
    const detail = [execErr.message, execErr.stderr].filter(Boolean).join(' | ').slice(0, 500);
    return failedFormaBuild(mode, scriptPath, detail || 'forma-3d eval failed', compiled.warnings);
  }
}

export async function renderPreviewWithForma(
  scriptPath: string,
  targetPngPath: string,
  options: {
    size?: number;
    view?: 'quad' | 'front' | 'back' | 'right' | 'left' | 'top' | 'iso';
    timeoutMs?: number;
    commandOverride?: { command: string; argsPrefix?: string[] };
  } = {}
): Promise<string | null> {
  if (!scriptPath || !fs.existsSync(scriptPath)) return null;
  const status = getFormaStatus();
  const cmd = options.commandOverride?.command || status.command;
  const prefix = options.commandOverride?.argsPrefix ?? status.argsPrefix;
  if (!cmd) return null;

  const size = Math.max(128, Math.min(2048, Math.round(options.size || 512)));
  const cliArgs = [
    ...prefix,
    'render',
    '--scene',
    '--view',
    options.view || 'quad',
    '--size',
    String(size),
    '--out',
    targetPngPath,
    scriptPath
  ];

  try {
    await execFileAsync(cmd, cliArgs, {
      timeout: options.timeoutMs || DEFAULT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024
    });
    return isValidPngFile(targetPngPath) ? targetPngPath : null;
  } catch {
    return null;
  }
}
