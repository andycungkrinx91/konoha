/**
 * Local Artifact Leak Scanner (@konoha/kernel).
 *
 * Walks Konoha task/session artifacts (or an operator-specified path) using the
 * shared deterministic sanitizer and emits metadata-only findings with keyed
 * HMAC-SHA256 fingerprints — never raw secret values.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  getLeakFingerprintKey,
  listSessionLeakLatches,
  resolveKonohaTmpRoot,
  resolveLeakLatchDir,
  sanitizeResult,
  type SessionLeakLatchRecord
} from './leak_latch.js';

export interface ArtifactLeakFinding {
  file: string;
  type: string;
  count: number;
  timestamp: string;
  fingerprint: string;
}

export interface LeakScanOptions {
  targetPath?: string;
  latchDir?: string;
  fingerprintKey?: string;
  maskPii?: boolean;
  maxFileBytes?: number;
  maxFiles?: number;
}

export interface LeakScanReport {
  ok: boolean;
  scannedPath: string;
  filesScanned: number;
  filesSkipped: number;
  filesWithFindings: number;
  totalHits: number;
  findings: ArtifactLeakFinding[];
  activeLatches: SessionLeakLatchRecord[];
  scannedAt: string;
}

const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FILES = 5_000;

const SKIP_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  'leak_latches',
  '.cache',
  'dist',
  'build'
]);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff',
  '.pdf', '.docx', '.xlsx', '.pptx', '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar',
  '.db', '.db-wal', '.db-shm', '.sqlite', '.sqlite3', '.wasm', '.onnx', '.bin',
  '.exe', '.dll', '.so', '.dylib', '.node', '.mp3', '.mp4', '.wav', '.webm', '.glb', '.gltf'
]);

function isLikelyBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function collectCandidateFiles(
  rootPath: string,
  excludedDir: string,
  maxFiles: number
): { files: string[]; skipped: number } {
  const files: string[] = [];
  let skipped = 0;
  if (!fs.existsSync(rootPath)) return { files, skipped };

  const rootStat = fs.lstatSync(rootPath);
  if (rootStat.isSymbolicLink()) return { files, skipped: 1 };
  if (rootStat.isFile()) return { files: [rootPath], skipped: 0 };
  if (!rootStat.isDirectory()) return { files, skipped: 0 };

  const stack: string[] = [rootPath];
  const resolvedExcluded = path.resolve(excludedDir);

  while (stack.length > 0 && files.length < maxFiles) {
    const currentDir = stack.pop();
    if (!currentDir) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      skipped += 1;
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(entry.name)) continue;
        if (path.resolve(fullPath) === resolvedExcluded) continue;
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name === '.fingerprint_key') continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) {
        skipped += 1;
        continue;
      }
      files.push(fullPath);
    }
  }

  return { files, skipped };
}

function scanSingleFile(
  filePath: string,
  scannedRoot: string,
  opts: { fingerprintKey: string; maskPii: boolean; maxFileBytes: number; timestamp: string }
): { skipped: boolean; findings: ArtifactLeakFinding[]; hits: number } {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return { skipped: true, findings: [], hits: 0 };
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0 || stat.size > opts.maxFileBytes) {
    return { skipped: stat.size > opts.maxFileBytes, findings: [], hits: 0 };
  }

  let buf: Buffer;
  try {
    buf = fs.readFileSync(filePath);
  } catch {
    return { skipped: true, findings: [], hits: 0 };
  }
  if (isLikelyBinaryBuffer(buf)) {
    return { skipped: true, findings: [], hits: 0 };
  }

  const text = buf.toString('utf8');
  const outcome = sanitizeResult(text, {
    fingerprintKey: opts.fingerprintKey,
    maskPii: opts.maskPii,
    timestamp: opts.timestamp
  });

  if (!outcome.redacted || outcome.findings.length === 0) {
    return { skipped: false, findings: [], hits: 0 };
  }

  const relFile = scannedRoot === filePath ? path.basename(filePath) : path.relative(scannedRoot, filePath);
  const findings: ArtifactLeakFinding[] = outcome.findings.map((f) => ({
    file: relFile.split(path.sep).join('/'),
    type: f.type,
    count: f.count,
    timestamp: f.timestamp,
    fingerprint: f.fingerprint
  }));
  return { skipped: false, findings, hits: outcome.totalHits };
}

/**
 * Scan local Konoha session/task artifacts (or a target directory/file) for leaked secrets.
 * Emits only metadata `{ file, type, count, timestamp, fingerprint }` — zero raw secret values.
 */
export function scanArtifactsForLeaks(options: LeakScanOptions = {}): LeakScanReport {
  const scannedAt = new Date().toISOString();
  const scannedPath = path.resolve(options.targetPath?.trim() || resolveKonohaTmpRoot());
  const latchDir = resolveLeakLatchDir({ latchDir: options.latchDir });
  const fingerprintKey = options.fingerprintKey || getLeakFingerprintKey({ latchDir });
  const maxFileBytes = typeof options.maxFileBytes === 'number' && options.maxFileBytes > 0
    ? options.maxFileBytes
    : DEFAULT_MAX_FILE_BYTES;
  const maxFiles = typeof options.maxFiles === 'number' && options.maxFiles > 0
    ? options.maxFiles
    : DEFAULT_MAX_FILES;
  const maskPii = options.maskPii === true;

  const { files, skipped: walkSkipped } = collectCandidateFiles(scannedPath, latchDir, maxFiles);
  const findings: ArtifactLeakFinding[] = [];
  let filesScanned = 0;
  let filesSkipped = walkSkipped;
  let filesWithFindings = 0;
  let totalHits = 0;

  for (const filePath of files) {
    const res = scanSingleFile(filePath, scannedPath, {
      fingerprintKey,
      maskPii,
      maxFileBytes,
      timestamp: scannedAt
    });
    if (res.skipped) {
      filesSkipped += 1;
      continue;
    }
    filesScanned += 1;
    if (res.findings.length > 0) {
      filesWithFindings += 1;
      totalHits += res.hits;
      findings.push(...res.findings);
    }
  }

  const activeLatches = listSessionLeakLatches({ latchDir });
  return {
    ok: findings.length === 0,
    scannedPath,
    filesScanned,
    filesSkipped,
    filesWithFindings,
    totalHits,
    findings,
    activeLatches,
    scannedAt
  };
}
