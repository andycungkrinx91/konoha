/**
 * bin/lib/mirror_prune.ts — delete files a newer package no longer ships from a
 * synced runtime mirror (`~/.konoha/dist`, `~/.konoha/packages/*`, templates).
 *
 * Split out of `upgrade_verify.ts` to keep that file under the 700-line ceiling;
 * the behaviour is unchanged.
 */

const fs = require('fs');
const path = require('path');

const { fileExists, rmSyncWithRetry } = require('./prompt') as typeof import('./prompt.js');
const { swallow } = require('@konoha/kernel');

export type PruneMirrorOptions = import('./prompt.js').WinFsRetryOptions & {
  skipRelPaths?: ReadonlySet<string>;
};

function pruneMissingDirEntries(
  srcDir: string,
  destDir: string,
  root: string,
  options?: PruneMirrorOptions,
  relPrefix: string = ''
): number {
  let removed = 0;
  let entries: Array<{ name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }>;
  try {
    entries = fs.readdirSync(destDir, { withFileTypes: true });
  } catch (err) {
    swallow(err, 'mirror_prune#pruneMissingDirEntries:readdir');
    return 0;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'tmp') continue;
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (options?.skipRelPaths?.has(relPath)) continue;
    const destItem = path.join(destDir, entry.name);
    const srcItem = path.join(srcDir, entry.name);
    if (!fs.existsSync(srcItem)) {
      rmSyncWithRetry(destItem, { recursive: true, force: true }, options);
      removed += 1;
      continue;
    }
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      removed += pruneMissingDirEntries(srcItem, destItem, root, options, relPath);
    }
  }
  if (path.resolve(destDir) !== path.resolve(root)) {
    try {
      if (fs.readdirSync(destDir).length === 0) {
        rmSyncWithRetry(destDir, { recursive: true, force: true }, options);
      }
    } catch (err) {
      swallow(err, 'mirror_prune#pruneEmptyDir');
    }
  }
  return removed;
}

/**
 * Remove stale files or directories inside a synced runtime mirror (`~/.konoha/src`
 * or `~/.konoha/dist`) that were deleted in the newer source package.
 */
function pruneRemovedMirrorFiles(
  srcDir: string,
  destDir: string,
  options?: PruneMirrorOptions
): number {
  if (!fileExists(srcDir) || !fileExists(destDir)) return 0;
  if (path.resolve(srcDir) === path.resolve(destDir)) return 0;
  return pruneMissingDirEntries(srcDir, destDir, destDir, options);
}

/**
 * Remove stale dist/package.json or dist/src leftovers in a synced runtime dir
 * when the packed source package omits dev-only symlinks.
 */
function pruneStaleDistArtifacts(
  srcDist: string,
  destDist: string,
  retryOpts?: import('./prompt.js').WinFsRetryOptions
): void {
  for (const rel of ['package.json', 'mcp_tool_manifest.json']) {
    if (!fileExists(path.join(srcDist, rel))) {
      try { rmSyncWithRetry(path.join(destDist, rel), { force: true }, retryOpts); } catch (err) { swallow(err, `mirror_prune#pruneStaleDistArtifacts:${rel}`); }
    }
  }
  if (!fileExists(path.join(srcDist, 'src'))) {
    try { rmSyncWithRetry(path.join(destDist, 'src'), { recursive: true, force: true }, retryOpts); } catch (err) { swallow(err, 'mirror_prune#pruneStaleDistArtifacts:src'); }
  }
}

export interface RuntimeSyncParityResult {
  ok: boolean;
  checked: number;
  mismatches: string[];
}

function collectParityDirs(sourceRoot: string): string[] {
  const dirs = ['dist/src', 'dist/bin'];
  for (const group of ['packages', 'apps']) {
    const groupDir = path.join(sourceRoot, group);
    if (!fileExists(groupDir)) continue;
    let entries: Array<{ name: string; isDirectory: () => boolean }>;
    try {
      entries = fs.readdirSync(groupDir, { withFileTypes: true });
    } catch (err) {
      swallow(err, `mirror_prune#collectParityDirs:${group}`);
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (group === 'apps' && entry.name === 'web') continue;
      const pkgRel = `${group}/${entry.name}`;
      if (group === 'apps' && !fileExists(path.join(sourceRoot, pkgRel, 'package.json'))) continue;
      if (fileExists(path.join(sourceRoot, pkgRel, 'dist'))) {
        dirs.push(`${pkgRel}/dist`);
      }
    }
  }
  return dirs;
}

