#!/usr/bin/env node
'use strict';

/**
 * Link `@konoha/*` workspace packages into `node_modules/@konoha` and compile
 * every TypeScript workspace package/app in ADR-0001 topological order before
 * root `tsc -p tsconfig.build.json` runs.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { cleanupPackBridge } = require('./pack_v25_bridge.ts');

const ROOT = path.resolve(__dirname, '..');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

const WORKSPACE_LINKS = [
  ['@konoha/contracts', path.join(ROOT, 'packages', 'contracts')],
  ['@konoha/primitives', path.join(ROOT, 'packages', 'primitives')],
  ['@konoha/motion', path.join(ROOT, 'packages', 'motion')],
  ['@konoha/kernel', path.join(ROOT, 'packages', 'kernel')],
  ['@konoha/domain', path.join(ROOT, 'packages', 'domain')],
  ['@konoha/adapters', path.join(ROOT, 'packages', 'adapters')],
  ['@konoha/cli', path.join(ROOT, 'apps', 'cli')],
  ['@konoha/mcp-server', path.join(ROOT, 'apps', 'mcp-server')]
];

const TOPOLOGICAL_BUILD_ORDER = [
  'packages/contracts',
  'packages/primitives',
  'packages/motion',
  'packages/kernel',
  'packages/domain',
  'packages/adapters',
  'apps/cli',
  'apps/mcp-server'
];

function isLinkMatchingTarget(linkPath, targetDir) {
  try {
    const existing = fs.lstatSync(linkPath);
    if (!existing.isSymbolicLink()) {
      fs.rmSync(linkPath, { recursive: true, force: true });
      return false;
    }
    if (fs.realpathSync(linkPath) === fs.realpathSync(targetDir)) return true;
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ENOENT') return false;
  }
  fs.rmSync(linkPath, { recursive: true, force: true });
  return false;
}

function ensureWorkspaceLink(linkPath, targetDir, linkType) {
  if (!fs.existsSync(targetDir) || isLinkMatchingTarget(linkPath, targetDir)) return;
  const targetArg = process.platform === 'win32'
    ? targetDir
    : path.relative(path.dirname(linkPath), targetDir);
  fs.symlinkSync(targetArg, linkPath, linkType);
}

function linkWorkspacePackages() {
  const scopeDir = path.join(ROOT, 'node_modules', '@konoha');
  fs.mkdirSync(scopeDir, { recursive: true });
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  for (const [pkgName, targetDir] of WORKSPACE_LINKS) {
    const shortName = pkgName.split('/')[1];
    ensureWorkspaceLink(path.join(scopeDir, shortName), targetDir, linkType);
  }
}

function buildWorkspaces() {
  if (!fs.existsSync(TSC)) {
    throw new Error(`TypeScript compiler missing at ${TSC}`);
  }
  let builtCount = 0;
  for (const relDir of TOPOLOGICAL_BUILD_ORDER) {
    const absDir = path.join(ROOT, relDir);
    const buildConfig = path.join(absDir, 'tsconfig.build.json');
    if (!fs.existsSync(buildConfig)) {
      const contractsEntry = path.join(absDir, 'src', 'index.ts');
      if (!fs.existsSync(contractsEntry)) {
        throw new Error(`Workspace package ${relDir} is missing src/index.ts`);
      }
      continue;
    }
    const res = spawnSync(process.execPath, [TSC, '-p', buildConfig], {
      cwd: absDir,
      encoding: 'utf8'
    });
    if (res.status !== 0) {
      const detail = `${res.stdout || ''}${res.stderr || ''}`.trim();
      throw new Error(`Failed building ${relDir} (${buildConfig}):\n${detail}`);
    }
    builtCount += 1;
  }
  console.log(`workspace build ready (${WORKSPACE_LINKS.length} linked, ${builtCount} compiled in topological order)`);
}

function pruneStaleDistDir(distDir: string, srcDir: string): number {
  if (!fs.existsSync(distDir)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(distDir, { withFileTypes: true })) {
    const distPath = path.join(distDir, entry.name);
    const srcSub = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      removed += pruneStaleDistDir(distPath, srcSub);
      try {
        if (fs.readdirSync(distPath).length === 0) fs.rmdirSync(distPath);
      } catch {
        // non-empty or concurrent directory cleanup
      }
      continue;
    }
    const suffixMatch = entry.name.match(/\.(js\.map|d\.ts\.map|d\.ts|js)$/);
    if (!suffixMatch) continue;
    const stem = entry.name.slice(0, -suffixMatch[0].length);
    if (!fs.existsSync(path.join(srcDir, `${stem}.ts`)) && !fs.existsSync(path.join(srcDir, `${stem}.d.ts`))) {
      fs.rmSync(distPath, { force: true });
      removed += 1;
    }
  }
  return removed;
}

function pruneStaleDistOutputs(rootDir = ROOT): number {
  let removed = 0;
  for (const [distSub, srcSub] of [['dist/src', 'src'], ['dist/bin', 'bin']] as const) {
    const absSrc = path.join(rootDir, srcSub);
    if (fs.existsSync(absSrc)) {
      removed += pruneStaleDistDir(path.join(rootDir, distSub), absSrc);
    }
  }
  return removed;
}

function main() {
  cleanupPackBridge(ROOT);
  pruneStaleDistOutputs(ROOT);
  linkWorkspacePackages();
  if (process.argv.includes('--link-only')) return;
  buildWorkspaces();
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error && err.stack ? err.stack : err);
    process.exit(1);
  }
}

module.exports = {
  WORKSPACE_LINKS,
  TOPOLOGICAL_BUILD_ORDER,
  linkWorkspacePackages,
  buildWorkspaces,
  pruneStaleDistDir,
  pruneStaleDistOutputs
};
