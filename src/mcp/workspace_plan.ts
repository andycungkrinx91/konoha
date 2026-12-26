'use strict';

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { swallow } from '@konoha/kernel';

export const WORKSPACE_PLAN_MARKER = '<!-- KONOHA-GATE1-PLAN -->';
export const WORKSPACE_PLAN_FILENAME = 'PLAN.md';
const PLAN_UNRECORDED_NOTICE = 'Plan text was not recorded for this task. Regenerate the plan (option 2) before approving.';

export interface WorkspaceTaskLike {
  id?: unknown;
  agent?: unknown;
  task?: unknown;
  status?: unknown;
}

export interface WriteWorkspacePlanMeta {
  taskId?: string;
  planPath?: string | null;
  taskDir?: string | null;
  tasks?: WorkspaceTaskLike[];
  prompt?: string;
  languageAnchor?: string | null;
}

export type WorkspacePlanWriteStatus = 'written' | 'reused_user_plan' | 'skipped';

export interface WriteWorkspacePlanResult {
  path: string | null;
  status: WorkspacePlanWriteStatus;
  reason: string | null;
  existingPath: string | null;
}

const MAX_DIAGNOSTIC_PLAN_HEAD_BYTES = 4096;
const MAX_DIAGNOSTIC_GITIGNORE_BYTES = 65536;
const GITIGNORE_PLAN_PATTERNS = new Set([WORKSPACE_PLAN_FILENAME, '*.md', 'PLAN*.md', '*PLAN.md', '*']);

function _readBoundedRegularFilePrefix(filePath: string, maxBytes: number): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink() || !stat.isFile() || (typeof stat.nlink === 'number' && stat.nlink > 1)) {
    return null;
  }
  const nofollow = fs.constants.O_NOFOLLOW || 0;
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | nofollow);
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) return null;
    const len = Math.min(opened.size, maxBytes);
    if (len <= 0) return '';
    const buf = Buffer.alloc(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { /* fd already closed */ }
    }
  }
}

function _extractFirstMarkdownHeading(prefix: string): string | null {
  const lines = prefix.split(/\r?\n/).slice(0, 30);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (!match) continue;
    const cleaned = Array.from(match[1], (ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127 || ch === '`' || ch === '"' ? ' ' : ch;
    }).join('').replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    return cleaned.length > 80 ? `${cleaned.slice(0, 77).trimEnd()}...` : cleaned;
  }
  return null;
}

function _matchesGitignorePlanRule(rawLine: string): { negated: boolean } | null {
  const withoutCr = rawLine.replace(/\r$/, '');
  if (!withoutCr.trim() || withoutCr.startsWith('#')) return null;
  const trimmed = withoutCr.replace(/(?<!\\)\s+$/, '');
  if (!trimmed) return null;
  const negated = trimmed.startsWith('!');
  const body = negated ? trimmed.slice(1) : trimmed;
  if (!body || body.endsWith('/')) return null;
  const normalized = body.replace(/^\/+/, '').replace(/^(?:\*\*\/)+/, '');
  return GITIGNORE_PLAN_PATTERNS.has(normalized) ? { negated } : null;
}

function _isPlanIgnoredByGitignore(planPath: string): boolean {
  const gitignorePath = path.join(path.dirname(planPath), '.gitignore');
  const content = _readBoundedRegularFilePrefix(gitignorePath, MAX_DIAGNOSTIC_GITIGNORE_BYTES);
  if (!content) return false;
  let ignored = false;
  for (const line of content.split('\n')) {
    const rule = _matchesGitignorePlanRule(line);
    if (rule) ignored = !rule.negated;
  }
  return ignored;
}