function walkParityFiles(
  srcDir: string,
  destDir: string,
  relBase: string,
  mismatches: string[],
  state: { checked: number },
  skipSrcManifest: boolean
): void {
  let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean; isSymbolicLink: () => boolean }>;
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true });
  } catch (err) {
    swallow(err, 'mirror_prune#walkParityFiles:readdir');
    mismatches.push(`${relBase} (unreadable)`);
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'tmp') continue;
    const relPath = `${relBase}/${entry.name}`;
    if (skipSrcManifest && relPath === 'dist/src/mcp_tool_manifest.json') continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      walkParityFiles(srcPath, destPath, relPath, mismatches, state, skipSrcManifest);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith('.js') && !entry.name.endsWith('.json')) continue;
    state.checked += 1;
    try {
      if (!fileExists(destPath)) {
        mismatches.push(`${relPath} (missing)`);
        continue;
      }
      const srcBuf = fs.readFileSync(srcPath);
      const destBuf = fs.readFileSync(destPath);
      if (!srcBuf.equals(destBuf)) {
        mismatches.push(`${relPath} (outdated)`);
      }
    } catch (err) {
      swallow(err, 'mirror_prune#walkParityFiles:compare');
      mismatches.push(`${relPath} (unreadable)`);
    }
  }
}

/**
 * Verify that every `.js`/`.json` file under `dist/src`, `dist/bin`, and
 * workspace `packages/*\/dist` (plus `apps/*\/dist`) in `sourceRoot` exists in
 * `destDir` with identical bytes (`Buffer.equals`).
 */
function verifyRuntimeSyncParity(sourceRoot: string, destDir: string): RuntimeSyncParityResult {
  if (!sourceRoot || !fileExists(sourceRoot)) {
    return { ok: false, checked: 0, mismatches: [`sourceRoot missing: ${sourceRoot}`] };
  }
  if (!destDir || !fileExists(destDir)) {
    return { ok: false, checked: 0, mismatches: [`destDir missing: ${destDir}`] };
  }
  if (path.resolve(sourceRoot) === path.resolve(destDir)) {
    return { ok: true, checked: 0, mismatches: [] };
  }
  const mismatches: string[] = [];
  const state = { checked: 0 };
  const srcManifest = path.join(sourceRoot, 'src', 'mcp_tool_manifest.json');
  const hasSrcManifest = fileExists(srcManifest);
  for (const relDir of collectParityDirs(sourceRoot)) {
    const srcSub = path.join(sourceRoot, ...relDir.split('/'));
    if (!fileExists(srcSub)) continue;
    const destSub = path.join(destDir, ...relDir.split('/'));
    walkParityFiles(srcSub, destSub, relDir, mismatches, state, hasSrcManifest);
  }
  if (hasSrcManifest) {
    state.checked += 1;
    const destManifest = path.join(destDir, 'dist', 'src', 'mcp_tool_manifest.json');
    try {
      if (!fileExists(destManifest)) {
        mismatches.push('dist/src/mcp_tool_manifest.json (missing)');
      } else if (!fs.readFileSync(srcManifest).equals(fs.readFileSync(destManifest))) {
        mismatches.push('dist/src/mcp_tool_manifest.json (outdated)');
      }
    } catch (err) {
      swallow(err, 'mirror_prune#verifyRuntimeSyncParity:manifest');
      mismatches.push('dist/src/mcp_tool_manifest.json (unreadable)');
    }
  }
  return { ok: mismatches.length === 0, checked: state.checked, mismatches };
}

export { pruneRemovedMirrorFiles, pruneStaleDistArtifacts, verifyRuntimeSyncParity };
