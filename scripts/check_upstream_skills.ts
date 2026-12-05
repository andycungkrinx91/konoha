#!/usr/bin/env node
'use strict';

/**
 * scripts/check_upstream_skills.ts — Offline manifest validation and explicit
 * online upstream-skill update check for Konoha version bumps.
 *
 * Usage:
 *   node scripts/check_upstream_skills.ts --check   # Deterministic offline gate (default)
 *   node scripts/check_upstream_skills.ts --fetch   # Query GitHub for newer upstream SHAs
 */

const fs = require('fs');
const path = require('path');

interface UpstreamSkillEntry {
  id: string;
  repo: string;
  url: string;
  branch: string;
  pinned_sha: string;
  pinned_date: string;
  license: string;
  copyright: string;
  reviewed_for_version: string;
  target_skill: string;
  required_attribution_terms?: string[];
  target_paths: string[];
  excluded_upstream_items?: string[];
  change_notice?: string;
}

interface UpstreamSkillsManifest {
  schema_version: number;
  policy: string;
  skills: UpstreamSkillEntry[];
}

interface CheckResult {
  ok: boolean;
  checkedSkills: number;
  checkedFiles: number;
  errors: string[];
}

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const MANIFEST_REL = path.join('scripts', 'upstream_skills_manifest.json');
const SHA_RE = /^[0-9a-f]{40}$/i;

function readManifest(rootDir: string): UpstreamSkillsManifest {
  const fullPath = path.join(rootDir, MANIFEST_REL);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing upstream skills manifest: ${MANIFEST_REL}`);
  }
  const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as UpstreamSkillsManifest;
  if (!parsed || parsed.schema_version !== 1 || !Array.isArray(parsed.skills) || parsed.skills.length === 0) {
    throw new Error(`Invalid upstream skills manifest schema in ${MANIFEST_REL}`);
  }
  return parsed;
}

function readPackageVersion(rootDir: string): string {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
  if (!pkg.version) throw new Error('package.json missing version field');
  return pkg.version;
}

function isSafeRelativePath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  return Boolean(normalized) && !normalized.startsWith('/') && !normalized.split('/').includes('..');
}

function validateTargetPaths(
  entry: UpstreamSkillEntry,
  rootDir: string,
  errors: string[]
): number {
  let checkedFiles = 0;
  const terms = Array.isArray(entry.required_attribution_terms) ? entry.required_attribution_terms : [];
  for (const relPath of entry.target_paths) {
    if (!isSafeRelativePath(relPath)) {
      errors.push(`[${entry.id}] unsafe target_path "${relPath}"`);
      continue;
    }
    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath)) {
      errors.push(`[${entry.id}] missing target file: ${relPath}`);
      continue;
    }
    checkedFiles += 1;
    const content = fs.readFileSync(absPath, 'utf8');
    for (const term of terms) {
      if (!content.includes(term)) {
        errors.push(`[${entry.id}] ${relPath} missing required attribution term "${term}"`);
      }
    }
  }
  return checkedFiles;
}

function validateExcludedItems(
  entry: UpstreamSkillEntry,
  rootDir: string,
  errors: string[]
): void {
  const excluded = Array.isArray(entry.excluded_upstream_items) ? entry.excluded_upstream_items : [];
  const skillRoot = path.join(rootDir, 'src', 'templates', 'skills', entry.target_skill);
  for (const item of excluded) {
    const cleanName = item.replace(/\/+$/, '');
    const forbiddenCandidates = [
      path.join(skillRoot, cleanName),
      path.join(skillRoot, 'references', 'red-team', `${cleanName}.md`)
    ];
    for (const candidate of forbiddenCandidates) {
      if (fs.existsSync(candidate)) {
        errors.push(`[${entry.id}] excluded upstream item "${item}" must not be vendored at ${path.relative(rootDir, candidate)}`);
      }
    }
  }
}

function checkUpstreamSkills(options: { rootDir?: string; expectedVersion?: string } = {}): CheckResult {
  const rootDir = options.rootDir ? path.resolve(options.rootDir) : DEFAULT_ROOT;
  const expectedVersion = options.expectedVersion || readPackageVersion(rootDir);
  const errors: string[] = [];
  let checkedFiles = 0;

  let manifest: UpstreamSkillsManifest;
  try {
    manifest = readManifest(rootDir);
  } catch (err) {
    return {
      ok: false,
      checkedSkills: 0,
      checkedFiles: 0,
      errors: [err instanceof Error ? err.message : String(err)]
    };
  }

  for (const entry of manifest.skills) {
    if (!entry.id || !entry.repo || !entry.branch) {
      errors.push(`Upstream entry missing id/repo/branch: ${JSON.stringify(entry.id || 'unknown')}`);
      continue;
    }
    if (!SHA_RE.test(entry.pinned_sha || '')) {
      errors.push(`[${entry.id}] pinned_sha must be a 40-char commit SHA (got "${entry.pinned_sha || ''}")`);
    }
    if (entry.reviewed_for_version !== expectedVersion) {
      errors.push(
        `[${entry.id}] reviewed_for_version "${entry.reviewed_for_version}" != package.json "${expectedVersion}". ` +
        `Run \`node scripts/check_upstream_skills.ts --fetch\`, review upstream changes safely, and update ${MANIFEST_REL}.`
      );
    }
    if (!Array.isArray(entry.target_paths) || entry.target_paths.length === 0) {
      errors.push(`[${entry.id}] target_paths must list at least one managed skill file`);
      continue;
    }

    checkedFiles += validateTargetPaths(entry, rootDir, errors);
    validateExcludedItems(entry, rootDir, errors);
  }

  return {
    ok: errors.length === 0,
    checkedSkills: manifest.skills.length,
    checkedFiles,
    errors
  };
}

