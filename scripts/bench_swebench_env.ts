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
  [key: string]: unknown;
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

/**
 * Deterministic stratified selection using min-1 Hamilton largest-remainder quotas.
 * Sorts repos ascending and instances ascending by `instance_id`.
 */
function selectVerifiedSubset<T extends DatasetRowLike>(allRows: T[], targetCount = 100): {
  total_dataset_rows: number;
  repo_distribution: Record<string, number>;
  selected: T[];
  selected_by_repo: Record<string, string[]>;
} {
  const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const byRepo = new Map<string, T[]>();
  for (const row of allRows) {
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

  const totalRows = allRows.length;
  const effectiveTarget = Math.min(Math.max(0, Math.floor(targetCount)), totalRows);
  const quotas = new Map<string, number>();

  if (effectiveTarget > 0 && repos.length > 0) {
    const shares = repos.map((repo) => {
      const n = (sortedByRepo.get(repo) || []).length;
      const exact = (n * effectiveTarget) / totalRows;
      const base = effectiveTarget >= repos.length ? Math.min(n, Math.max(1, Math.floor(exact))) : 0;
      return { repo, count: n, exact, rem: exact - Math.floor(exact), alloc: base };
    });
    let used = shares.reduce((acc, s) => acc + s.alloc, 0);
    if (used > effectiveTarget) {
      const trimOrder = [...shares].sort((a, b) => (a.rem - b.rem) || cmpStr(b.repo, a.repo));
      for (const s of trimOrder) {
        while (used > effectiveTarget && s.alloc > 1) {
          s.alloc -= 1;
          used -= 1;
        }
      }
    }
    const growOrder = [...shares].sort((a, b) => (b.rem - a.rem) || (b.count - a.count) || cmpStr(a.repo, b.repo));
    while (used < effectiveTarget) {
      let progressed = false;
      for (const s of growOrder) {
        if (used >= effectiveTarget) break;
        if (s.alloc < s.count) {
          s.alloc += 1;
          used += 1;
          progressed = true;
        }
      }
      if (!progressed) break;
    }
    for (const s of shares) quotas.set(s.repo, s.alloc);
  }

  const selected: T[] = [];
  const selectedByRepo: Record<string, string[]> = {};
  for (const repo of repos) {
    const sorted = sortedByRepo.get(repo) || [];
    const take = sorted.slice(0, quotas.get(repo) || 0);
    selected.push(...take);
    selectedByRepo[repo] = take.map((item) => item.instance_id);
  }
  return { total_dataset_rows: totalRows, repo_distribution: repoDistribution, selected, selected_by_repo: selectedByRepo };
}

module.exports = {
  sanitizeImageSlug,
  stripTestbedLinksInSitePackages,
  extractTestbedEnvForImage,
  overlayPrebuiltBinaries,
  removeExtractedTestbedEnv,
  selectVerifiedSubset
};
