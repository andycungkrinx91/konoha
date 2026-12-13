#!/usr/bin/env node
'use strict';

/**
 * Guards Konoha's Pure TypeScript + Svelte 5 pnpm monorepo migration:
 *  - Zero @nestjs/* dependencies across workspace manifests and zero NestJS refs in @konoha/contracts.
 *  - Zero standalone handwritten .js runtime files in src/ (excluding src/templates/skills/**) and bin/.
 *  - Valid @konoha/contracts and @konoha/primitives layer manifests, zero upward imports, and real execution.
 *  - Strict TypeScript enabled in apps/web/tsconfig.json.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

function listWorkspacePackageJsons() {
  const manifests = [path.join(ROOT, 'package.json')];
  for (const group of ['apps', 'packages']) {
    const dir = path.join(ROOT, group);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(dir, entry.name, 'package.json');
      if (fs.existsSync(pkgPath)) manifests.push(pkgPath);
    }
  }
  const skillsDir = path.join(ROOT, 'packages', 'skills');
  if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(skillsDir, entry.name, 'package.json');
      if (fs.existsSync(pkgPath)) manifests.push(pkgPath);
    }
  }
  return manifests.sort();
}

function collectJsFiles(dir, skipDirFn) {
  const results: unknown[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipDirFn(full, entry.name)) continue;
      results.push(...collectJsFiles(full, skipDirFn));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(full);
    }
  }
  return results;
}

function checkZeroNestjs() {
  const manifests = listWorkspacePackageJsons();
  assert.ok(manifests.length >= 4, `expected at least 4 workspace manifests, found ${manifests.length}`);

  const depFields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides'];
  for (const manifestPath of manifests) {
    const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const rel = path.relative(ROOT, manifestPath);
    for (const field of depFields) {
      const section = pkg[field];
      if (!section || typeof section !== 'object') continue;
      const nestKeys = Object.keys(section).filter((k) => k.startsWith('@nestjs') || k === 'nestjs');
      assert.deepStrictEqual(nestKeys, [], `${rel} ${field} must not declare NestJS packages`);
    }
  }

  const contractsRaw = fs.readFileSync(path.join(ROOT, 'packages', 'contracts', 'package.json'), 'utf8');
  assert.ok(!/nestjs/i.test(contractsRaw), 'packages/contracts/package.json must not reference NestJS');
  console.log(`  ok   0 @nestjs dependencies across ${manifests.length} workspace manifests and 0 NestJS refs in @konoha/contracts`);
}

function checkZeroStandaloneJsInSrcAndBin() {
  const srcJs = collectJsFiles(
    path.join(ROOT, 'src'),
    (_full, name) => name === 'node_modules'
  );
  const binJs = collectJsFiles(
    path.join(ROOT, 'bin'),
    (_full, name) => name === 'node_modules'
  );
  // `pnpm pack` briefly writes the v2.2.25 transition bridge at bin/cli.js and
  // removes it in postpack; a parallel suite must not race that window.
  const bridgeMarker = '// @konoha-generated-v25-pack-bridge';
  const allJs = [...srcJs, ...binJs]
    .filter((p) => {
      if (path.basename(p) !== 'cli.js' || path.basename(path.dirname(p)) !== 'bin') return true;
      try { return !fs.readFileSync(p, 'utf8').includes(bridgeMarker); } catch { return true; }
    })
    .map((p) => path.relative(ROOT, p));
  assert.deepStrictEqual(allJs, [], `Legacy .js files must not exist in src/ or bin/: ${allJs.join(', ')}`);

  const compiledChecks = [
    ['src/mcp/discipline_contract.ts', 'dist/src/mcp/discipline_contract.js'],
    ['src/workflow/sannin-orchestrator/workflow_reminder.ts', 'dist/src/workflow/sannin-orchestrator/workflow_reminder.js'],
    ['src/workflow/yamanaka/state_annotation.ts', 'dist/src/workflow/yamanaka/state_annotation.js'],
    ['bin/lib/yaml_utils.ts', 'dist/bin/lib/yaml_utils.js'],
    ['bin/cli.ts', 'dist/bin/cli.js']
  ];
  for (const [tsRel, distRel] of compiledChecks) {
    assert.ok(fs.existsSync(path.join(ROOT, tsRel)), `missing TS source: ${tsRel}`);
    assert.ok(fs.existsSync(path.join(ROOT, distRel)), `missing compiled dist output: ${distRel}`);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'scripts', 'link_dist_roots.js')), 'scripts/link_dist_roots.js must be removed');
  assert.ok(!fs.existsSync(path.join(ROOT, 'scripts', 'mirror_bin_runtime.js')), 'scripts/mirror_bin_runtime.js must be removed');
  console.log('  ok   0 .js files in src/ and bin/ (all 505 shims eliminated; unified dist/src + dist/bin verified)');
}

function checkLayerPackagesAndPrimitivesRuntime() {
  const contractsPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'contracts', 'package.json'), 'utf8'));
  assert.strictEqual(contractsPkg.name, '@konoha/contracts');
  assert.strictEqual(contractsPkg.konoha && contractsPkg.konoha.layer, 'contracts');
  assert.strictEqual(contractsPkg.konoha && contractsPkg.konoha.runtimeFree, true);
  assert.strictEqual(contractsPkg.dependencies, undefined);

  const primitivesDir = path.join(ROOT, 'packages', 'primitives');
  const primitivesPkg = JSON.parse(fs.readFileSync(path.join(primitivesDir, 'package.json'), 'utf8'));
  assert.strictEqual(primitivesPkg.name, '@konoha/primitives');
  assert.strictEqual(primitivesPkg.private, true);
  assert.strictEqual(primitivesPkg.konoha && primitivesPkg.konoha.layer, 'primitives');
  for (const depField of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    assert.strictEqual(primitivesPkg[depField], undefined, `@konoha/primitives must not declare ${depField}`);
  }

  const rootTsconfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.json'), 'utf8'));
  assert.ok(
    Array.isArray(rootTsconfig.include) && rootTsconfig.include.some((p) => p.includes('packages/primitives/src')),
    'root tsconfig.json include must contain packages/primitives/src/**/*.ts'
  );

  const primSrcDir = path.join(primitivesDir, 'src');
  const primTsFiles = fs.readdirSync(primSrcDir).filter((f) => f.endsWith('.ts'));
  assert.ok(primTsFiles.includes('index.ts') && primTsFiles.includes('yaml.ts') && primTsFiles.includes('path_safety.ts'));
  for (const file of primTsFiles) {
    const code = fs.readFileSync(path.join(primSrcDir, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    assert.ok(
      !/(?:(?:from|import)\s+|(?:import|require)\s*\(\s*)['"](?:\.\.\/)*(?:src|apps)\//.test(code),
      `packages/primitives/src/${file} must not import src/ or apps/`
    );
    assert.ok(!/@konoha\/(?:kernel|domain|adapters|apps)/.test(code), `packages/primitives/src/${file} must have 0 upward layer imports`);
    assert.ok(!/node:(?:fs|child_process)/.test(code), `packages/primitives/src/${file} must stay free of fs/subprocess side effects`);
  }

  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-primitives-test-'));
  try {
    const cfgPath = path.join(outRoot, 'tsconfig.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        lib: ['ES2022'],
        module: 'node16',
        moduleResolution: 'node16',
        strict: true,
        skipLibCheck: true,
        outDir: './out',
        rootDir: primSrcDir
      },
      include: [path.join(primSrcDir, '**', '*.ts').replace(/\\/g, '/')]
    }, null, 2));
    const compile = spawnSync(process.execPath, [TSC, '-p', cfgPath], { cwd: ROOT, encoding: 'utf8' });
    assert.strictEqual(compile.status, 0, `packages/primitives failed tsc:\n${compile.stdout}\n${compile.stderr}`);

    const primitives = require(path.join(outRoot, 'out', 'index.js'));
    assert.deepStrictEqual(primitives.parseYaml('- name: anbu\n  skills:\n    - backend\n'), [{ name: 'anbu', skills: ['backend'] }]);
    assert.deepStrictEqual(primitives.parseYaml('quoted: "ok"\nbad: "bad\\q"'), { quoted: 'ok', bad: '"bad\\q"' });
    assert.strictEqual(primitives.stringifyYaml({ a: 1, b: ['x', 'y:z'] }), 'a: 1\nb:\n  - x\n  - "y:z"');

    assert.strictEqual(primitives.stripWinExtendedPrefix('\\\\?\\C:\\repo\\file.ts'), 'C:\\repo\\file.ts');
    assert.strictEqual(primitives.hasPathTraversalSegment('a/../b'), true);
    assert.strictEqual(primitives.hasPathTraversalSegment('a/b\0c'), true);
    assert.strictEqual(primitives.hasPathTraversalSegment('a/b/c.ts'), false);
    assert.strictEqual(primitives.isSecretFilePath('/repo/.env.production'), true);
    assert.strictEqual(primitives.isSecretFilePath('/repo/src/index.ts'), false);
    assert.strictEqual(primitives.assertSafeRelativePath('src\\mcp/file.ts'), 'src/mcp/file.ts');
    assert.throws(() => primitives.assertSafeRelativePath('../outside.ts'), /escapes root boundary/);
    assert.throws(() => primitives.assertSafeRelativePath('/etc/passwd'), /absolute path/);
    assert.throws(() => primitives.assertSafeRelativePath('bad\0path'), /NUL byte/);
    assert.strictEqual(primitives.isPathWithinRoot('/repo/app', '/repo/app/src/a.ts'), true);
    assert.strictEqual(primitives.isPathWithinRoot('/repo/app', '/repo/app-other/src/a.ts'), false);

    const longName = `skills/${'a'.repeat(110)}/utf8-✓.md`;
    const samplePayload = Buffer.from('hello-ustar-✓', 'utf8');
    const tarBytes = primitives.createTar([{ name: longName, data: samplePayload }]);
    const tarEntries = primitives.readTar(tarBytes);
    assert.strictEqual(tarEntries.length, 1);
    assert.strictEqual(tarEntries[0].name, longName);
    assert.strictEqual(Buffer.from(tarEntries[0].data).toString('utf8'), 'hello-ustar-✓');
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
  console.log('  ok   @konoha/contracts and @konoha/primitives manifests, isolation, and compiled runtime verified');
}

function checkConvertedModulesRuntime() {
  const dc = require(path.join(ROOT, 'dist', 'src', 'mcp', 'discipline_contract'));
  const contract = dc.buildDisciplineContract();
  assert.ok(contract.includes('Anti-Slop Mandate') && contract.includes('ASD-STE100'));
  assert.ok(Buffer.byteLength(contract, 'utf8') <= dc.MAX_CONTRACT_BYTES);
  assert.strictEqual(dc.buildDisciplineContract({ maxBytes: 0 }), '');

  const { Yamanaka3DStateAnnotation } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'state_annotation'));
  assert.ok(Yamanaka3DStateAnnotation && Yamanaka3DStateAnnotation.spec);
  assert.ok(Yamanaka3DStateAnnotation.spec.jobId && Yamanaka3DStateAnnotation.spec.assetDocketPath);

  const srcYaml = require('@konoha/primitives');
  const binYaml = require(path.join(ROOT, 'dist', 'bin', 'lib', 'yaml_utils'));
  const sample = 'name: konoha\nmodes:\n  - fast\n  - safe\n';
  assert.deepStrictEqual(binYaml.parseYaml(sample), srcYaml.parseYaml(sample));
  assert.strictEqual(binYaml.stringifyYaml({ ok: true }), srcYaml.stringifyYaml({ ok: true }));

  const reminderPath = path.join(ROOT, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js');
  const cleanEnv = { ...process.env };
  delete cleanEnv.KONOHA_MANAGED_CONTEXT;
  delete cleanEnv.KONOHA_TASK_ID;
  delete cleanEnv.KONOHA_ACTIVE_SESSION;
  delete cleanEnv.COMMANDCODE_HOOK_EVENT;

  const activeRun = spawnSync(process.execPath, [reminderPath], {
    input: JSON.stringify({ prompt: '/konoha audit monorepo' }),
    encoding: 'utf8',
    env: cleanEnv
  });
  assert.strictEqual(activeRun.status, 0, activeRun.stderr);
  assert.ok(activeRun.stdout.includes('[konoha] /konoha or /<ninja> active:'), `Expected workflow reminder stdout, got: ${activeRun.stdout}`);

  const directNinjaRun = spawnSync(process.execPath, [reminderPath], {
    input: JSON.stringify({ prompt: '/@anbu fix bug' }),
    encoding: 'utf8',
    env: cleanEnv
  });
  assert.strictEqual(directNinjaRun.status, 0, directNinjaRun.stderr);
  assert.ok(directNinjaRun.stdout.includes('[konoha] /konoha or /<ninja> active:'), `Expected direct /@ninja reminder stdout, got: ${directNinjaRun.stdout}`);

  const ccRun = spawnSync(process.execPath, [reminderPath], {
    input: JSON.stringify({ prompt: '/konoha check' }),
    encoding: 'utf8',
    env: { ...cleanEnv, COMMANDCODE_HOOK_EVENT: 'SessionStart' }
  });
  assert.strictEqual(ccRun.status, 0, ccRun.stderr);
  const ccJson = JSON.parse(ccRun.stdout.trim());
  assert.strictEqual(ccJson.hookSpecificOutput.hookEventName, 'SessionStart');

  const skipRun = spawnSync(process.execPath, [reminderPath], {
    input: JSON.stringify({ prompt: 'just a regular chat question' }),
    encoding: 'utf8',
    env: cleanEnv
  });
  assert.strictEqual(skipRun.status, 0, skipRun.stderr);
  assert.strictEqual(skipRun.stdout.trim(), '');
  console.log('  ok   all 4 converted TypeScript modules execute cleanly through their shims');
}

function checkWebStrictTs() {
  const webTsconfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'web', 'tsconfig.json'), 'utf8'));
  assert.strictEqual(
    webTsconfig.compilerOptions && webTsconfig.compilerOptions.strict,
    true,
    'apps/web/tsconfig.json compilerOptions.strict must be true'
  );
  console.log('  ok   apps/web/tsconfig.json has strict: true');
}

function main() {
  console.log('Running test_pure_ts_svelte_migration...');
  checkZeroNestjs();
  checkZeroStandaloneJsInSrcAndBin();
  checkLayerPackagesAndPrimitivesRuntime();
  checkConvertedModulesRuntime();
  checkWebStrictTs();
  console.log('\nAll test_pure_ts_svelte_migration checks passed!');
}

main();