function _formatUnmarkedPlanDiagnostic(existingPath: string | null | undefined): string {
  const loc = existingPath ? ` at ${existingPath}` : '';
  const heading = existingPath
    ? _extractFirstMarkdownHeading(_readBoundedRegularFilePrefix(existingPath, MAX_DIAGNOSTIC_PLAN_HEAD_BYTES) || '')
    : null;
  const titlePart = heading ? ` (first heading: "${heading}")` : '';
  const gitignored = Boolean(existingPath && _isPlanIgnoredByGitignore(existingPath));
  const ignoreNote = gitignored
    ? ' Note: .gitignore matches PLAN.md, so the existing file remains on disk even if hidden or dimmed in editors or git status.'
    : '';
  return `Workspace PLAN.md was not overwritten because an unmarked user-authored PLAN.md already exists${loc}${titlePart}.${ignoreNote} The new Gate 1 plan was written only to contract.jsonl. Add \`${WORKSPACE_PLAN_MARKER}\` on line 1 or remove/archive it to let Gate 1 manage PLAN.md.`;
}

export function formatWorkspacePlanDiagnosticNote(
  reason: string | null | undefined,
  existingPath: string | null | undefined
): string {
  if (!reason) return '';
  if (reason === 'unmarked_user_plan_exists') {
    return _formatUnmarkedPlanDiagnostic(existingPath);
  }
  if (reason.startsWith('unsafe_target:') || reason === 'unsafe_project_dir') {
    const loc = existingPath ? ` (${existingPath})` : '';
    return `Workspace PLAN.md skipped (${reason})${loc}: target path failed safety checks.`;
  }
  return '';
}

function _safeRealpath(target: unknown): string | null {
  if (typeof target !== 'string' || !target.trim()) return null;
  try {
    return fs.realpathSync(target.trim());
  } catch {
    return null;
  }
}

function _isPathInside(candidatePath: string, rootPath: string): boolean {
  const rel = path.relative(rootPath, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function _resolveSafeProjectDirDetailed(
  projectPath: unknown,
  taskDir?: string | null
): { dir: string | null; reason: string | null } {
  if (typeof projectPath !== 'string' || !projectPath.trim()) {
    return { dir: null, reason: 'missing_project_path' };
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(projectPath.trim());
  } catch {
    return { dir: null, reason: 'invalid_project_dir' };
  }
  const realDir = _safeRealpath(projectPath);
  if (!realDir) return { dir: null, reason: 'invalid_project_dir' };
  if (!stat.isDirectory()) {
    try {
      if (!fs.statSync(realDir).isDirectory()) return { dir: null, reason: 'invalid_project_dir' };
    } catch {
      return { dir: null, reason: 'invalid_project_dir' };
    }
  }
  if (path.parse(realDir).root === realDir) return { dir: null, reason: 'unsafe_project_dir' };

  const homeDir = _safeRealpath(os.homedir());
  if (homeDir && realDir === homeDir) return { dir: null, reason: 'unsafe_project_dir' };
  if (homeDir) {
    const konohaDir = _safeRealpath(path.join(homeDir, '.konoha')) || path.join(homeDir, '.konoha');
    if (realDir === konohaDir) return { dir: null, reason: 'unsafe_project_dir' };
    const konohaTmpDir = _safeRealpath(path.join(homeDir, '.konoha', 'tmp')) || path.join(homeDir, '.konoha', 'tmp');
    if (_isPathInside(realDir, konohaTmpDir)) return { dir: null, reason: 'unsafe_project_dir' };
  }

  const sysTmpDir = _safeRealpath(os.tmpdir());
  if (sysTmpDir && realDir === sysTmpDir) return { dir: null, reason: 'unsafe_project_dir' };

  const realTaskDir = _safeRealpath(taskDir);
  if (realTaskDir && _isPathInside(realDir, realTaskDir)) return { dir: null, reason: 'unsafe_project_dir' };

  return { dir: realDir, reason: null };
}

function _resolveSafeProjectDir(projectPath: unknown, taskDir?: string | null): string | null {
  return _resolveSafeProjectDirDetailed(projectPath, taskDir).dir;
}

type PlanTargetInspection =
  | { state: 'absent'; candidate: string }
  | { state: 'managed'; candidate: string; content: string }
  | { state: 'user_authored'; candidate: string; content: string }
  | { state: 'unsafe'; reason: string };

function _inspectWorkspacePlanTarget(realDir: string): PlanTargetInspection {
  const candidate = path.join(realDir, WORKSPACE_PLAN_FILENAME);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(candidate);
  } catch (err) {
    if (err && typeof err === 'object' && (err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: 'absent', candidate };
    }
    swallow(err, 'workspace_plan#lstat');
    return { state: 'unsafe', reason: 'unreadable' };
  }

  if (stat.isSymbolicLink()) return { state: 'unsafe', reason: 'symlink' };
  if (!stat.isFile()) return { state: 'unsafe', reason: 'not_file' };
  if (typeof stat.nlink === 'number' && stat.nlink > 1) return { state: 'unsafe', reason: 'hardlink' };

  const realCandidate = _safeRealpath(candidate);
  if (!realCandidate || !realCandidate.startsWith(realDir + path.sep)) {
    return { state: 'unsafe', reason: 'path_escape' };
  }

  const nofollow = fs.constants.O_NOFOLLOW || 0;
  let fd: number | null = null;
  try {
    fd = fs.openSync(candidate, fs.constants.O_RDONLY | nofollow);
    const content = fs.readFileSync(fd, 'utf8');
    if (content.trimStart().startsWith(WORKSPACE_PLAN_MARKER)) {
      return { state: 'managed', candidate, content };
    }
    return { state: 'user_authored', candidate, content };
  } catch (err) {
    swallow(err, 'workspace_plan#readExisting');
    return { state: 'unsafe', reason: 'read_error' };
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { /* fd already closed */ }
    }
  }
}

