'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Dated audits, compliance snapshots, release plans, and baseline ADRs whose
 * file path literals intentionally record the repository layout at that date.
 */
const HISTORICAL_DOC_ALLOWLIST: ReadonlySet<string> = new Set([
  'docs/architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md',
  'docs/release/V2.2.25-RELEASE-PLAN.md',
  'docs/SecurityCompliance/security_compliance_report_2.2.23_2026-11-17.md',
  'docs/security/DATABASE-SCHEMA-AUDIT-2026-11-09.md',
  'docs/security/SKILL-AUTHZ-AND-LAB-DB-ISOLATION-2026-11-09.md',
  'docs/security/DB-KALI-TOOLS-PROVENANCE.md',
  'docs/adr/ADR-0001-v3-layer-rules.md'
]);

/**
 * Historical citations inside otherwise active docs (for example, managed
 * pre/post migration comparison tables or legacy v2.0.0-beta changelog rows).
 */
const HISTORICAL_INLINE_PATH_EXCEPTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['docs/BENCHMARK.md', new Set(['scripts/bench_migration.js'])],
  [
    'docs/TROUBLESHOOTING.md',
    new Set([
      'src/platform_utils.ts',
      'src/server.py',
      'src/db.py',
      'src/migrate.py',
      'src/db_agents.ts',
      'src/workflow/sannin-orchestrator/workflow_reminder.js'
    ])
  ]
]);

const REPO_PATH_RE = /(?<![A-Za-z0-9_./-])((?:scripts|tests|src|packages)\/[A-Za-z0-9_.*{}/,-]+)/g;

interface PathHit {
  line: number;
  path: string;
}

interface MarkdownEntry {
  relPath: string;
  content: string;
}

interface BrokenDocPath {
  file: string;
  line: number;
  refPath: string;
}

function toPosix(relPath: string): string {
  return relPath.replace(/\\/g, '/');
}

function isHistoricalDoc(relPath: string): boolean {
  const norm = toPosix(relPath);
  return norm.startsWith('docs/archive/') || HISTORICAL_DOC_ALLOWLIST.has(norm);
}

/** Expand `{a,b}` brace expressions into concrete candidate paths. */
function expandBraces(raw: string): string[] {
  const m = /\{([^{}]+)\}/.exec(raw);
  if (!m) return [raw];
  const opts = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const opt of opts) {
    out.push(...expandBraces(raw.slice(0, m.index) + opt + raw.slice(m.index + m[0].length)));
  }
  return out;
}

/**
 * Extract concrete `scripts/*`, `tests/*`, `src/*`, `packages/*` path references
 * from Markdown prose, skipping globs and `<placeholder>` templates.
 */
function extractActiveDocRepoPaths(content: string): PathHit[] {
  const hits: PathHit[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    REPO_PATH_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = REPO_PATH_RE.exec(line)) !== null) {
      const cleaned = m[1].replace(/[.,:;)"'`]+$/, '');
      if (!cleaned || cleaned.includes('*') || cleaned.includes('<') || cleaned.endsWith('/')) continue;
      for (const candidate of expandBraces(cleaned)) {
        if (!candidate || candidate.includes('{') || candidate.endsWith('/')) continue;
        hits.push({ line: i + 1, path: candidate });
      }
    }
  }
  return hits;
}

function collectMarkdownFiles(rootDir: string): MarkdownEntry[] {
  const files: MarkdownEntry[] = [];
  const readme = path.join(rootDir, 'README.md');
  if (fs.existsSync(readme)) {
    files.push({ relPath: 'README.md', content: fs.readFileSync(readme, 'utf8') });
  }
  const docsDir = path.join(rootDir, 'docs');
  function walk(dir: string): void {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md')) {
        files.push({
          relPath: toPosix(path.relative(rootDir, full)),
          content: fs.readFileSync(full, 'utf8')
        });
      }
    }
  }
  walk(docsDir);
  return files;
}

/**
 * Verify every `scripts/*`, `tests/*`, `src/*`, `packages/*` reference in active
 * docs resolves on disk under `rootDir`. Pass `extraEntries` in tests to assert
 * failure on nonexistent paths without touching tracked files.
 */
function findBrokenActiveDocPaths(
  rootDir: string,
  extraEntries: MarkdownEntry[] = []
): { checkedFiles: number; checkedRefs: number; missing: BrokenDocPath[] } {
  const entries = [...collectMarkdownFiles(rootDir), ...extraEntries];
  const missing: BrokenDocPath[] = [];
  let checkedFiles = 0;
  let checkedRefs = 0;

  for (const entry of entries) {
    if (isHistoricalDoc(entry.relPath)) continue;
    checkedFiles += 1;
    const inlineAllowed = HISTORICAL_INLINE_PATH_EXCEPTIONS.get(entry.relPath);
    for (const hit of extractActiveDocRepoPaths(entry.content)) {
      checkedRefs += 1;
      if (inlineAllowed && inlineAllowed.has(hit.path)) continue;
      if (!fs.existsSync(path.join(rootDir, hit.path))) {
        missing.push({ file: entry.relPath, line: hit.line, refPath: hit.path });
      }
    }
  }
  return { checkedFiles, checkedRefs, missing };
}

/** Confirm every non-archive allowlisted historical doc exists and carries its snapshot banner. */
function verifyHistoricalAllowlistBanners(rootDir: string): string[] {
  const issues: string[] = [];
  for (const relPath of HISTORICAL_DOC_ALLOWLIST) {
    const full = path.join(rootDir, relPath);
    if (!fs.existsSync(full)) {
      issues.push(`Historical allowlist entry missing on disk: ${relPath}`);
      continue;
    }
    const head = fs.readFileSync(full, 'utf8').slice(0, 1200);
    if (!/Historical snapshot, paths reflect the tree at that date/i.test(head)) {
      issues.push(`Historical allowlist entry missing snapshot banner: ${relPath}`);
    }
  }
  return issues;
}

module.exports = {
  HISTORICAL_DOC_ALLOWLIST,
  HISTORICAL_INLINE_PATH_EXCEPTIONS,
  isHistoricalDoc,
  extractActiveDocRepoPaths,
  findBrokenActiveDocPaths,
  verifyHistoricalAllowlistBanners
};
