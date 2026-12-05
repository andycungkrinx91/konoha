import * as fs from 'fs';
import * as path from 'path';
import { resolveKernelRepoRoot } from './host_module_loader.js';

export const REPO_ROOT = resolveKernelRepoRoot(__dirname);
const HISTORICAL_PREFIXES = [
  'docs/archive/',
  'docs/SecurityCompliance/',
  'docs/architecture/TOKEN-BASELINE.md'
];
export const MAX_FILES = 400;

export type DocFreshnessStatus = 'current' | 'review_pending' | 'historical' | 'unknown';

export interface DocFreshnessEntry {
  file: string;
  bytes: number | null;
  modifiedAt: string | null;
  status: DocFreshnessStatus;
  reason: string;
}

export interface DocsDriftReport {
  version: string | null;
  cutAt: string | null;
  checkedAt: string;
  total: number;
  counts: Record<DocFreshnessStatus, number>;
  docs: DocFreshnessEntry[];
}

function readPackage(root: string): { version: string | null; cutAt: Date | null } {
  try {
    const file = path.join(root || REPO_ROOT, 'package.json');
    const stat = fs.statSync(file);
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown };
    return {
      version: typeof pkg.version === 'string' ? pkg.version : null,
      cutAt: stat.mtime instanceof Date ? stat.mtime : null
    };
  } catch {
    return { version: null, cutAt: null };
  }
}

function isHistorical(relPath: string): boolean {
  return HISTORICAL_PREFIXES.some((prefix) => relPath === prefix || relPath.startsWith(prefix));
}

function collectMarkdown(dir: string, acc: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (acc.length >= MAX_FILES) return;
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectMarkdown(full, acc);
    } else if (entry.name.endsWith('.md')) {
      acc.push(full);
    }
  }
}

function classify(
  relPath: string,
  stat: fs.Stats | null,
  cutAt: Date | null
): { status: DocFreshnessStatus; reason: string } {
  if (isHistorical(relPath)) {
    return { status: 'historical', reason: 'Archived record, exempt from release review.' };
  }
  if (!cutAt || !stat || !(stat.mtime instanceof Date)) {
    return { status: 'unknown', reason: 'Release cut time unavailable, so drift cannot be measured.' };
  }
  if (stat.mtime.getTime() < cutAt.getTime()) {
    return {
      status: 'review_pending',
      reason: 'Last modified before the current release was cut; not yet reviewed for this release.'
    };
  }
  return { status: 'current', reason: 'Modified during the current release cycle.' };
}

export function collectDocsDrift(options: { rootDir?: string } = {}): DocsDriftReport {
  const root = options.rootDir || REPO_ROOT;
  const pkg = readPackage(root);
  const files: string[] = [];
  const readme = path.join(root, 'README.md');
  if (fs.existsSync(readme)) files.push(readme);
  collectMarkdown(path.join(root, 'docs'), files);

  const docs: DocFreshnessEntry[] = files.slice(0, MAX_FILES).map((file) => {
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(file);
    } catch {
      stat = null;
    }
    const relPath = path.relative(root, file).split(path.sep).join('/');
    const verdict = classify(relPath, stat, pkg.cutAt);
    return {
      file: relPath,
      bytes: stat ? stat.size : null,
      modifiedAt: stat ? stat.mtime.toISOString() : null,
      status: verdict.status,
      reason: verdict.reason
    };
  });

  const counts: Record<DocFreshnessStatus, number> = {
    current: 0,
    review_pending: 0,
    historical: 0,
    unknown: 0
  };
  for (const doc of docs) counts[doc.status] += 1;

  return {
    version: pkg.version,
    cutAt: pkg.cutAt ? pkg.cutAt.toISOString() : null,
    checkedAt: new Date().toISOString(),
    total: docs.length,
    counts,
    docs
  };
}