async function fetchLatestUpstreamCommits(rootDir: string): Promise<number> {
  const manifest = readManifest(rootDir);
  let updatesAvailable = 0;
  let fetchErrors = 0;

  for (const entry of manifest.skills) {
    const apiUrl = `https://api.github.com/repos/${entry.repo}/commits/${encodeURIComponent(entry.branch)}`;
    try {
      const res = await fetch(apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'konoha-upstream-skill-check'
        }
      });
      if (!res.ok) {
        console.error(`  ✗ [${entry.id}] GitHub API ${res.status} for ${entry.repo}@${entry.branch}`);
        fetchErrors += 1;
        continue;
      }
      const data = (await res.json()) as { sha?: string; commit?: { committer?: { date?: string }; message?: string } };
      const remoteSha = String(data.sha || '');
      const remoteDate = data.commit?.committer?.date || 'unknown';
      const subject = String(data.commit?.message || '').split('\n')[0];
      if (remoteSha === entry.pinned_sha) {
        console.log(`  ✓ [${entry.id}] up to date at ${remoteSha.slice(0, 12)} (${remoteDate})`);
      } else {
        updatesAvailable += 1;
        console.log(
          `  ⚠ [${entry.id}] UPDATE AVAILABLE: pinned ${entry.pinned_sha.slice(0, 12)} → remote ${remoteSha.slice(0, 12)} (${remoteDate}) — ${subject}`
        );
        console.log(`    Review diff before adapting: https://github.com/${entry.repo}/compare/${entry.pinned_sha}...${remoteSha}`);
      }
    } catch (err) {
      console.error(`  ✗ [${entry.id}] fetch failed: ${err instanceof Error ? err.message : String(err)}`);
      fetchErrors += 1;
    }
  }

  if (fetchErrors > 0) return 2;
  if (updatesAvailable > 0) {
    console.log(`\n${updatesAvailable} upstream skill source(s) have newer commits. Review safely as untrusted input before updating.`);
    return 1;
  }
  console.log(`\nAll ${manifest.skills.length} tracked upstream skill sources are at their latest pinned commits.`);
  return 0;
}

async function main(): Promise<void> {
  const arg = process.argv[2] || '--check';
  if (arg === '--help' || arg === '-h') {
    console.log('Usage:\n  node scripts/check_upstream_skills.ts --check\n  node scripts/check_upstream_skills.ts --fetch');
    process.exit(0);
  }
  if (arg === '--fetch') {
    const code = await fetchLatestUpstreamCommits(DEFAULT_ROOT);
    process.exit(code);
  }
  const result = checkUpstreamSkills({ rootDir: DEFAULT_ROOT });
  if (!result.ok) {
    console.error('Upstream skills manifest check FAILED:');
    for (const err of result.errors) console.error(`  ✗ ${err}`);
    process.exit(1);
  }
  console.log(`✓ Upstream skills manifest check PASSED (${result.checkedSkills} sources, ${result.checkedFiles} files verified offline).`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

module.exports = {
  checkUpstreamSkills,
  fetchLatestUpstreamCommits
};
