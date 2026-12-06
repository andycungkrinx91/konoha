/**
 * Fail the build when compiled `dist/bin` output would not start from the deployed
 * tree: a require that escapes `dist/` breaks every CLI command in `~/.konoha`.
 */

interface RuntimeGuard {
  findEscapingRuntimeRequires: (distDir: string) => Array<{ file: string; specifier: string }>;
}

const path = require('node:path') as typeof import('node:path');
const root = path.resolve(__dirname, '..');
const guard = require(path.join(root, 'dist', 'bin', 'lib', 'upgrade_verify.js')) as RuntimeGuard;
const offenders = guard.findEscapingRuntimeRequires(path.join(root, 'dist'));

if (offenders.length > 0) {
  for (const entry of offenders.slice(0, 20)) {
    console.error(`[runtime-bundle] dist/bin/${entry.file} requires ${entry.specifier}, which escapes dist/`);
  }
  console.error(`[runtime-bundle] ${offenders.length} compiled bin file(s) cannot resolve from the deployed tree.`);
  process.exit(1);
}

console.log('[runtime-bundle] dist/bin requires stay inside dist/');
