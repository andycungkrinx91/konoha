/**
 * bin/lib/mirror_prune.ts — delete files a newer package no longer ships from a
 * synced runtime mirror (`~/.konoha/dist`, `~/.konoha/packages/*`, templates).
 *
 * Split out of `upgrade_verify.ts` to keep that file under the 700-line ceiling;
 * the behaviour is unchanged.
 */

const fs = require('fs');
const path = require('path');

const { fileExists } = require('./prompt');
const { swallow } = require('@konoha/kernel');

function pruneMissingDirEntries(srcDir: string, destDir: string, root: string): number {
  let removed = 0;
  let entries: Array<{ name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }>;
  try {
    entries = fs.readdirSync(destDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'tmp') continue;
    const destItem = path.join(destDir, entry.name);
    const srcItem = path.join(srcDir, entry.name);
    if (!fs.existsSync(srcItem)) {
      fs.rmSync(destItem, { recursive: true, force: true });
      removed += 1;
      continue;
    }
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      removed += pruneMissingDirEntries(srcItem, destItem, root);
    }
  }
  if (path.resolve(destDir) !== path.resolve(root)) {
    try {
      if (fs.readdirSync(destDir).length === 0) fs.rmdirSync(destDir);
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
function pruneRemovedMirrorFiles(srcDir: string, destDir: string): number {
  if (!fileExists(srcDir) || !fileExists(destDir)) return 0;
  if (path.resolve(srcDir) === path.resolve(destDir)) return 0;
  return pruneMissingDirEntries(srcDir, destDir, destDir);
}

/**
 * Remove stale dist/package.json or dist/src leftovers in a synced runtime dir
 * when the packed source package omits dev-only symlinks.
 */
function pruneStaleDistArtifacts(srcDist: string, destDist: string): void {
  for (const rel of ['package.json', 'mcp_tool_manifest.json']) {
    if (!fileExists(path.join(srcDist, rel))) {
      try { fs.rmSync(path.join(destDist, rel), { force: true }); } catch { /* best-effort */ }
    }
  }
  if (!fileExists(path.join(srcDist, 'src'))) {
    try { fs.rmSync(path.join(destDist, 'src'), { recursive: true, force: true }); } catch { /* best-effort */ }
  }
}

export { pruneRemovedMirrorFiles, pruneStaleDistArtifacts };
