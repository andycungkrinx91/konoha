/**
 * Shared role classification, canonical descriptions, and conflict-preserving
 * subagent/rule file deployment across all client harnesses.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadKernel } from './workspace_bridge.js';

const { normalizeAgentName, ensureDir, fileExists, swallow } = loadKernel();

export const AGENT_OWNERSHIP_MARKER = 'generated_by: konoha';
export const TOML_OWNERSHIP_MARKER = '# generated_by: konoha';

export interface AgentDescriptor {
  name?: string;
  constraints?: unknown;
  description?: string;
  purpose?: string;
  role?: string;
}

export interface ConflictRecord {
  path: string;
  proposed: string;
  backup: string | null;
  kind: 'foreign' | 'stale' | 'identical';
}

export interface SafeWriteOptions {
  silent?: boolean;
  onBeforeOverwrite?: (targetPath: string) => void;
  meta?: Record<string, unknown>;
}

export interface SafeWriteResult {
  status: 'unchanged' | 'conflict' | 'written';
  path: string;
  backup?: string;
  proposed?: string;
  [key: string]: unknown;
}

export interface RuleSnapshot {
  path: string;
  content: string;
}

export const DEFAULT_ROLE_DESCRIPTIONS: Readonly<Record<string, string>> = Object.freeze({
  'sannin': 'Sannin router agent for task triage, subagent selection, and orchestration',
  'genin': 'Scout for read-only codebase exploration, symbol search, and dependency mapping',
  'kage': 'Village Leader for architecture decisions, deep code analysis, and security audits',
  'chunin': 'Intel Ninja for web research, documentation lookup, and evidence synthesis',
  'jonin': 'Elite builder for premium UI/frontend across modern frameworks with Tailwind v4',
  'anbu': 'Backend, DevOps, and bug-fixing specialist for APIs, databases, CI/CD, infrastructure deployment, and QA automation',
  'tokubetsu-jonin': 'Scribe for technical documentation, API specs, runbooks, and reports',
  'akatsuki': 'Red-team and blue-team security specialist; authorized security execution only',
  'yamanaka': '2D and 3D generative art specialist for headless Forma 3D watertight synthesis, pure-script 2D/3D cinematic image & video generation, and PBR asset delivery',
  'advisor': 'Always-on idle foreman started from turn 0 to review all agent outputs against plan, TODOs, and goals and directly steer drifting agents'
});

/** True when agent must execute strictly read-only without file/command mutations. */
export function isReadOnlyAgent(agent: string | AgentDescriptor | null | undefined): boolean {
  if (!agent) return false;
  const name = typeof agent === 'string' ? normalizeAgentName(agent) : normalizeAgentName(agent.name);
  if (name === 'genin' || name === 'chunin' || name === 'advisor') return true;
  if (typeof agent === 'object' && typeof agent.constraints === 'string') {
    return /\bread-only\b/i.test(agent.constraints);
  }
  return false;
}

/** True when agent is the router orchestrator allowed to delegate to workers. */
export function isRouterAgent(agent: string | AgentDescriptor | null | undefined): boolean {
  const name = typeof agent === 'string'
    ? normalizeAgentName(agent)
    : normalizeAgentName(agent && agent.name);
  return name === 'sannin';
}

export function getRoleDescription(agent: AgentDescriptor = {}): string {
  const name = normalizeAgentName(agent.name || '');
  return DEFAULT_ROLE_DESCRIPTIONS[name]
    || agent.description
    || agent.purpose
    || agent.role
    || `${name || 'konoha'} ninja agent`;
}

/** True when a generated agent file carries Konoha's YAML, TOML, or contract ownership markers. */
export function isKonohaOwnedAgentFile(filePath: string): boolean {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    // Pre-marker 2.2.x installs identified managed agent files via the contract block.
    if (content.includes('<!-- KONOHA-CONTRACT-START -->')) return true;
    if (content.startsWith('---')) {
      const end = content.indexOf('\n---', 3);
      const frontmatter = end === -1 ? content : content.slice(0, end);
      return frontmatter.split(/\r?\n/).some((line) => line.trim() === AGENT_OWNERSHIP_MARKER);
    }
    return content.split(/\r?\n/).slice(0, 8).some((line) => {
      const trimmed = line.trim();
      return trimmed === TOML_OWNERSHIP_MARKER || trimmed === '<!-- generated_by: konoha -->';
    });
  } catch {
    return false;
  }
}

/** Distinguishes Konoha-managed rule files from user-authored files. */
export function isKonohaManagedRuleFile(filePath: string): boolean {
  if (isKonohaOwnedAgentFile(filePath)) return true;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    if (
      content.includes('<!-- KONOHA-CONTRACT-START -->') ||
      content.includes('<!-- KONOHA-START -->') ||
      content.includes('<!-- generated_by: konoha -->')
    ) {
      return true;
    }
    if (
      /^# RTK - Rust Token Killer\b/m.test(content) &&
      /\*\*Usage\*\*:\s*Token-optimized CLI proxy for shell commands\./m.test(content)
    ) {
      return true;
    }
    return /^# RTK Mandatory Rule\b/m.test(content);
  } catch {
    return false;
  }
}

