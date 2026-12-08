#!/usr/bin/env node
'use strict';

/**
 * scripts/bench_swebench_env.ts
 * Helpers for extracting container `/opt/miniconda3/envs/testbed` python environments,
 * stripping container-local `/testbed` editable hooks so `PYTHONPATH` resolves the
 * checked-out worktree first, copying prebuilt `.so`/`.pyd` overlays, and
 * deterministic stratified subset selection (`SWE-bench_Verified`).
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const EXCLUDED_DEV_INSTANCE_IDS = Object.freeze([
  'django__django-11790',
  'django__django-11815',
  'django__django-11848',
  'django__django-11880',
  'django__django-11885',
  'django__django-11951',
  'django__django-11964',
  'django__django-11999',
  'django__django-12039',
  'django__django-12050',
  'django__django-12143',
  'django__django-12155',
  'django__django-12193',
  'django__django-12209',
  'django__django-12262',
  'sphinx-doc__sphinx-10323',
  'sphinx-doc__sphinx-10435',
  'sphinx-doc__sphinx-10466',
  'sphinx-doc__sphinx-10673',
  'sphinx-doc__sphinx-11510',
  'sphinx-doc__sphinx-7590',
  'sphinx-doc__sphinx-7748',
  'sphinx-doc__sphinx-7757',
  'sphinx-doc__sphinx-7985',
  'sphinx-doc__sphinx-8035',
  'sphinx-doc__sphinx-8056',
  'sphinx-doc__sphinx-8265',
  'sphinx-doc__sphinx-8269',
  'sphinx-doc__sphinx-8475',
  'sphinx-doc__sphinx-8548'
]);

const DEFAULT_HARDER_RATIO = 0.7;

export interface ExtractedTestbedEnv {
  envDir: string;
  soOverlayDir: string | null;
}

export interface SitePackagesStripStats {
  removedEggLinks: number;
  rewrittenPthFiles: number;
  removedEditableFinders: number;
}

export interface DatasetRowLike {
  instance_id: string;
  repo: string;
  difficulty?: string;
  [key: string]: unknown;
}

export interface ArmTelemetryDetails {
  index_backfill_status: string;
  index_backfill_ms: number | null;
  index_files: number;
  index_incomplete_calls: number;
  index_incomplete_tools: string[];
  code_symbol_calls: number;
  impact_summary_calls: number;
  raw_read_file_calls: number;
  run_command_calls: number;
}

function sanitizeImageSlug(image: string): string {
  const clean = image.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 72);
  const hash = crypto.createHash('sha256').update(image, 'utf8').digest('hex').slice(0, 12);
  return `${clean}_${hash}`;
}

function _runDocker(args: string[], timeoutMs = 300_000): { status: number; stdout: string; stderr: string } {
  const res = spawnSync('docker', args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
  return {
    status: typeof res.status === 'number' ? res.status : 1,
    stdout: res.stdout || '',
    stderr: res.stderr || (res.error ? res.error.message : '')
  };
}

function _isTestbedRef(text: string): boolean {
  return /(?:^|[\s'"=:,])\/testbed(?:\/|[\s'"`]|$)/m.test(text);
}

function _isStrippablePthLine(line: string, fileName: string, strippedFinders: Set<string>): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed === '/testbed' || trimmed.startsWith('/testbed/')) return true;
  const finderHit = [...strippedFinders].some((mod) => trimmed.includes(mod));
  return finderHit || (fileName.includes('editable') && _isTestbedRef(trimmed));
}

function _rewritePthFile(fullPath: string, fileName: string, strippedFinders: Set<string>): boolean {
  const rawLines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
  const kept: string[] = [];
  let changed = false;
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (_isStrippablePthLine(trimmed, fileName, strippedFinders)) {
      changed = true;
      continue;
    }
    kept.push(trimmed);
  }
  if (!changed) return false;
  if (kept.length === 0) fs.unlinkSync(fullPath);
  else fs.writeFileSync(fullPath, `${kept.join('\n')}\n`, 'utf8');
  return true;
}

/**
 * Remove `/testbed` editable links and finder modules from `site-packages` so
 * live `PYTHONPATH=<workDir>` always resolves modified worktree modules first.
 */
