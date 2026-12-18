#!/usr/bin/env node
'use strict';

/**
 * scripts/check_upstream_skills.ts — Offline manifest validation and explicit
 * online upstream-skill update check for Konoha version bumps.
 *
 * Usage:
 *   node scripts/check_upstream_skills.ts --check          # Full offline gate (default)
 *   node scripts/check_upstream_skills.ts --manifest-only  # Validate manifest + README Credits only
 *   node scripts/check_upstream_skills.ts --fetch          # Query GitHub for newer upstream SHAs
 */

const fs = require('fs');
const path = require('path');

type AdoptionMode =
  | 'adapted'
  | 'reference-only'
  | 'unverified-license-no-new-copy'
  | 'existing-adaptation-license-note';

interface UpstreamSkillEntry {
  id: string;
  repo: string;
  url: string;
  branch: string;
  pinned_sha: string;
  pinned_date: string;
  license: string;
  copyright: string;
  adoption_mode?: AdoptionMode;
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
const SHA_RE = /^[0-9a-f]{40}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z)?$/;
const VALID_ADOPTION_MODES = new Set<string>([
  'adapted',
  'reference-only',
  'unverified-license-no-new-copy',
  'existing-adaptation-license-note'
]);
const LICENSE_TOKENS = [
  'Apache-2.0',
  'CC-BY-4.0',
  'CC0-1.0',
  'BSD-3-Clause',
  'BSD-2-Clause',
  'MPL-2.0',
  'ISC',
  'MIT'
];
const UNSAFE_DIRECTIVE_RE =
  /(?:!`\s*(?:curl|wget|bash|sh|node|python|python3)\b|!(?:curl|wget)\b|(?:curl|wget)\s+[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z|k)?sh\b|\b(?:irm|iwr)\s+[^|\n]*\|\s*(?:iex|Invoke-Expression)\b)/i;
const MISSING_LICENSE_RE = /\bno root LICENSE\b|\bno declared\b|\bunverified\b/i;
const CREDITS_CAVEAT_RE = /no root `?LICENSE`?|no further copying|without a declared upstream license|unverified/i;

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

function extractCreditsSection(rootDir: string, errors: string[]): string | null {
  const readmePath = path.join(rootDir, 'README.md');
  if (!fs.existsSync(readmePath)) {
    errors.push('Missing root README.md for Credits provenance parity check');
    return null;
  }
  const text = fs.readFileSync(readmePath, 'utf8');
  const start = text.indexOf('**Credits**');
  if (start === -1) {
    errors.push('README.md missing **Credits** subsection');
    return null;
  }
  const afterStart = text.indexOf('\n**License**', start);
  return afterStart === -1 ? text.slice(start) : text.slice(start, afterStart);
}

function isSafeRelativePath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  return Boolean(normalized) && !normalized.startsWith('/') && !normalized.split('/').includes('..');
}

function extractLicenseTokens(licenseText: string): string[] {
  const found: string[] = [];
  for (const token of LICENSE_TOKENS) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(licenseText)) {
      found.push(token);
    }
  }
  return found;
}

function validateReadmeCreditsParity(
  entry: UpstreamSkillEntry,
  creditsSection: string,
  errors: string[]
): void {
  const repoLower = entry.repo.toLowerCase();
  const matchingLines = creditsSection
    .split('\n')
    .filter((line) => line.toLowerCase().includes(repoLower));

  if (matchingLines.length === 0) {
    errors.push(`[${entry.id}] README.md **Credits** missing entry for repo "${entry.repo}"`);
    return;
  }

  const combined = matchingLines.join('\n');
  const shortSha = entry.pinned_sha.slice(0, 7);
  if (SHA_RE.test(entry.pinned_sha) && !combined.includes(entry.pinned_sha) && !combined.includes(shortSha)) {
    errors.push(
      `[${entry.id}] README.md **Credits** entry for "${entry.repo}" missing pinned SHA (${shortSha} / ${entry.pinned_sha})`
    );
  }

  const requiresCaveat =
    MISSING_LICENSE_RE.test(entry.license || '') ||
    entry.adoption_mode === 'existing-adaptation-license-note' ||
    entry.adoption_mode === 'unverified-license-no-new-copy';
  if (requiresCaveat && !CREDITS_CAVEAT_RE.test(combined)) {
    errors.push(
      `[${entry.id}] README.md **Credits** overclaims license for "${entry.repo}" (must disclose missing root LICENSE / no-further-copy caveat)`
    );
  }

  if (/\bper-skill\b/i.test(entry.license || '') && !/\bper-skill\b/i.test(combined)) {
    errors.push(
      `[${entry.id}] README.md **Credits** must disclose per-skill license scope for "${entry.repo}"`
    );
  }

  for (const token of extractLicenseTokens(entry.license || '')) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`\\b${escaped}\\b`, 'i').test(combined)) {
      errors.push(`[${entry.id}] README.md **Credits** missing license identifier "${token}" for "${entry.repo}"`);
    }
  }
}

function scanUnsafeDirectives(
  entry: UpstreamSkillEntry,
  relPath: string,
  content: string,
  errors: string[]
): void {
  const lines = content.split('\n');
  for (const [idx, line] of lines.entries()) {
    if (UNSAFE_DIRECTIVE_RE.test(line)) {
      errors.push(`[${entry.id}] unsafe directive in ${relPath}:${idx + 1}: ${line.trim().slice(0, 120)}`);
    }
  }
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
    scanUnsafeDirectives(entry, relPath, content, errors);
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
      path.join(skillRoot, 'references', 'red-team', `${cleanName}.md`),
      path.join(skillRoot, 'references', `${path.posix.basename(cleanName)}.md`)
    ];
    for (const candidate of forbiddenCandidates) {
      if (fs.existsSync(candidate)) {
        errors.push(`[${entry.id}] excluded upstream item "${item}" must not be vendored at ${path.relative(rootDir, candidate)}`);
      }
    }
  }
}

function validateMetadata(
  entry: UpstreamSkillEntry,
  expectedVersion: string,
  errors: string[]
): void {
  if (!SHA_RE.test(entry.pinned_sha || '')) {
    errors.push(`[${entry.id}] pinned_sha must be a 40-char lowercase hex commit SHA (got "${entry.pinned_sha || ''}")`);
  }
  if (!entry.pinned_date || !ISO_DATE_RE.test(entry.pinned_date)) {
    errors.push(`[${entry.id}] pinned_date must be ISO-8601 YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ (got "${entry.pinned_date || ''}")`);
  }
  if (!entry.license || !entry.license.trim()) {
    errors.push(`[${entry.id}] missing required license field`);
  }
  if (!entry.copyright || !entry.copyright.trim()) {
    errors.push(`[${entry.id}] missing required copyright field`);
  }
  if (entry.adoption_mode !== undefined && !VALID_ADOPTION_MODES.has(entry.adoption_mode)) {
    errors.push(`[${entry.id}] invalid adoption_mode "${String(entry.adoption_mode)}"`);
  }
  if (entry.reviewed_for_version !== expectedVersion) {
    errors.push(
      `[${entry.id}] reviewed_for_version "${entry.reviewed_for_version}" != package.json "${expectedVersion}". ` +
      `Run \`node scripts/check_upstream_skills.ts --fetch\`, review upstream changes safely, and update ${MANIFEST_REL}.`
    );
  }
}