function _buildTasksSection(planText: string, tasks: WorkspaceTaskLike[]): string {
  if (!Array.isArray(tasks) || tasks.length === 0) return '';
  if (/^##\s+Tasks\b/im.test(planText)) return '';
  const hasAllInline = tasks.every((t) => {
    const desc = typeof t?.task === 'string' ? t.task.trim() : '';
    return desc && planText.includes(desc);
  });
  if (hasAllInline && /- \[(?: |x)\]/i.test(planText)) return '';

  const lines = tasks
    .filter((t) => Boolean(t && (t.task || t.id)))
    .map((t) => {
      const done = String(t.status || '').toLowerCase() === 'completed' || String(t.status || '').toLowerCase() === 'done';
      const id = String(t.id || 'slice');
      const agent = String(t.agent || 'agent');
      const desc = String(t.task || '').trim() || id;
      return `- [${done ? 'x' : ' '}] **${id}** (\`@${agent}\`): ${desc}`;
    });
  return lines.length > 0 ? `\n\n## Tasks & TODOs\n${lines.join('\n')}` : '';
}

export function computePromptHash(prompt: unknown): string {
  const normalized = String(prompt ?? '').trim();
  if (!normalized) return '';
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

/**
 * True only when `content` is a Konoha-managed PLAN.md whose recorded task ID
 * and prompt hash match the active Gate 1 task. Unmarked user-authored files
 * and managed files from prior tasks always return false.
 */
export function isWorkspacePlanOwnedByTask(
  content: unknown,
  identity: { taskId?: string; prompt?: string } = {}
): boolean {
  const text = String(content ?? '').trimStart();
  if (!text.startsWith(WORKSPACE_PLAN_MARKER)) return false;
  const header = text.split(/\r?\n/).slice(0, 12).join('\n');
  const expectedTaskId = typeof identity.taskId === 'string' ? identity.taskId.trim() : '';
  const recordedTaskId = (header.match(/^- \*\*Task ID:\*\* `([^`]+)`/m)?.[1] || '').trim();
  if (expectedTaskId) {
    if (!recordedTaskId || recordedTaskId !== expectedTaskId) return false;
  }
  const expectedHash = computePromptHash(identity.prompt);
  const recordedHash = (header.match(/^- \*\*Prompt Hash:\*\* `([a-f0-9]+)`/m)?.[1] || '').trim();
  if (expectedHash) {
    if (!recordedHash || recordedHash !== expectedHash) return false;
  }
  return Boolean(expectedTaskId || expectedHash);
}

function _formatManagedWorkspacePlan(planText: string, meta: WriteWorkspacePlanMeta): string {
  const metaLines: string[] = [];
  if (meta.taskId) metaLines.push(`- **Task ID:** \`${meta.taskId}\``);
  const promptHash = computePromptHash(meta.prompt);
  if (promptHash) metaLines.push(`- **Prompt Hash:** \`${promptHash}\``);
  if (meta.languageAnchor) metaLines.push(`- **Language Contract:** \`${meta.languageAnchor}\``);
  if (meta.planPath) metaLines.push(`- **Contract Artifact:** \`${meta.planPath}\``);
  const metaBlock = metaLines.length > 0 ? `${metaLines.join('\n')}\n\n` : '';
  const tasksSuffix = _buildTasksSection(planText, meta.tasks || []);
  return `${WORKSPACE_PLAN_MARKER}\n# Konoha Action Plan (Gate 1)\n\n${metaBlock}${planText}${tasksSuffix}\n`;
}

function _writeAtomicFile(realDir: string, targetPath: string, content: string): boolean {
  const tmpPath = path.join(realDir, `.PLAN.md.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o644);
    fs.writeFileSync(fd, content, 'utf8');
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, targetPath);
    return true;
  } catch (err) {
    swallow(err, 'workspace_plan#writeAtomic');
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    }
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) { /* ignore */ }
    return false;
  }
}

export function writeWorkspacePlanFileDetailed(
  projectPath: unknown,
  planText: unknown,
  meta: WriteWorkspacePlanMeta = {}
): WriteWorkspacePlanResult {
  const resolved = _resolveSafeProjectDirDetailed(projectPath, meta.taskDir);
  if (!resolved.dir) {
    return { path: null, status: 'skipped', reason: resolved.reason, existingPath: null };
  }
  const realDir = resolved.dir;

  const inspection = _inspectWorkspacePlanTarget(realDir);
  if (inspection.state === 'unsafe') {
    return {
      path: null,
      status: 'skipped',
      reason: `unsafe_target:${inspection.reason}`,
      existingPath: path.join(realDir, WORKSPACE_PLAN_FILENAME)
    };
  }
  if (inspection.state === 'user_authored') {
    const prompt = typeof meta.prompt === 'string' ? meta.prompt.trim() : '';
    if (prompt) {
      return {
        path: null,
        status: 'skipped',
        reason: 'unmarked_user_plan_exists',
        existingPath: inspection.candidate
      };
    }
    return {
      path: inspection.candidate,
      status: 'reused_user_plan',
      reason: 'reused_unmarked_user_plan',
      existingPath: inspection.candidate
    };
  }

  const trimmed = String(planText ?? '').trim();
  if (!trimmed || trimmed === PLAN_UNRECORDED_NOTICE) {
    return {
      path: null,
      status: 'skipped',
      reason: 'empty_or_unrecorded_plan',
      existingPath: inspection.state === 'managed' ? inspection.candidate : null
    };
  }

  const formatted = _formatManagedWorkspacePlan(trimmed, meta);
  if (_writeAtomicFile(realDir, inspection.candidate, formatted)) {
    return { path: inspection.candidate, status: 'written', reason: null, existingPath: null };
  }
  return {
    path: null,
    status: 'skipped',
    reason: 'write_failed',
    existingPath: inspection.state === 'managed' ? inspection.candidate : null
  };
}

export function writeWorkspacePlanFile(
  projectPath: unknown,
  planText: unknown,
  meta: WriteWorkspacePlanMeta = {}
): string | null {
  return writeWorkspacePlanFileDetailed(projectPath, planText, meta).path;
}

export function readWorkspacePlanFile(projectPath: unknown, taskDir?: string | null): string {
  const realDir = _resolveSafeProjectDir(projectPath, taskDir);
  if (!realDir) return '';
  const inspection = _inspectWorkspacePlanTarget(realDir);
  if (inspection.state !== 'user_authored' && inspection.state !== 'managed') return '';
  return inspection.content.trim();
}
