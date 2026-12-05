'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Resolves symlinks for a path that may not exist yet by calling realpathSync
 * on the nearest existing ancestor and re-appending the remaining segments.
 */
function realpathWithNonexistentTail(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const tail: string[] = [];
  let current = abs;

  while (true) {
    try {
      const realBase = fs.realpathSync(current);
      return tail.length > 0 ? path.join(realBase, ...tail.reverse()) : realBase;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
      const parent = path.dirname(current);
      if (parent === current) {
        return tail.length > 0 ? path.join(current, ...tail.reverse()) : current;
      }
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Pure containment check: returns true iff `target` is strictly inside `root`.
 * Handles directory names starting with `..` (e.g. `..foo`) and compares
 * case-insensitively on `win32`.
 */
function isStrictlyInsideRoot(
  root: string,
  target: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const cmpRoot = platform === 'win32' ? root.toLowerCase() : root;
  const cmpTarget = platform === 'win32' ? target.toLowerCase() : target;
  const rel = pathImpl.relative(cmpRoot, cmpTarget);
  if (!rel || rel === '..' || rel.startsWith(`..${pathImpl.sep}`) || pathImpl.isAbsolute(rel)) {
    return false;
  }
  return true;
}

interface AssertInsideTempOptions {
  tmpDir?: string;
  platform?: NodeJS.Platform;
}

/**
 * Throws if `target` is not strictly inside the canonical temp root.
 * Resolves symlinks on both sides (including nonexistent tails).
 */
function assertInsideTemp(
  label: string,
  target: string,
  options: AssertInsideTempOptions = {}
): void {
  const platform = options.platform ?? process.platform;
  const tmpRoot = realpathWithNonexistentTail(options.tmpDir ?? os.tmpdir());
  const resolved = realpathWithNonexistentTail(target);
  if (!isStrictlyInsideRoot(tmpRoot, resolved, platform)) {
    throw new Error(`${label} must stay inside ${tmpRoot}, refusing ${resolved}`);
  }
}

module.exports = {
  realpathWithNonexistentTail,
  isStrictlyInsideRoot,
  assertInsideTemp
};