function stripTestbedLinksInSitePackages(sitePackagesDir: string): SitePackagesStripStats {
  const stats: SitePackagesStripStats = { removedEggLinks: 0, rewrittenPthFiles: 0, removedEditableFinders: 0 };
  if (!sitePackagesDir || !fs.existsSync(sitePackagesDir)) return stats;

  const files = fs.readdirSync(sitePackagesDir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  const strippedFinders = new Set<string>();

  for (const name of files) {
    if (!name.startsWith('__editable__') || !name.endsWith('.py')) continue;
    const fullPath = path.join(sitePackagesDir, name);
    if (!_isTestbedRef(fs.readFileSync(fullPath, 'utf8'))) continue;
    fs.unlinkSync(fullPath);
    strippedFinders.add(name.slice(0, -3));
    stats.removedEditableFinders += 1;
  }

  for (const name of files) {
    const fullPath = path.join(sitePackagesDir, name);
    if (name.endsWith('.egg-link') && _isTestbedRef(fs.readFileSync(fullPath, 'utf8'))) {
      fs.unlinkSync(fullPath);
      stats.removedEggLinks += 1;
      continue;
    }
    if (name.endsWith('.pth') && _rewritePthFile(fullPath, name, strippedFinders)) {
      stats.rewrittenPthFiles += 1;
    }
  }
  return stats;
}

function _stripAllPythonSitePackages(envRoot: string): void {
  const libDir = path.join(envRoot, 'lib');
  if (!fs.existsSync(libDir)) return;
  for (const entry of fs.readdirSync(libDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('python')) continue;
    const spDir = path.join(libDir, entry.name, 'site-packages');
    if (fs.existsSync(spDir)) stripTestbedLinksInSitePackages(spDir);
  }
}

function _copyMatchingBinaries(srcRoot: string, dstRoot: string): number {
  if (!fs.existsSync(srcRoot)) return 0;
  let copied = 0;
  const walkAndCopy = (curRel: string): void => {
    const absCur = curRel ? path.join(srcRoot, curRel) : srcRoot;
    for (const ent of fs.readdirSync(absCur, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue;
      const nextRel = curRel ? path.join(curRel, ent.name) : ent.name;
      if (ent.isDirectory()) {
        if (ent.name === '.git' || ent.name === '__pycache__') continue;
        walkAndCopy(nextRel);
      } else if (ent.isFile() && (ent.name.endsWith('.so') || ent.name.endsWith('.pyd'))) {
        const dstFile = path.join(dstRoot, nextRel);
        fs.mkdirSync(path.dirname(dstFile), { recursive: true });
        fs.copyFileSync(path.join(srcRoot, nextRel), dstFile);
        copied += 1;
      }
    }
  };
  walkAndCopy('');
  return copied;
}

function _hasAnyFiles(dirPath: string): boolean {
  if (!dirPath || !fs.existsSync(dirPath)) return false;
  for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const sub = path.join(dirPath, ent.name);
    if (ent.isFile()) return true;
    if (ent.isDirectory() && _hasAnyFiles(sub)) return true;
  }
  return false;
}

function extractTestbedEnvForImage(image: string, envCacheRoot: string, soCacheRoot?: string): ExtractedTestbedEnv {
  const slug = sanitizeImageSlug(image);
  const envDir = path.join(envCacheRoot, `${slug}.env`);
  const soRoot = soCacheRoot || path.join(envCacheRoot, 'so_overlays');
  const soOverlayDir = path.join(soRoot, slug);
  const readyMarker = path.join(envDir, '.konoha_env_ready');

  if (fs.existsSync(readyMarker) && fs.existsSync(path.join(envDir, 'bin', 'python'))) {
    return { envDir, soOverlayDir: _hasAnyFiles(soOverlayDir) ? soOverlayDir : null };
  }

  fs.mkdirSync(envCacheRoot, { recursive: true });
  fs.mkdirSync(soRoot, { recursive: true });

  const inspect = _runDocker(['image', 'inspect', image], 30_000);
  if (inspect.status !== 0) {
    const pull = _runDocker(['pull', image], 900_000);
    if (pull.status !== 0) {
      throw new Error(`docker pull ${image} failed (${pull.status}): ${pull.stderr.trim()}`);
    }
  }

  const create = _runDocker(['create', image], 30_000);
  if (create.status !== 0 || !create.stdout.trim()) {
    throw new Error(`docker create ${image} failed (${create.status}): ${create.stderr.trim()}`);
  }
  const cid = create.stdout.trim().split(/\r?\n/)[0].trim();

  const envTmp = `${envDir}.tmp`;
  const repoTmp = `${envDir}.repo.tmp`;
  const soTmp = `${soOverlayDir}.tmp`;
  fs.rmSync(envTmp, { recursive: true, force: true });
  fs.rmSync(repoTmp, { recursive: true, force: true });
  fs.rmSync(soTmp, { recursive: true, force: true });

  try {
    const cpEnv = _runDocker(['cp', `${cid}:/opt/miniconda3/envs/testbed`, envTmp], 300_000);
    if (cpEnv.status !== 0) {
      throw new Error(`docker cp testbed env failed for ${image} (${cpEnv.status}): ${cpEnv.stderr.trim()}`);
    }
    _stripAllPythonSitePackages(envTmp);

    let soCount = 0;
    const cpRepo = _runDocker(['cp', `${cid}:/testbed`, repoTmp], 300_000);
    if (cpRepo.status === 0 && fs.existsSync(repoTmp)) {
      soCount = _copyMatchingBinaries(repoTmp, soTmp);
    }

    fs.rmSync(envDir, { recursive: true, force: true });
    fs.rmSync(soOverlayDir, { recursive: true, force: true });
    fs.writeFileSync(path.join(envTmp, '.konoha_env_ready'), `${image}\n`, 'utf8');
    fs.renameSync(envTmp, envDir);
    if (soCount > 0 && fs.existsSync(soTmp)) {
      fs.renameSync(soTmp, soOverlayDir);
    }
    return { envDir, soOverlayDir: soCount > 0 ? soOverlayDir : null };
  } finally {
    _runDocker(['rm', '-f', cid], 30_000);
    fs.rmSync(envTmp, { recursive: true, force: true });
    fs.rmSync(repoTmp, { recursive: true, force: true });
    fs.rmSync(soTmp, { recursive: true, force: true });
  }
}

function overlayPrebuiltBinaries(soOverlayDir: string | null | undefined, workDir: string): number {
  if (!soOverlayDir || !fs.existsSync(soOverlayDir)) return 0;
  return _copyMatchingBinaries(soOverlayDir, workDir);
}

function removeExtractedTestbedEnv(target: string | ExtractedTestbedEnv): void {
  const dirs = typeof target === 'string' ? [target] : [target.envDir, target.soOverlayDir].filter((d): d is string => Boolean(d));
  for (const dir of dirs) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(`${dir}.tmp`, { recursive: true, force: true });
  }
}

