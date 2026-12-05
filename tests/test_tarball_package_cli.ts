#!/usr/bin/env node
'use strict';

/**
 * Verifies that packed npm/pnpm Konoha installations work without dev-only
 * `dist/src` or `dist/package.json` symlinks, handle stale `dist/package.json`
 * entries cleanly, and discover pnpm v11+ hashed global node_modules roots.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function copyTreeFiltered(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      copyTreeFiltered(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function collectJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) (out as string[]).push(full);
  }
  return out;
}

function testUnpackedTarballCliRunsWithoutSymlinks() {
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-tarball-stage-'));
  const pkgRoot = path.join(stage, 'package');
  const isoHome = path.join(stage, 'home');
  const outsideCwd = path.join(stage, 'cwd');

  try {
    fs.mkdirSync(pkgRoot, { recursive: true });
    fs.mkdirSync(isoHome, { recursive: true });
    fs.mkdirSync(outsideCwd, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(pkgRoot, 'package.json'));
    copyTreeFiltered(path.join(ROOT, 'bin'), path.join(pkgRoot, 'bin'));
    copyTreeFiltered(path.join(ROOT, 'src'), path.join(pkgRoot, 'src'));
    copyTreeFiltered(path.join(ROOT, 'dist'), path.join(pkgRoot, 'dist'));
    for (const ws of ['packages/contracts', 'packages/primitives', 'packages/motion', 'packages/kernel', 'packages/domain', 'packages/adapters', 'apps/cli', 'apps/mcp-server']) {
      if (fs.existsSync(path.join(ROOT, ws))) {
        copyTreeFiltered(path.join(ROOT, ws), path.join(pkgRoot, ws));
      }
    }

    // Ensure dev symlinks inside dist/ are absent, matching npm/pnpm pack behavior.
    assert.strictEqual(fs.existsSync(path.join(pkgRoot, 'dist', 'src')), true, 'staged tarball must include compiled dist/src');
    assert.strictEqual(fs.existsSync(path.join(pkgRoot, 'dist', 'package.json')), false, 'staged tarball must omit dist/package.json');

    // Every compiled file under dist/bin/ must resolve relative src/ & package.json requires on disk.
    const distBinFiles = collectJsFiles(path.join(pkgRoot, 'dist', 'bin'));
    assert.ok(distBinFiles.length > 0, 'dist/bin must contain compiled JS files');
    const relRe = /require(?:\.resolve)?\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    for (const file of distBinFiles) {
      const stripped = fs.readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
      relRe.lastIndex = 0;
      let match;
      while ((match = relRe.exec(stripped)) !== null) {
        const spec = match[1];
        if (!/(?:^|\/)(?:src(?:\/|$)|package\.json$)/.test(spec)) continue;
        assert.doesNotThrow(
          () => require.resolve(spec, { paths: [path.dirname(file)] }),
          `Unresolved require "${spec}" in packed ${path.relative(pkgRoot, file)}`
        );
      }
    }

    // Stale leftover dist/package.json must never shadow root package.json.
    fs.writeFileSync(path.join(pkgRoot, 'dist', 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '0.0.1-stale' }));

    const res = spawnSync(process.execPath, [path.join(pkgRoot, 'dist', 'bin', 'cli.js'), '--version'], {
      cwd: outsideCwd,
      env: {
        ...process.env,
        HOME: isoHome,
        USERPROFILE: isoHome,
        KONOHA_HOME: path.join(isoHome, '.konoha')
      },
      encoding: 'utf8',
      timeout: 30000
    });
    assert.strictEqual(
      res.status,
      0,
      `Packed CLI exited ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
    const out = `${res.stdout}${res.stderr}`;
    assert.match(
      out,
      new RegExp(`Current Version:\\s*${pkgJson.version.replace(/\./g, '\\.')}`),
      `Expected Current Version ${pkgJson.version}, got:\n${out}`
    );
    console.log(`  ok   unpacked tarball CLI --version succeeded (v${pkgJson.version}) without dist/src or dist/package.json`);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function testPnpmHashedGlobalRootDiscovery() {
  const { expandGlobalPackageRoots } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify'));
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-pnpm-roots-'));
  try {
    const pnpmGlobalRoot = path.join(stage, 'global', 'v11');
    const hashedNodeModules = path.join(pnpmGlobalRoot, '1caabf-hash-0', 'node_modules');
    const pkgDir = path.join(hashedNodeModules, 'konoha-mcp');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.26' }));

    const expanded = expandGlobalPackageRoots([pnpmGlobalRoot]);
    assert.ok(expanded.includes(pnpmGlobalRoot), 'original root must remain in candidate list');
    assert.ok(expanded.includes(hashedNodeModules), 'pnpm v11 hash node_modules directory must be discovered');
    console.log('  ok   expandGlobalPackageRoots discovers pnpm v11+ hashed node_modules directories');
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function testStaleDistManifestAndLegacyClientCleanup() {
  const { pruneStaleDistArtifacts, pruneRemovedMirrorFiles } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify'));
  const { mergeMcpServersBlock } = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'common'));
  const ompManager = require(path.join(ROOT, 'dist', 'src', 'omp_manager'));
  const antigravityManager = require(path.join(ROOT, 'dist', 'src', 'antigravity_manager'));

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-manifest-cleanup-'));
  try {
    const srcMirror = path.join(stage, 'src_mirror');
    const destMirror = path.join(stage, 'dest_mirror');
    fs.mkdirSync(path.join(srcMirror, 'mcp'), { recursive: true });
    fs.mkdirSync(path.join(destMirror, 'mcp'), { recursive: true });
    fs.mkdirSync(path.join(destMirror, 'bridge', 'sidecar'), { recursive: true });
    fs.writeFileSync(path.join(srcMirror, 'mcp', 'keep.js'), 'module.exports = {};');
    fs.writeFileSync(path.join(destMirror, 'mcp', 'keep.js'), 'module.exports = {};');
    fs.writeFileSync(path.join(destMirror, 'bridge', 'sidecar', 'rpc_http1.js'), 'require("../../../dist/bridge/sidecar/rpc_http1");');
    const removedCount = pruneRemovedMirrorFiles(srcMirror, destMirror);
    assert.ok(removedCount >= 1, 'pruneRemovedMirrorFiles must remove deleted mirror files');
    assert.strictEqual(fs.existsSync(path.join(destMirror, 'bridge', 'sidecar', 'rpc_http1.js')), false, 'obsolete mirror file must be pruned');
    assert.strictEqual(fs.existsSync(path.join(destMirror, 'mcp', 'keep.js')), true, 'active mirror file must be preserved');

    const srcDist = path.join(stage, 'src_dist');
    const destDist = path.join(stage, 'dest_dist');
    fs.mkdirSync(srcDist, { recursive: true });
    fs.mkdirSync(destDist, { recursive: true });
    fs.writeFileSync(path.join(destDist, 'package.json'), '{}');
    fs.writeFileSync(path.join(destDist, 'mcp_tool_manifest.json'), '{}');
    pruneStaleDistArtifacts(srcDist, destDist);
    assert.strictEqual(fs.existsSync(path.join(destDist, 'package.json')), false, 'stale dist/package.json must be pruned');
    assert.strictEqual(fs.existsSync(path.join(destDist, 'mcp_tool_manifest.json')), false, 'stale dist/mcp_tool_manifest.json must be pruned');

    // Compiled dist/src/mcp/manifest.js must load src/mcp_tool_manifest.json (58) over a stale dist/mcp_tool_manifest.json.
    const pkgDir = path.join(stage, 'pkg');
    fs.mkdirSync(path.join(pkgDir, 'dist', 'src', 'mcp'), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, 'src'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'dist', 'src', 'mcp', 'manifest.js'), path.join(pkgDir, 'dist', 'src', 'mcp', 'manifest.js'));
    fs.copyFileSync(path.join(ROOT, 'src', 'mcp_tool_manifest.json'), path.join(pkgDir, 'src', 'mcp_tool_manifest.json'));
    fs.writeFileSync(path.join(pkgDir, 'dist', 'mcp_tool_manifest.json'), JSON.stringify({ protocol_versions: ['2024-11-05'], tools: [{ name: 'stale_tool' }] }));
    const loaded = require(path.join(pkgDir, 'dist', 'src', 'mcp', 'manifest.js')).loadManifest();
    assert.strictEqual(loaded.tools.length, 58, `expected 58 tools ignoring stale dist/mcp_tool_manifest.json, got ${loaded.tools.length}`);

    // Claude / Command Code / OMP merge must drop legacy 'semble' server entries.
    const target = { semble: { command: 'uvx' }, other: { command: 'custom' } };
    mergeMcpServersBlock(target, { konoha: { command: 'node' } });
    assert.strictEqual(target.semble, undefined, 'mergeMcpServersBlock must remove retired semble server');
    assert.ok(target.other && (target as Record<string, unknown>).konoha, 'unrelated servers must remain preserved');

    const ompCfg = path.join(stage, 'omp.json');
    fs.writeFileSync(ompCfg, JSON.stringify({ mcpServers: { semble: { command: 'uvx' }, custom: { command: 'x' } } }));
    assert.strictEqual(ompManager.registerOmpMcp({ configPath: ompCfg, silent: true }).ok, true);
    const parsedOmp = JSON.parse(fs.readFileSync(ompCfg, 'utf8'));
    assert.strictEqual(parsedOmp.mcpServers.semble, undefined, 'registerOmpMcp must remove retired semble server');
    assert.ok(parsedOmp.mcpServers.custom, 'OMP user servers must remain preserved');

    // Antigravity schema deployment must remove deprecated schema files.
    const agHome = path.join(stage, 'aghome');
    const schemaDir = path.join(agHome, '.gemini', 'antigravity-cli', 'mcp', 'konoha');
    fs.mkdirSync(schemaDir, { recursive: true });
    fs.writeFileSync(path.join(schemaDir, 'find_skills.json'), '{}');
    fs.writeFileSync(path.join(schemaDir, 'build_with_image_design.json'), '{}');
    antigravityManager.ensureAntigravityMcpSchemas({ home: agHome });
    assert.strictEqual(fs.existsSync(path.join(schemaDir, 'find_skills.json')), false, 'find_skills.json must be pruned');
    assert.strictEqual(fs.existsSync(path.join(schemaDir, 'build_with_image_design.json')), false, 'build_with_image_design.json must be pruned');
    console.log('  ok   stale dist manifest & legacy client cleanup verified');
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

testUnpackedTarballCliRunsWithoutSymlinks();
testPnpmHashedGlobalRootDiscovery();
testStaleDistManifestAndLegacyClientCleanup();
console.log('PASS test_tarball_package_cli');
