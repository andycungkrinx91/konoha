/**
 * src/mcp/worktree_cleanup.ts — completion, failure-guard, and orphan cleanup
 * for per-subagent git worktrees and orchestrated konoha/agent/* branches.
 *
 * Split from worktree_isolation.ts to keep every source module <= 700 lines.
 * Safety invariants: merged or clean zero-commit workflow worktrees are removed;
 * failed/aborted worktrees with dirty edits or unmerged commits are preserved
 * unless `force: true`; orphan sweeps skip active tasks and `minAgeMs` recent dirs.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getConfigValue, normCase, swallow } from '@konoha/kernel';
import * as worktree from './worktree_isolation';

const DEFAULT_ORPHAN_GRACE_MS = 30 * 60 * 1000;
const GIT_TIMEOUT_MS = Number(getConfigValue('git_timeout_ms')) || 30000;
const TERMINAL_PHASES = new Set(['done', 'failed', 'aborted', 'cancelled']);
const TERMINAL_STATUSES = new Set(['completed', 'done', 'failed', 'aborted', 'cancelled']);

type AnyRec = Record<string, any>;

export interface WorkflowCleanupOptions {
  status?: AnyRec | null;
  taskDir?: string | null;
  force?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface OrphanPruneOptions {
  repoRoot: string;
  status?: AnyRec | null;
  activePaths?: readonly string[];
  activeBranches?: readonly string[];
  activeTaskRoots?: readonly string[];
  minAgeMs?: number;
  force?: boolean;
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
}

function _git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' } });
  return { ok: res.status === 0 && !res.error, stdout: (res.stdout || '').trim() };
}

function _canonicalPath(target: string): string {
  const resolved = path.resolve(target);
  try { return normCase(fs.realpathSync.native(resolved)); } catch { return normCase(resolved); }
}

function _resolveWorktreeBase(repoRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.KONOHA_WORKTREE_DIR;
  if (configured && String(configured).trim()) return path.resolve(String(configured).trim());
  const gitignorePath = path.join(repoRoot, '.gitignore');
  try {
    if (fs.existsSync(gitignorePath) && /^\/?\.konoha\/?\s*$/m.test(fs.readFileSync(gitignorePath, 'utf8'))) return path.join(repoRoot, '.konoha', 'worktrees');
  } catch (err) { swallow(err, 'worktree_cleanup.resolveWorktreeBase'); }
  const id = crypto.createHash('sha256').update(normCase(repoRoot)).digest('hex').slice(0, 8);
  return path.join(os.tmpdir(), 'konoha-worktrees', `${path.basename(repoRoot).replace(/[^A-Za-z0-9._-]/g, '_')}-${id}`);
}

function _isWorktreeDirty(worktreePath: string, env: NodeJS.ProcessEnv = process.env): boolean | null {
  const res = spawnSync('git', ['status', '--porcelain'], { cwd: worktreePath, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
  return res.status === 0 && !res.error ? Boolean((res.stdout || '').trim()) : null;
}

function _isBranchMergedIntoHead(repoRoot: string, branch: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return _git(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], env).ok
    && _git(repoRoot, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, 'HEAD'], env).ok;
}

function _hasUnmergedCommits(repoRoot: string, branch: string | null | undefined, baseSha?: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!branch) return false;
  if (!worktree.isOrchestratedBranch(branch)) return true;
  if (!_git(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], env).ok) return false;
  if (_isBranchMergedIntoHead(repoRoot, branch, env)) return false;
  if (baseSha) {
    const rev = _git(repoRoot, ['rev-list', '--count', `${baseSha}..${branch}`], env);
    if (rev.ok && parseInt(rev.stdout, 10) === 0) return false;
  }
  return true;
}

function _listRegisteredWorktrees(repoRoot: string, env: NodeJS.ProcessEnv = process.env): Array<{ path: string; branch: string | null }> {
  const res = _git(repoRoot, ['worktree', 'list', '--porcelain'], env);
  if (!res.ok || !res.stdout) return [];
  const rows: Array<{ path: string; branch: string | null }> = [];
  let current: { path: string; branch: string | null } | null = null;
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) { if (current) { rows.push(current); current = null; } continue; }
    if (line.startsWith('worktree ')) { if (current) rows.push(current); current = { path: line.slice(9).trim(), branch: null }; }
    else if (current && line.startsWith('branch refs/heads/')) current.branch = line.slice(18).trim();
  }
  if (current) rows.push(current);
  return rows;
}

function _collectProtectedFromStatus(status: AnyRec | null | undefined, paths: Set<string>, branches: Set<string>, activeOnly: boolean): void {
  if (!status || typeof status !== 'object' || !status.worktree_isolations || typeof status.worktree_isolations !== 'object') return;
  const terminal = TERMINAL_PHASES.has(String(status.phase || '')) || TERMINAL_STATUSES.has(String(status.status || ''));
  if (terminal && !activeOnly) return;
  for (const rec of Object.values(status.worktree_isolations as Record<string, AnyRec>)) {
    if (!rec || !rec.enabled || rec.fallback) continue;
    if (activeOnly ? rec.status !== 'active' : rec.status === 'merged') continue;
    if (typeof rec.worktree_path === 'string' && rec.worktree_path) paths.add(_canonicalPath(rec.worktree_path));
    if (typeof rec.branch === 'string' && rec.branch) branches.add(rec.branch);
  }
}

function _scanTaskRoot(root: string, paths: Set<string>, branches: Set<string>): void {
  if (!root || !fs.existsSync(root)) return;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const statusFile = path.join(root, entry.name, 'status.json');
    if (!fs.existsSync(statusFile)) continue;
    try { _collectProtectedFromStatus(JSON.parse(fs.readFileSync(statusFile, 'utf8')) as AnyRec, paths, branches, false); }
    catch (err) { swallow(err, 'worktree_cleanup.scanTaskRoot'); }
  }
}

function _removeUnregisteredOrphanDir(wtPath: string, force: boolean): void {
  if (!fs.existsSync(wtPath)) return;
  if (!force) {
    if (fs.existsSync(path.join(wtPath, '.git')) ? _isWorktreeDirty(wtPath) !== false : fs.readdirSync(wtPath).length > 0) return;
  }
  fs.rmSync(wtPath, { recursive: true, force: true, maxRetries: 3 });
}

/** Clean up completed/aborted workflow worktrees while guarding dirty/unmerged edits unless `force: true`. */
export function cleanupWorkflowWorktrees(options: WorkflowCleanupOptions = {}): { cleaned: AnyRec[]; preserved: AnyRec[]; skipped: AnyRec[] } {
  const { status, force = false, env = process.env } = options;
  const cleaned: AnyRec[] = [];
  const preserved: AnyRec[] = [];
  const skipped: AnyRec[] = [];
  const isolations = status && typeof status === 'object' ? (status.worktree_isolations as Record<string, AnyRec> | undefined) : undefined;
  if (!isolations || typeof isolations !== 'object') return { cleaned, preserved, skipped };

  const prunedRoots = new Set<string>();
  for (const [dispatchId, rec] of Object.entries(isolations)) {
    if (!rec || !rec.enabled || rec.fallback || !rec.repo_root) continue;
    const repoRoot = String(rec.repo_root);
    const wtPath = typeof rec.worktree_path === 'string' ? rec.worktree_path : '';
    const branch = typeof rec.branch === 'string' ? rec.branch : '';
    const wtExists = Boolean(wtPath && fs.existsSync(wtPath));
    const branchExists = Boolean(branch && _git(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], env).ok);
    if (rec.cleaned_at && !wtExists && !branchExists) { skipped.push({ dispatch_id: dispatchId, reason: 'already_cleaned' }); continue; }

    if (!force && rec.status !== 'merged') {
      const dirty = wtExists ? _isWorktreeDirty(wtPath, env) : false;
      const unmerged = _hasUnmergedCommits(repoRoot, branch, rec.base_sha as string | undefined, env);
      if (dirty !== false || unmerged) {
        rec.branch_preserved = Boolean(branchExists);
        rec.worktree_preserved = Boolean(wtExists);
        preserved.push({ dispatch_id: dispatchId, worktree_path: wtPath, branch, reason: dirty === true ? 'dirty_worktree' : (dirty === null ? 'git_status_unreadable' : 'unmerged_commits') });
        continue;
      }
    }
    const res = worktree.removeAgentWorktree({ repoRoot, worktreePath: wtPath || undefined, branch: branch || undefined });
    rec.cleaned_at = new Date().toISOString();
    rec.cleanup = res;
    prunedRoots.add(repoRoot);
    cleaned.push({ dispatch_id: dispatchId, worktree_path: wtPath, branch, ...res });
  }
  for (const repoRoot of prunedRoots) _git(repoRoot, ['worktree', 'prune'], env);
  return { cleaned, preserved, skipped };
}