function classifyRepoGroup(repo: string): 'Django' | 'Sphinx' | 'Other' {
  if (repo === 'django/django') return 'Django';
  if (repo === 'sphinx-doc/sphinx') return 'Sphinx';
  return 'Other';
}

function _isHarderDifficulty(diff: unknown): boolean {
  return typeof diff === 'string' && diff.trim() !== '' && diff.trim() !== '<15 min fix';
}

function _rebalanceAllocations<T extends { alloc: number; min: number; max: number; rem: number; weight: number; key: string }>(
  items: T[],
  targetSum: number
): void {
  const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  let used = items.reduce((acc, s) => acc + s.alloc, 0);
  if (used > targetSum) {
    const trimOrder = [...items].sort((a, b) => (a.rem - b.rem) || cmpStr(b.key, a.key));
    while (used > targetSum) {
      let progressed = false;
      for (const s of trimOrder) {
        if (used <= targetSum) break;
        if (s.alloc > s.min) {
          s.alloc -= 1;
          used -= 1;
          progressed = true;
        }
      }
      if (!progressed) break;
    }
  }
  const growOrder = [...items].sort((a, b) => (b.rem - a.rem) || (b.weight - a.weight) || cmpStr(a.key, b.key));
  while (used < targetSum) {
    let progressed = false;
    for (const s of growOrder) {
      if (used >= targetSum) break;
      if (s.alloc < s.max) {
        s.alloc += 1;
        used += 1;
        progressed = true;
      }
    }
    if (!progressed) break;
  }
}

/**
 * Deterministic stratified selection over the unseen holdout pool:
 * excludes dev/tuning IDs, applies min-1 Hamilton quotas across repos,
 * and oversamples >=15m difficulty tiers (~70%) sorted ascending by instance_id.
 */
