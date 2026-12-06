#!/usr/bin/env node
'use strict';

/**
 * Regression test for Phase 3 Pure TypeScript `scripts/` migration:
 *  - Verifies 0 `.js`/`.cjs`/`.mjs` files remain under `scripts/`.
 *  - Verifies `tsc -p tsconfig.scripts.json --noEmit` passes with 0 errors.
 *  - Verifies core Node 24 native `.ts` scripts execute cleanly without tsx/ts-node.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const SCRIPTS_DIR = path.join(ROOT, 'scripts');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

function collectLegacyJs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      collectLegacyJs(full, out);
    } else if (entry.isFile() && /\.(?:js|cjs|mjs)$/.test(entry.name)) {
      (out as string[]).push(path.relative(ROOT, full));
    }
  }
  return out;
}

function testZeroLegacyJsInScripts() {
  const legacy = collectLegacyJs(SCRIPTS_DIR);
  assert.deepStrictEqual(legacy, [], `Legacy JS files must not exist in scripts/: ${legacy.join(', ')}`);
  console.log('  ok   0 legacy .js/.cjs/.mjs files remain in scripts/');
}

function testScriptsTypecheck() {
  const cfgPath = path.join(ROOT, 'tsconfig.scripts.json');
  assert.ok(fs.existsSync(cfgPath), 'tsconfig.scripts.json must exist');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.strictEqual(cfg.compilerOptions.strict, true, 'tsconfig.scripts.json must set strict: true');
  assert.strictEqual(cfg.compilerOptions.erasableSyntaxOnly, true, 'tsconfig.scripts.json must set erasableSyntaxOnly: true');

  const res = spawnSync(process.execPath, [TSC, '-p', cfgPath, '--noEmit'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000
  });
  assert.strictEqual(res.status, 0, `tsc -p tsconfig.scripts.json --noEmit failed:\n${res.stdout}\n${res.stderr}`);
  console.log('  ok   tsconfig.scripts.json passes tsc --noEmit with strict + erasableSyntaxOnly');
}

function testNativeNode24ScriptExecution() {
  const okRun = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, 'check_layers.ts'), '--enforce'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000
  });
  assert.strictEqual(okRun.status, 0, `node scripts/check_layers.ts --enforce failed:\n${okRun.stderr}`);

  const badRun = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, 'check_layers.ts'), '--graph', 'nonexistent-file-xyz.json'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15000
  });
  assert.notStrictEqual(badRun.status, 0, 'check_layers.ts must fail closed on missing --graph file');
  console.log('  ok   scripts/check_layers.ts executes natively on Node 24 (happy + failing case verified)');
}

function testBuildCyberPackStandaloneCheckout() {
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-cyberpack-bare-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'packages', 'primitives', 'src'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(tmpDir, 'package.json'));
    fs.copyFileSync(
      path.join(ROOT, 'packages', 'primitives', 'package.json'),
      path.join(tmpDir, 'packages', 'primitives', 'package.json')
    );
    fs.copyFileSync(path.join(SCRIPTS_DIR, 'build_cyber_pack.ts'), path.join(tmpDir, 'scripts', 'build_cyber_pack.ts'));
    fs.copyFileSync(
      path.join(ROOT, 'packages', 'primitives', 'src', 'ustar.ts'),
      path.join(tmpDir, 'packages', 'primitives', 'src', 'ustar.ts')
    );

    const longSkillName = 'x'.repeat(110);
    const fixtureFiles: Array<[string, string]> = [
      ['skills/alpha/SKILL.md', '# alpha\n'],
      [`skills/${longSkillName}/SKILL.md`, '# long-path\n'],
      ['skills/nested/utf8-✓/guide.md', 'héllo cyberpack ✓\n']
    ];
    const sourceDir = path.join(tmpDir, 'source');
    for (const [relPath, content] of fixtureFiles) {
      const fullPath = path.join(sourceDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
    }

    const runBuild = (outName: string) =>
      spawnSync(
        process.execPath,
        [path.join(tmpDir, 'scripts', 'build_cyber_pack.ts'), '--source', sourceDir, '--out', path.join(tmpDir, outName)],
        { cwd: tmpDir, encoding: 'utf8', timeout: 60000 }
      );

    const first = runBuild('out1');
    assert.strictEqual(
      first.status,
      0,
      `standalone scripts/build_cyber_pack.ts failed without node_modules or dist:\n${first.stdout}\n${first.stderr}`
    );

    const second = runBuild('out2');
    assert.strictEqual(second.status, 0, `second standalone build failed:\n${second.stderr}`);

    const archiveName = `akatsuki-cyber-pack-${pkgVersion}.tar.zst`;
    const archive1 = fs.readFileSync(path.join(tmpDir, 'out1', archiveName));
    const archive2 = fs.readFileSync(path.join(tmpDir, 'out2', archiveName));
    assert.ok(archive1.equals(archive2), 'standalone build_cyber_pack.ts output must be deterministic across rebuilds');

    const manifest = JSON.parse(fs.readFileSync(path.join(tmpDir, 'out1', 'manifest.json'), 'utf8'));
    const actualSha = crypto.createHash('sha256').update(archive1).digest('hex');
    assert.strictEqual(manifest.version, pkgVersion);
    assert.strictEqual(manifest.sha256, actualSha);
    assert.strictEqual(manifest.size_bytes, archive1.length);
    assert.strictEqual(manifest.skill_count, 2);
    assert.strictEqual(manifest.file_count, fixtureFiles.length);

    const { readTar } = require(path.join(tmpDir, 'packages', 'primitives', 'src', 'ustar.ts'));
    const extracted: Array<{ name: string; data: Uint8Array }> = readTar(zlib.zstdDecompressSync(archive1));
    assert.strictEqual(extracted.length, fixtureFiles.length);
    for (const [relPath, content] of fixtureFiles) {
      const match = extracted.find((entry) => entry.name === relPath);
      if (!match) throw new Error(`missing tar entry for ${relPath}`);
      assert.strictEqual(Buffer.from(match.data).toString('utf8'), content);
    }

    const missingRun = spawnSync(
      process.execPath,
      [path.join(tmpDir, 'scripts', 'build_cyber_pack.ts'), '--source', path.join(tmpDir, 'missing-source'), '--out', path.join(tmpDir, 'out3')],
      { cwd: tmpDir, encoding: 'utf8', timeout: 15000 }
    );
    assert.notStrictEqual(missingRun.status, 0, 'build_cyber_pack.ts must fail closed on missing --source');
    console.log('  ok   scripts/build_cyber_pack.ts runs in a bare checkout without node_modules or dist');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  console.log('Running test_scripts_pure_ts...');
  testZeroLegacyJsInScripts();
  testScriptsTypecheck();
  testNativeNode24ScriptExecution();
  testBuildCyberPackStandaloneCheckout();
  console.log('\nAll test_scripts_pure_ts checks passed!');
}

main();