function _collectOrphanCandidates(repoRoot: string, worktreeBase: string, env: NodeJS.ProcessEnv): Map<string, { path: string; branch: string | null }> {
  const mainCanon = _canonicalPath(repoRoot);
  const baseCanon = _canonicalPath(worktreeBase);
  const map = new Map<string, { path: string; branch: string | null }>();
  for (const row of _listRegisteredWorktrees(repoRoot, env)) {
    const canon = _canonicalPath(row.path);
    if (canon !== mainCanon && (canon.startsWith(baseCanon) || worktree.isOrchestratedBranch(row.branch))) map.set(canon, row);
  }
  if (fs.existsSync(worktreeBase)) {
    for (const entry of fs.readdirSync(worktreeBase, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(worktreeBase, entry.name);
      const canon = _canonicalPath(fullPath);
      if (!map.has(canon)) map.set(canon, { path: fullPath, branch: null });
    }
  }
  return map;
}

function _preservationReason(
  repoRoot: string,
  canon: string,
  item: { path: string; branch: string | null },
  ctx: { protectedPaths: Set<string>; protectedBranches: Set<string>; minAgeMs: number; force: boolean; env: NodeJS.ProcessEnv }
): string | null {
  if (ctx.protectedPaths.has(canon) || (item.branch && ctx.protectedBranches.has(item.branch))) return 'active_task';
  if (item.branch && !worktree.isOrchestratedBranch(item.branch)) return 'non_orchestrated_branch';
  if (ctx.force) return null;
  const exists = fs.existsSync(item.path);
  if (ctx.minAgeMs > 0 && exists && Date.now() - fs.statSync(item.path).mtimeMs < ctx.minAgeMs) return 'within_grace_window';
  if (!exists) return null;
  const dirty = _isWorktreeDirty(item.path, ctx.env);
  if (dirty === true || (dirty === null && fs.existsSync(path.join(item.path, '.git')))) return 'dirty_worktree';
  if (item.branch && _hasUnmergedCommits(repoRoot, item.branch, null, ctx.env)) return 'unmerged_commits';
  return null;
}

/** Sweep stale orphan worktrees and merged `konoha/agent/*` branches, preserving active/recent/dirty/unmerged entries unless `force: true`. */
export function pruneOrphanWorktrees(options: OrphanPruneOptions): { removed: AnyRec[]; deleted_branches: string[]; preserved: AnyRec[] } {
  const removed: AnyRec[] = [];
  const deletedBranches: string[] = [];
  const preserved: AnyRec[] = [];
  const repoRoot = options?.repoRoot ? path.resolve(options.repoRoot) : '';
  if (!repoRoot || !fs.existsSync(repoRoot)) return { removed, deleted_branches: deletedBranches, preserved };
  const env = options.env || process.env;
  const force = Boolean(options.force);
  const dryRun = Boolean(options.dryRun);
  const minAgeMs = options.minAgeMs !== undefined ? Math.max(0, options.minAgeMs) : DEFAULT_ORPHAN_GRACE_MS;
  const protectedPaths = new Set<string>([_canonicalPath(repoRoot)]);
  const protectedBranches = new Set<string>(options.activeBranches || []);
  for (const p of options.activePaths || []) protectedPaths.add(_canonicalPath(p));
  _collectProtectedFromStatus(options.status, protectedPaths, protectedBranches, true);
  for (const root of [path.join(repoRoot, '.konoha', 'workflow', 'tasks'), ...(options.activeTaskRoots || [])]) _scanTaskRoot(root, protectedPaths, protectedBranches);
  for (const [canon, item] of _collectOrphanCandidates(repoRoot, _resolveWorktreeBase(repoRoot, env), env)) {
    const keepReason = _preservationReason(repoRoot, canon, item, { protectedPaths, protectedBranches, minAgeMs, force, env });
    if (keepReason) {
      preserved.push({ worktree_path: item.path, branch: item.branch, reason: keepReason });
      if (item.branch) protectedBranches.add(item.branch);
      continue;
    }
    if (dryRun) { removed.push({ worktree_path: item.path, branch: item.branch, dry_run: true }); continue; }
    const rmRes = worktree.removeAgentWorktree({ repoRoot, worktreePath: item.path, branch: item.branch || undefined });
    if (fs.existsSync(item.path)) _removeUnregisteredOrphanDir(item.path, force);
    if (rmRes.deleted_branch && item.branch) deletedBranches.push(item.branch);
    removed.push({ worktree_path: item.path, branch: item.branch, ...rmRes });
  }
  const branchRes = _git(repoRoot, ['branch', '--list', 'konoha/agent/*'], env);
  for (const raw of branchRes.ok && branchRes.stdout ? branchRes.stdout.split(/\r?\n/) : []) {
    const branch = raw.replace(/^[*+\s]+/, '').trim();
    if (!branch || !worktree.isOrchestratedBranch(branch) || protectedBranches.has(branch)) continue;
    if (!force && !_isBranchMergedIntoHead(repoRoot, branch, env)) continue;
    if (dryRun || _git(repoRoot, ['branch', force ? '-D' : '-d', branch], env).ok) deletedBranches.push(branch);
  }
  if (!dryRun) _git(repoRoot, ['worktree', 'prune'], env);
  return { removed, deleted_branches: deletedBranches, preserved };
}