function selectVerifiedSubset<T extends DatasetRowLike>(
  allRows: T[],
  targetCount = 50,
  opts?: { excludeDevSet?: boolean; excludeIds?: Iterable<string>; harderRatio?: number }
): {
  total_dataset_rows: number;
  excluded_count: number;
  holdout_pool_rows: number;
  repo_distribution: Record<string, number>;
  grouped_repo_distribution: Record<'Django' | 'Sphinx' | 'Other', number>;
  difficulty_distribution: Record<string, number>;
  harder_count: number;
  selected: T[];
  selected_by_repo: Record<string, string[]>;
} {
  const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const excludedSet = new Set<string>(opts?.excludeDevSet === false ? [] : EXCLUDED_DEV_INSTANCE_IDS);
  if (opts?.excludeIds) {
    for (const id of opts.excludeIds) excludedSet.add(id);
  }
  const poolRows = allRows.filter((row) => !excludedSet.has(row.instance_id));
  const excludedCount = allRows.length - poolRows.length;

  const byRepo = new Map<string, T[]>();
  for (const row of poolRows) {
    const bucket = byRepo.get(row.repo) || [];
    bucket.push(row);
    byRepo.set(row.repo, bucket);
  }
  const repos = [...byRepo.keys()].sort(cmpStr);
  const repoDistribution: Record<string, number> = {};
  const sortedByRepo = new Map<string, T[]>();
  for (const repo of repos) {
    const sorted = [...(byRepo.get(repo) || [])].sort((a, b) => cmpStr(a.instance_id, b.instance_id));
    repoDistribution[repo] = sorted.length;
    sortedByRepo.set(repo, sorted);
  }

  const poolTotal = poolRows.length;
  const effectiveTarget = Math.min(Math.max(0, Math.floor(targetCount)), poolTotal);
  const quotas = new Map<string, number>();

  if (effectiveTarget > 0 && repos.length > 0) {
    const minBase = effectiveTarget >= repos.length ? 1 : 0;
    const shares = repos.map((repo) => {
      const n = (sortedByRepo.get(repo) || []).length;
      const exact = (n * effectiveTarget) / poolTotal;
      return {
        key: repo,
        alloc: Math.min(n, Math.max(minBase, Math.floor(exact))),
        min: Math.min(n, minBase),
        max: n,
        rem: exact - Math.floor(exact),
        weight: n
      };
    });
    _rebalanceAllocations(shares, effectiveTarget);
    for (const s of shares) quotas.set(s.key, s.alloc);
  }

  const hasDiffLabels = poolRows.some((r) => typeof r.difficulty === 'string' && r.difficulty.trim().length > 0);
  const harderRatio = opts?.harderRatio ?? DEFAULT_HARDER_RATIO;
  const harderQuotas = new Map<string, number>();

  if (hasDiffLabels && effectiveTarget > 0 && harderRatio > 0) {
    const hardTarget = Math.min(effectiveTarget, Math.round(effectiveTarget * harderRatio));
    const hShares = repos.map((repo) => {
      const rows = sortedByRepo.get(repo) || [];
      const q = quotas.get(repo) || 0;
      const hAvail = rows.filter((r) => _isHarderDifficulty(r.difficulty)).length;
      const eAvail = rows.length - hAvail;
      const minH = Math.max(0, q - eAvail);
      const maxH = Math.min(q, hAvail);
      const exactH = (q * hardTarget) / effectiveTarget;
      return {
        key: repo,
        alloc: Math.min(maxH, Math.max(minH, Math.floor(exactH))),
        min: minH,
        max: maxH,
        rem: exactH - Math.floor(exactH),
        weight: q
      };
    });
    _rebalanceAllocations(hShares, hardTarget);
    for (const s of hShares) harderQuotas.set(s.key, s.alloc);
  }

  const selected: T[] = [];
  const selectedByRepo: Record<string, string[]> = {};
  const groupedRepoDist: Record<'Django' | 'Sphinx' | 'Other', number> = { Django: 0, Sphinx: 0, Other: 0 };
  const diffDist: Record<string, number> = {};
  let harderCount = 0;

  for (const repo of repos) {
    const sorted = sortedByRepo.get(repo) || [];
    const q = quotas.get(repo) || 0;
    let pick: T[];
    if (hasDiffLabels && harderQuotas.has(repo)) {
      const hQ = harderQuotas.get(repo) || 0;
      const hRows = sorted.filter((r) => _isHarderDifficulty(r.difficulty)).slice(0, hQ);
      const eRows = sorted.filter((r) => !_isHarderDifficulty(r.difficulty)).slice(0, q - hQ);
      pick = [...hRows, ...eRows].sort((a, b) => cmpStr(a.instance_id, b.instance_id));
    } else {
      pick = sorted.slice(0, q);
    }
    selected.push(...pick);
    selectedByRepo[repo] = pick.map((item) => item.instance_id);
    for (const item of pick) {
      groupedRepoDist[classifyRepoGroup(item.repo)] += 1;
      const diffKey = typeof item.difficulty === 'string' && item.difficulty.trim() ? item.difficulty.trim() : 'unknown';
      diffDist[diffKey] = (diffDist[diffKey] || 0) + 1;
      if (_isHarderDifficulty(item.difficulty)) harderCount += 1;
    }
  }
  return {
    total_dataset_rows: allRows.length,
    excluded_count: excludedCount,
    holdout_pool_rows: poolTotal,
    repo_distribution: repoDistribution,
    grouped_repo_distribution: groupedRepoDist,
    difficulty_distribution: diffDist,
    harder_count: harderCount,
    selected,
    selected_by_repo: selectedByRepo
  };
}