function _writeProtectedFileSafe(
  targetPath: string,
  content: string,
  isOwnedFn: (p: string) => boolean,
  conflictMeta: Record<string, unknown> = {},
  options: SafeWriteOptions = {}
): SafeWriteResult {
  ensureDir(path.dirname(targetPath));
  if (fileExists(targetPath) && !isOwnedFn(targetPath)) {
    if (fs.readFileSync(targetPath, 'utf8') === content) return { status: 'unchanged', path: targetPath };
    const backupPath = `${targetPath}.konoha-backup`;
    if (!fileExists(backupPath)) fs.copyFileSync(targetPath, backupPath);
    const proposedPath = `${targetPath}.konoha-proposed`;
    fs.writeFileSync(proposedPath, content, 'utf8');
    if (options.silent !== true) {
      process.stderr.write(`! Kept existing ${targetPath}; Konoha's version written to ${proposedPath}\n`);
    }
    return { status: 'conflict', ...conflictMeta, path: targetPath, backup: backupPath, proposed: proposedPath };
  }

  if (fileExists(targetPath) && fs.readFileSync(targetPath, 'utf8') === content) {
    return { status: 'unchanged', path: targetPath };
  }
  if (fileExists(targetPath) && typeof options.onBeforeOverwrite === 'function') {
    options.onBeforeOverwrite(targetPath);
  }
  fs.writeFileSync(targetPath, content, 'utf8');
  const staleProposed = `${targetPath}.konoha-proposed`;
  if (fileExists(staleProposed)) {
    try { fs.unlinkSync(staleProposed); } catch { /* best effort */ }
  }
  return { status: 'written', path: targetPath };
}

const AGENT_PROFILE_DIRS: ReadonlyArray<readonly string[]> = Object.freeze([
  ['.claude', 'agents'],
  ['.cursor', 'agents'],
  ['.codex', 'agents'],
  ['.config', 'opencode', 'agents'],
  ['.commandcode', 'agents'],
  ['.omp', 'agent', 'agents']
]);

function _classifyAgentConflict(dir: string, entry: string): ConflictRecord {
  const proposed = path.join(dir, entry);
  const target = path.join(dir, entry.slice(0, -'.konoha-proposed'.length));
  const backup = `${target}.konoha-backup`;
  const record = (kind: ConflictRecord['kind']): ConflictRecord => ({
    path: target,
    proposed,
    backup: fileExists(backup) ? backup : null,
    kind
  });
  if (!fileExists(target)) return record('foreign');
  try {
    if (fs.readFileSync(target, 'utf8') === fs.readFileSync(proposed, 'utf8')) return record('identical');
  } catch {
    return record('foreign');
  }
  return record(isKonohaOwnedAgentFile(target) ? 'stale' : 'foreign');
}

export function listAgentConflicts(home?: string): ConflictRecord[] {
  const root = home || os.homedir();
  const conflicts: ConflictRecord[] = [];
  for (const segments of AGENT_PROFILE_DIRS) {
    const dir = path.join(root, ...segments);
    let entries: string[] = [];
    try { entries = fs.readdirSync(dir); } catch { continue; }
    for (const entry of entries) {
      if (entry.endsWith('.konoha-proposed')) conflicts.push(_classifyAgentConflict(dir, entry));
    }
  }
  return conflicts;
}

export function writeAgentFileSafe(
  targetPath: string,
  content: string,
  agentName: string,
  options: SafeWriteOptions = {}
): SafeWriteResult {
  return _writeProtectedFileSafe(targetPath, content, isKonohaOwnedAgentFile, { agent: agentName }, options);
}

export function writeManagedFileSafe(
  targetPath: string,
  content: string,
  options: SafeWriteOptions = {}
): SafeWriteResult {
  return _writeProtectedFileSafe(targetPath, content, isKonohaManagedRuleFile, options.meta || {}, options);
}

export function snapshotNonKonohaRuleFiles(filePaths: string[] | null | undefined): RuleSnapshot[] {
  const snapshots: RuleSnapshot[] = [];
  for (const p of filePaths || []) {
    if (!fileExists(p) || isKonohaManagedRuleFile(p)) continue;
    try {
      snapshots.push({ path: p, content: fs.readFileSync(p, 'utf8') });
    } catch { /* best effort */ }
  }
  return snapshots;
}

export function restoreNonKonohaRuleFiles(snapshots: RuleSnapshot[] | null | undefined): void {
  for (const snap of snapshots || []) {
    try {
      const current = fileExists(snap.path) ? fs.readFileSync(snap.path, 'utf8') : null;
      if (current !== snap.content) fs.writeFileSync(snap.path, snap.content, 'utf8');
    } catch (err) { swallow(err, 'agent_file_safety.restore_snapshot'); }
  }
}
