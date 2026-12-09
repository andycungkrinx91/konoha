/**
 * Resolves a Node.js >= 24 runtime executable across nvm, fnm, volta, asdf, PATH, and standard locations.
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadBinLib } from './config_access.js';
import { swallow } from './swallowed_error.js';

export interface ParsedNodeVersion {
  major: number;
  minor: number;
  patch: number;
}

export interface NodeCandidateInfo {
  path: string;
  version: string;
}

export interface ResolveNodeOptions {
  minMajor?: number;
  minMinor?: number;
  preserveCallerPathOrder?: boolean;
}

const {
  HOME,
  FILE_TOOLS_NODE_PATH_FILE,
  FILE_TOOLS_PYTHON_CMD_FILE
} = loadBinLib<{
  HOME: string;
  FILE_TOOLS_NODE_PATH_FILE: string;
  FILE_TOOLS_PYTHON_CMD_FILE: string;
}>('paths');

function fileExists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

export function parseNodeVersion(verStr: unknown): ParsedNodeVersion | null {
  if (!verStr || typeof verStr !== 'string') return null;
  const m = verStr.trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return {
    major: parseInt(m[1], 10),
    minor: parseInt(m[2], 10),
    patch: m[3] ? parseInt(m[3], 10) : 0
  };
}

export function isNodeVersionCompatible(
  ver: ParsedNodeVersion | string | null | undefined,
  minMajor = 24,
  minMinor = 0
): boolean {
  const parsed = typeof ver === 'object' && ver !== null ? ver : parseNodeVersion(ver);
  if (!parsed) return false;
  if (parsed.major > minMajor) return true;
  return parsed.major === minMajor && parsed.minor >= minMinor;
}

function queryNodeVersion(normalized: string): string | null {
  try {
    const res = spawnSync(normalized, ['-v'], {
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return res.status === 0 && res.stdout ? res.stdout.trim() : null;
  } catch {
    return null;
  }
}

function isNodeExecutableName(p: string): boolean {
  const base = path.basename(p || '').toLowerCase();
  return base === 'node' || base === 'node.exe';
}

export function checkNodeCandidate(candidatePath: unknown, minMajor = 24, minMinor = 0): NodeCandidateInfo | null {
  if (!candidatePath || typeof candidatePath !== 'string') return null;
  const normalized = path.resolve(candidatePath.trim());
  if (!isNodeExecutableName(normalized) || !fileExists(normalized)) return null;

  const versions = process.versions as Record<string, string | undefined>;
  if (normalized === process.execPath && !versions.bun) {
    return isNodeVersionCompatible(process.versions.node, minMajor, minMinor)
      ? { path: normalized, version: `v${process.versions.node}` }
      : null;
  }

  const verStr = queryNodeVersion(normalized);
  if (verStr && isNodeVersionCompatible(verStr, minMajor, minMinor)) {
    return { path: normalized, version: verStr };
  }
  return null;
}

function scanVersionManagerNodes(
  nvmVersionsDir: string,
  nodeExeName: string,
  minMajor: number,
  minMinor: number
): string | null {
  if (!fileExists(nvmVersionsDir)) return null;
  try {
    const isWin = process.platform === 'win32';
    const entries = fs.readdirSync(nvmVersionsDir)
      .map((name) => ({ name, ver: parseNodeVersion(name) }))
      .filter((item): item is { name: string; ver: ParsedNodeVersion } => item.ver !== null && isNodeVersionCompatible(item.ver, minMajor, minMinor))
      .sort((a, b) => b.ver.major - a.ver.major || b.ver.minor - a.ver.minor || b.ver.patch - a.ver.patch);

    for (const entry of entries) {
      const binPath = path.join(nvmVersionsDir, entry.name, isWin ? '' : 'bin', nodeExeName);
      const checked = checkNodeCandidate(binPath, minMajor, minMinor);
      if (checked) return checked.path;
    }
  } catch { /* intentional fallback when version manager tree is unreadable */ }
  return null;
}

function scanStaticManagerPaths(nodeExeName: string, minMajor: number, minMinor: number): string | null {
  const managerDirs = [
    path.join(HOME, '.local', 'share', 'fnm', 'current', 'bin', nodeExeName),
    path.join(HOME, '.fnm', 'current', 'bin', nodeExeName),
    path.join(HOME, '.volta', 'bin', nodeExeName)
  ];
  for (const mPath of managerDirs) {
    const checked = checkNodeCandidate(mPath, minMajor, minMinor);
    if (checked) return checked.path;
  }
  return null;
}

function scanPathDirectories(nodeExeName: string, minMajor: number, minMinor: number): string | null {
  const currentPath = process.env.PATH || process.env.Path || '';
  if (!currentPath) return null;
  for (const d of currentPath.split(path.delimiter)) {
    if (!d) continue;
    const checked = checkNodeCandidate(path.join(d, nodeExeName), minMajor, minMinor);
    if (checked) return checked.path;
  }
  return null;
}

function scanUnixStandardPaths(minMajor: number, minMinor: number): string | null {
  if (process.platform === 'win32') return null;
  for (const stdPath of ['/usr/local/bin/node', '/usr/bin/node']) {
    const checked = checkNodeCandidate(stdPath, minMajor, minMinor);
    if (checked) return checked.path;
  }
  return null;
}