function pickSmokeSubset<T>(selected: T[]): T[] {
  return selected.filter((_, idx) => idx % 5 === 0);
}

function pickAblationSubset<T>(selected: T[]): T[] {
  return selected.filter((_, idx) => idx % 5 === 1 || idx % 5 === 3);
}

function _readDbIndexTelemetry(konohaDbPath: string, armStartedAtMs: number): { status: string; backfillMs: number | null; files: number } {
  if (!konohaDbPath || !fs.existsSync(konohaDbPath)) {
    return { status: 'absent', backfillMs: null, files: 0 };
  }
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(konohaDbPath, { readOnly: true });
  try {
    const tbl = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'code_index_roots'").get();
    if (!tbl) return { status: 'absent', backfillMs: null, files: 0 };
    const row = db
      .prepare('SELECT status, file_count, indexed_epoch_ms FROM code_index_roots ORDER BY updated_at DESC LIMIT 1')
      .get() as { status?: string; file_count?: number; indexed_epoch_ms?: number } | undefined;
    if (!row) return { status: 'absent', backfillMs: null, files: 0 };
    const epoch = Number(row.indexed_epoch_ms || 0);
    return {
      status: String(row.status || 'unknown'),
      backfillMs: epoch > 0 && armStartedAtMs > 0 && epoch >= armStartedAtMs ? epoch - armStartedAtMs : null,
      files: Number(row.file_count || 0)
    };
  } finally {
    db.close();
  }
}

function _parseJsonOutput(rawOutput: unknown): Record<string, unknown> | null {
  if (rawOutput && typeof rawOutput === 'object' && !Array.isArray(rawOutput)) return rawOutput as Record<string, unknown>;
  if (typeof rawOutput !== 'string') return null;
  const trimmed = rawOutput.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Extract per-arm index backfill, index_incomplete, impact_summary, and raw tool counters. */
function extractArmTelemetryDetails(stdout: string, konohaDbPath: string, armStartedAtMs: number): ArmTelemetryDetails {
  const incompleteTools: string[] = [];
  let incompleteCalls = 0;
  let codeSymbolCalls = 0;
  let impactSummaryCalls = 0;
  let rawReadFileCalls = 0;
  let runCommandCalls = 0;

  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (evt.event !== 'step_update' || !evt.step_update || typeof evt.step_update !== 'object') continue;
    const su = evt.step_update as Record<string, unknown>;
    if (su.state !== 'DONE' || su.step_type !== 'tool' || typeof su.tool_name !== 'string') continue;

    if (su.tool_name === 'read_file') rawReadFileCalls += 1;
    else if (su.tool_name === 'run_command') runCommandCalls += 1;

    const info = su.tool_info && typeof su.tool_info === 'object' ? (su.tool_info as Record<string, unknown>) : {};
    const params = info.parameters && typeof info.parameters === 'object' ? (info.parameters as Record<string, unknown>) : {};
    if (params.ServerName !== 'konoha' || typeof params.ToolName !== 'string') continue;

    const mcpTool = params.ToolName;
    const outObj = _parseJsonOutput(info.output);
    if (mcpTool === 'code_symbol') codeSymbolCalls += 1;
    if (!outObj) continue;
    if (outObj.index_incomplete === true) {
      incompleteCalls += 1;
      incompleteTools.push(mcpTool);
    }
    if (mcpTool === 'code_symbol' && outObj.impact_summary && typeof outObj.impact_summary === 'object') {
      impactSummaryCalls += 1;
    }
  }

  const dbInfo = _readDbIndexTelemetry(konohaDbPath, armStartedAtMs);
  return {
    index_backfill_status: dbInfo.status,
    index_backfill_ms: dbInfo.backfillMs,
    index_files: dbInfo.files,
    index_incomplete_calls: incompleteCalls,
    index_incomplete_tools: incompleteTools,
    code_symbol_calls: codeSymbolCalls,
    impact_summary_calls: impactSummaryCalls,
    raw_read_file_calls: rawReadFileCalls,
    run_command_calls: runCommandCalls
  };
}

module.exports = {
  EXCLUDED_DEV_INSTANCE_IDS,
  sanitizeImageSlug,
  stripTestbedLinksInSitePackages,
  extractTestbedEnvForImage,
  overlayPrebuiltBinaries,
  removeExtractedTestbedEnv,
  classifyRepoGroup,
  selectVerifiedSubset,
  pickSmokeSubset,
  pickAblationSubset,
  extractArmTelemetryDetails
};