function checkUpstreamSkills(
  options: { rootDir?: string; expectedVersion?: string; manifestOnly?: boolean } = {}
): CheckResult {
  const rootDir = options.rootDir ? path.resolve(options.rootDir) : DEFAULT_ROOT;
  const expectedVersion = options.expectedVersion || readPackageVersion(rootDir);
  const manifestOnly = Boolean(options.manifestOnly);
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

  const creditsSection = extractCreditsSection(rootDir, errors);

  for (const entry of manifest.skills) {
    if (!entry.id || !entry.repo || !entry.branch) {
      errors.push(`Upstream entry missing id/repo/branch: ${JSON.stringify(entry.id || 'unknown')}`);
      continue;
    }
    validateMetadata(entry, expectedVersion, errors);
    if (!Array.isArray(entry.target_paths) || entry.target_paths.length === 0) {
      errors.push(`[${entry.id}] target_paths must list at least one managed skill file`);
      continue;
    }
    if (creditsSection !== null) {
      validateReadmeCreditsParity(entry, creditsSection, errors);
    }
    if (!manifestOnly) {
      checkedFiles += validateTargetPaths(entry, rootDir, errors);
      validateExcludedItems(entry, rootDir, errors);
    }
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
        signal: AbortSignal.timeout(15000),
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'konoha-upstream-skill-check'
        }
      });
      if (!res.ok) {
        console.error(`  x [${entry.id}] GitHub API ${res.status} for ${entry.repo}@${entry.branch}`);
        fetchErrors += 1;
        continue;
      }
      const data = (await res.json()) as { sha?: string; commit?: { committer?: { date?: string }; message?: string } };
      const remoteSha = String(data.sha || '');
      const remoteDate = data.commit?.committer?.date || 'unknown';
      const subject = String(data.commit?.message || '').split('\n')[0];
      if (remoteSha === entry.pinned_sha) {
        console.log(`  ok [${entry.id}] up to date at ${remoteSha.slice(0, 12)} (${remoteDate})`);
      } else {
        updatesAvailable += 1;
        console.log(
          `  WARN [${entry.id}] UPDATE AVAILABLE: pinned ${entry.pinned_sha.slice(0, 12)} -> remote ${remoteSha.slice(0, 12)} (${remoteDate}) — ${subject}`
        );
        console.log(`    Review diff before adapting: https://github.com/${entry.repo}/compare/${entry.pinned_sha}...${remoteSha}`);
      }
    } catch (err) {
      console.error(`  x [${entry.id}] fetch failed: ${err instanceof Error ? err.message : String(err)}`);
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
    console.log(
      'Usage:\n' +
      '  node scripts/check_upstream_skills.ts --check\n' +
      '  node scripts/check_upstream_skills.ts --manifest-only\n' +
      '  node scripts/check_upstream_skills.ts --fetch'
    );
    process.exit(0);
  }
  if (arg === '--fetch') {
    const code = await fetchLatestUpstreamCommits(DEFAULT_ROOT);
    process.exit(code);
  }
  const manifestOnly = arg === '--manifest-only';
  const result = checkUpstreamSkills({ rootDir: DEFAULT_ROOT, manifestOnly });
  if (!result.ok) {
    console.error('Upstream skills manifest check FAILED:');
    for (const err of result.errors) console.error(`  x ${err}`);
    process.exit(1);
  }
  if (manifestOnly) {
    console.log(
      `PASS Upstream skills manifest check (manifest-only: ${result.checkedSkills} sources, README Credits parity verified; target files skipped).`
    );
    return;
  }
  console.log(`PASS Upstream skills manifest check (${result.checkedSkills} sources, ${result.checkedFiles} files verified offline).`);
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