function readRecordedNodePath(minMajor: number, minMinor: number): string | null {
  if (!fileExists(FILE_TOOLS_NODE_PATH_FILE)) return null;
  try {
    const recorded = fs.readFileSync(FILE_TOOLS_NODE_PATH_FILE, 'utf8').trim();
    const checked = recorded ? checkNodeCandidate(recorded, minMajor, minMinor) : null;
    return checked ? checked.path : null;
  } catch {
    return null;
  }
}

export function resolveCompatibleNode(options: ResolveNodeOptions = {}): string {
  const minMajor = options.minMajor ?? 24;
  const minMinor = options.minMinor ?? 0;

  if (process.env.KONOHA_NODE) {
    const checked = checkNodeCandidate(process.env.KONOHA_NODE, minMajor, minMinor);
    if (checked) return checked.path;
  }

  const versions = process.versions as Record<string, string | undefined>;
  if (
    process.execPath &&
    isNodeExecutableName(process.execPath) &&
    !versions.bun &&
    isNodeVersionCompatible(process.versions.node, minMajor, minMinor)
  ) {
    return process.execPath;
  }

  const recordedNode = readRecordedNodePath(minMajor, minMinor);
  if (recordedNode) return recordedNode;

  const isWin = process.platform === 'win32';
  const nodeExeName = isWin ? 'node.exe' : 'node';
  const nvmDir = process.env.NVM_DIR || path.join(HOME, '.nvm');

  return (
    scanVersionManagerNodes(path.join(nvmDir, 'versions', 'node'), nodeExeName, minMajor, minMinor) ||
    scanStaticManagerPaths(nodeExeName, minMajor, minMinor) ||
    scanVersionManagerNodes(path.join(HOME, '.asdf', 'installs', 'nodejs'), nodeExeName, minMajor, minMinor) ||
    scanPathDirectories(nodeExeName, minMajor, minMinor) ||
    scanUnixStandardPaths(minMajor, minMinor) ||
    process.execPath ||
    'node'
  );
}

function isRegularFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    swallow(err, 'runtime_resolver.isRegularFile');
    return false;
  }
}

function isSamePathEntry(a: string, b: string): boolean {
  if (process.platform === 'win32') {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  }
  return a === b;
}

function preservePathWithNodeBin(
  nodeBinDir: string,
  existingPath: string | undefined,
  options: ResolveNodeOptions = {}
): string {
  const parts = (existingPath || '').split(path.delimiter).filter(Boolean);
  const minMajor = options.minMajor ?? 24;
  const minMinor = options.minMinor ?? 0;
  const nodeExeName = process.platform === 'win32' ? 'node.exe' : 'node';

  for (let i = 0; i < parts.length; i += 1) {
    const candidate = path.join(parts[i], nodeExeName);
    if (!isRegularFile(candidate)) continue;
    if (checkNodeCandidate(candidate, minMajor, minMinor)) {
      return parts.join(path.delimiter);
    }
    const before = parts.slice(0, i).filter((p) => !isSamePathEntry(p, nodeBinDir));
    const after = parts.slice(i).filter((p) => !isSamePathEntry(p, nodeBinDir));
    return [...before, nodeBinDir, ...after].join(path.delimiter);
  }

  return parts.some((p) => isSamePathEntry(p, nodeBinDir))
    ? parts.join(path.delimiter)
    : [...parts, nodeBinDir].join(path.delimiter);
}

function prependPath(nodeBinDir: string, existingPath: string | undefined): string {
  const parts = (existingPath || '').split(path.delimiter).filter((p) => Boolean(p && p !== nodeBinDir));
  return [nodeBinDir, ...parts].join(path.delimiter);
}

function applyNodeBinToEnv(
  childEnv: NodeJS.ProcessEnv,
  nodeBinDir: string,
  options: ResolveNodeOptions = {}
): void {
  if (!nodeBinDir) return;
  const existing = childEnv.PATH || childEnv.Path;
  childEnv.PATH = options.preserveCallerPathOrder
    ? preservePathWithNodeBin(nodeBinDir, existing, options)
    : prependPath(nodeBinDir, existing);
  if (process.platform === 'win32') childEnv.Path = childEnv.PATH;
}

export function resolveCompatibleNodeEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: ResolveNodeOptions = {}
): { env: NodeJS.ProcessEnv; nodePath: string; nodeBinDir: string } {
  const childEnv: NodeJS.ProcessEnv = { ...baseEnv };
  const nodePath = resolveCompatibleNode(options);
  const nodeBinDir = path.dirname(nodePath);
  applyNodeBinToEnv(childEnv, nodeBinDir, options);
  childEnv.KONOHA_NODE = nodePath;
  return { env: childEnv, nodePath, nodeBinDir };
}

export function writeNodeExecPathRecord(): void {
  try {
    fs.writeFileSync(FILE_TOOLS_NODE_PATH_FILE, `${resolveCompatibleNode()}\n`);
  } catch (err) { swallow(err, 'runtime_resolver.write_node_exec_path'); }
}

export function writePythonCmdRecord(pythonCmd?: string | string[] | null): void {
  const cmd = pythonCmd || 'python3';
  try {
    fs.writeFileSync(
      FILE_TOOLS_PYTHON_CMD_FILE,
      `${Array.isArray(cmd) ? JSON.stringify(cmd) : cmd}\n`
    );
  } catch (err) { swallow(err, 'runtime_resolver.write_python_cmd'); }
}
