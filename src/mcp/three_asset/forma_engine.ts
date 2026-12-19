'use strict';

/**
 * Stage-1 3D geometry and zero-GPU studio preview engine backed by wrong-nebula/forma
 * (`forma-3d` CLI / `forma-mcp` stdio server). Invoked as an external process so Konoha
 * stays MIT-clean while producing strict watertight GLB + studio PNG outputs for
 * Stage-2 headless Forma 3D PBR finishing (with Three.js/Manifold fallback).
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { validateGlbHeader } from './exporter';
import { findManagedFormaBinary } from '../../forma_installer';
import {
  compileSpecToFormaPipe,
  type FormaCompileResult,
  type SceneSpecLike
} from './forma_pipe_compiler';

export { compileSpecToFormaPipe, type FormaCompileResult, type SceneSpecLike };

const execFileAsync = promisify(execFile);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const DEFAULT_TIMEOUT_MS = 60000;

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

function isWindowsBatchShim(cmd: string): boolean {
  if (process.platform !== 'win32') return false;
  const lower = cmd.toLowerCase();
  return lower.endsWith('.cmd') || lower.endsWith('.bat') || !lower.endsWith('.exe');
}

function assertSafeWinCmdToken(value: string, label: string): void {
  if (/[\r\n%!]/.test(value)) {
    throw new Error(`Unsafe Windows cmd.exe character rejected in ${label}`);
  }
}

function quoteWinCmdArg(arg: string): string {
  assertSafeWinCmdToken(arg, 'forma-3d argument');
  if (!/[\s"&|<>^()]/.test(arg)) return arg;
  const escaped = arg.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, '$1$1');
  return `"${escaped}"`;
}

function execFormaCommand(
  cmd: string,
  cliArgs: string[],
  opts: { timeout: number; maxBuffer: number }
): Promise<{ stdout: string; stderr: string }> {
  if (isWindowsBatchShim(cmd)) {
    assertSafeWinCmdToken(cmd, 'forma-3d command');
    const comspec = process.env.ComSpec || 'cmd.exe';
    const quotedCmd = quoteWinCmdArg(cmd);
    const inner = [quotedCmd, ...cliArgs.map(quoteWinCmdArg)].join(' ');
    return execFileAsync(comspec, ['/d', '/v:off', '/s', '/c', `"${inner}"`], {
      timeout: opts.timeout,
      windowsHide: true,
      windowsVerbatimArguments: true,
      maxBuffer: opts.maxBuffer
    });
  }
  return execFileAsync(cmd, cliArgs, {
    timeout: opts.timeout,
    windowsHide: true,
    maxBuffer: opts.maxBuffer
  });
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
    const { stdout } = await execFormaCommand(cmd, cliArgs, {
      timeout: options.timeoutMs || DEFAULT_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024
    });

    if (!fs.existsSync(glbPath)) {
      throw new Error(`forma-3d completed without writing ${glbPath}`);
    }
    const glbBuf = fs.readFileSync(glbPath);
    validateGlbHeader(glbBuf);

    let parsed: FormaEvalObservation | null = null;
    const parseWarnings: string[] = [];
    try {
      const trimmed = String(stdout || '').trim();
      if (trimmed) parsed = JSON.parse(trimmed) as FormaEvalObservation;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      parseWarnings.push(`forma-3d --json stdout parse failed: ${msg}`);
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
      warnings: [...compiled.warnings, ...parseWarnings, ...stats.warnings]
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
    await execFormaCommand(cmd, cliArgs, {
      timeout: options.timeoutMs || DEFAULT_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024
    });
    return isValidPngFile(targetPngPath) ? targetPngPath : null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[forma_engine] preview render failed for ${scriptPath}: ${msg}\n`);
    return null;
  }
}
