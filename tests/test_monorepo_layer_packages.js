#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db');

/**
 * Verifies ADR-0001 workspace layer packages, app composition roots,
 * workspace DAG enforcement in scripts/check_layers.js, and @konoha/primitives hardening.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const CHECK_LAYERS = path.join(ROOT, 'scripts', 'check_layers.js');

const EXPECTED_PACKAGES = [
  { relDir: 'packages/contracts', name: '@konoha/contracts', layer: 'contracts', hasBuild: false },
  { relDir: 'packages/primitives', name: '@konoha/primitives', layer: 'primitives', hasBuild: true },
  { relDir: 'packages/kernel', name: '@konoha/kernel', layer: 'kernel', hasBuild: true },
  { relDir: 'packages/domain', name: '@konoha/domain', layer: 'domain', hasBuild: true },
  { relDir: 'packages/adapters', name: '@konoha/adapters', layer: 'adapters', hasBuild: true }
];

const EXPECTED_APPS = [
  { relDir: 'apps/cli', name: '@konoha/cli', layer: 'apps', hasBuild: true },
  { relDir: 'apps/mcp-server', name: '@konoha/mcp-server', layer: 'apps', hasBuild: true },
  { relDir: 'apps/web', name: 'konoha-web', layer: null, hasBuild: false }
];

function collectAllWorkspacePackageJsons() {
  const manifests = [path.join(ROOT, 'package.json')];
  for (const group of ['packages', 'apps']) {
    const base = path.join(ROOT, group);
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(base, entry.name, 'package.json');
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

function checkManifestsAndZeroNestjs() {
  for (const item of [...EXPECTED_PACKAGES, ...EXPECTED_APPS]) {
    const pkgPath = path.join(ROOT, item.relDir, 'package.json');
    assert.ok(fs.existsSync(pkgPath), `missing workspace manifest: ${item.relDir}/package.json`);
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    assert.strictEqual(pkg.name, item.name, `${item.relDir} package.json name mismatch`);
    assert.strictEqual(pkg.private, true, `${item.relDir} must remain private`);
    if (item.layer !== null) {
      assert.strictEqual(pkg.konoha && pkg.konoha.layer, item.layer, `${item.relDir} konoha.layer mismatch`);
    }
  }

  const rootTsconfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.json'), 'utf8'));
  const includeList = Array.isArray(rootTsconfig.include) ? rootTsconfig.include : [];
  for (const item of [...EXPECTED_PACKAGES, ...EXPECTED_APPS.filter((a) => a.hasBuild)]) {
    assert.ok(
      includeList.some((entry) => entry.includes(`${item.relDir}/src`)),
      `root tsconfig.json include must contain ${item.relDir}/src/**/*.ts`
    );
  }

  const depFields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides'];
  const allManifests = collectAllWorkspacePackageJsons();
  for (const manifestPath of allManifests) {
    const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const rel = path.relative(ROOT, manifestPath);
    for (const field of depFields) {
      const section = pkg[field];
      if (!section || typeof section !== 'object') continue;
      const nestDeps = Object.keys(section).filter((key) => key.startsWith('@nestjs') || key === 'nestjs');
      assert.deepStrictEqual(nestDeps, [], `${rel} ${field} must contain zero NestJS dependencies`);
    }
  }
  console.log(`  ok   ${EXPECTED_PACKAGES.length} packages, ${EXPECTED_APPS.length} apps, and 0 @nestjs deps across ${allManifests.length} manifests`);
}

function checkLayerDagEnforcement() {
  const cleanRun = spawnSync(process.execPath, [CHECK_LAYERS, '--enforce', '--json'], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  assert.strictEqual(cleanRun.status, 0, `check_layers --enforce failed:\n${cleanRun.stderr || cleanRun.stdout}`);
  const cleanReport = JSON.parse(cleanRun.stdout);
  assert.strictEqual(cleanReport.summary.violatingEdges, 0);
  assert.strictEqual(cleanReport.summary.unclassifiedEdges, 0);
  assert.strictEqual(cleanReport.workspace.summary.violatingEdges, 0);
  assert.strictEqual(cleanReport.workspace.summary.unclassifiedEdges, 0);
  assert.ok(cleanReport.workspace.summary.packages >= 8);

  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-ws-dag-'));
  try {
    const writeManifest = (relDir, pkg) => {
      const target = path.join(tmpWs, relDir, 'package.json');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(pkg, null, 2));
    };
    writeManifest('packages/primitives', {
      name: '@konoha/primitives',
      konoha: { layer: 'primitives' },
      dependencies: { '@konoha/kernel': 'workspace:*' }
    });
    writeManifest('packages/kernel', {
      name: '@konoha/kernel',
      konoha: { layer: 'kernel' },
      dependencies: { '@konoha/domain': 'workspace:*' }
    });
    writeManifest('packages/domain', {
      name: '@konoha/domain',
      konoha: { layer: 'domain' }
    });

    const badRun = spawnSync(
      process.execPath,
      [CHECK_LAYERS, '--enforce', '--workspace-root', tmpWs, '--json'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    assert.strictEqual(badRun.status, 1, 'check_layers --enforce must exit 1 on upward workspace dependencies');
    const badReport = JSON.parse(badRun.stdout);
    assert.strictEqual(badReport.workspace.summary.violatingEdges, 2);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
  console.log('  ok   scripts/check_layers.js --enforce passes live tree and rejects upward workspace DAG edges');
}

function compileBuildPackages() {
  const buildTargets = [...EXPECTED_PACKAGES, ...EXPECTED_APPS].filter((item) => item.hasBuild);
  for (const target of buildTargets) {
    const cfgPath = path.join(ROOT, target.relDir, 'tsconfig.build.json');
    const res = spawnSync(process.execPath, [TSC, '-p', cfgPath], {
      cwd: path.join(ROOT, target.relDir),
      encoding: 'utf8',
      timeout: 120000
    });
    assert.strictEqual(res.status, 0, `${target.relDir} failed tsc -p tsconfig.build.json:\n${res.stdout}\n${res.stderr}`);
    const distIndex = path.join(ROOT, target.relDir, 'dist', 'index.js');
    const distDts = path.join(ROOT, target.relDir, 'dist', 'index.d.ts');
    assert.ok(fs.existsSync(distIndex), `missing compiled output: ${target.relDir}/dist/index.js`);
    assert.ok(fs.existsSync(distDts), `missing type declaration: ${target.relDir}/dist/index.d.ts`);
  }
  console.log(`  ok   compiled ${buildTargets.length} workspace packages/apps cleanly via tsconfig.build.json`);
}

function checkPrimitivesHardening() {
  const primitives = require(path.join(ROOT, 'packages', 'primitives', 'dist', 'index.js'));

  assert.strictEqual(primitives.isSecretFilePath('.konoha/keys/custom'), true);
  assert.strictEqual(primitives.isSecretFilePath('.konoha/keys'), true);
  assert.strictEqual(primitives.isSecretFilePath('./.konoha/keys/signing.pem'), true);
  assert.strictEqual(primitives.isSecretFilePath('.konoha\\keys\\custom'), true);
  assert.strictEqual(primitives.isSecretFilePath('.konoha/keys2/notes.md'), false);
  assert.strictEqual(primitives.isSecretFilePath('src/index.ts'), false);

  const flatYaml = [
    '__proto__: polluted_root',
    'constructor: bad_ctor',
    'prototype: bad_proto',
    'safe: ok',
    ''
  ].join('\n');
  const flatParsed = primitives.parseYaml(flatYaml);
  assert.strictEqual(({}).polluted_root, undefined);
  assert.strictEqual(Object.hasOwn(flatParsed, '__proto__'), false);
  assert.strictEqual(Object.hasOwn(flatParsed, 'constructor'), false);
  assert.strictEqual(Object.hasOwn(flatParsed, 'prototype'), false);
  assert.strictEqual(flatParsed.safe, 'ok');

  const nestedYaml = [
    '__proto__:',
    '  isAdmin: true',
    'constructor:',
    '  injected: yes',
    'multiline: |',
    '  line1',
    '  line2',
    '__proto__: |',
    '  ignored',
    'valid: 42',
    ''
  ].join('\n');
  const nestedParsed = primitives.parseYaml(nestedYaml);
  assert.strictEqual(({}).isAdmin, undefined);
  assert.strictEqual(Object.hasOwn(nestedParsed, '__proto__'), false);
  assert.strictEqual(Object.hasOwn(nestedParsed, 'constructor'), false);
  assert.strictEqual(nestedParsed.valid, 42);
  assert.ok(nestedParsed.multiline.includes('line1'));

  const listParsed = primitives.parseYaml('- __proto__: bad\n  constructor: bad\n  prototype: bad\n  name: anbu\n');
  assert.strictEqual(Array.isArray(listParsed), true);
  assert.strictEqual(Object.hasOwn(listParsed[0], '__proto__'), false);
  assert.strictEqual(Object.hasOwn(listParsed[0], 'constructor'), false);
  assert.strictEqual(Object.hasOwn(listParsed[0], 'prototype'), false);
  assert.strictEqual(listParsed[0].name, 'anbu');

  console.log('  ok   @konoha/primitives path_safety and YAML prototype-pollution hardening verified');
}

async function checkCompiledLayerPackagesAndApps() {
  const kernel = require(path.join(ROOT, 'packages', 'kernel', 'dist', 'index.js'));
  assert.deepStrictEqual(
    kernel.listKernelModules().map((m) => m.id).sort(),
    ['circuit_breaker', 'config_access', 'crypto_vault', 'db', 'sqlite_driver']
  );
  const { CircuitBreaker } = kernel.loadCircuitBreaker();
  const breaker = new CircuitBreaker('monorepo-test', 2, 30);
  assert.strictEqual(breaker.allowRequest(), true);
  breaker.recordFailure();
  breaker.recordFailure();
  assert.strictEqual(breaker.getStatus().state, 'OPEN');
  assert.strictEqual(breaker.allowRequest(), false);
  breaker.reset();
  assert.strictEqual(breaker.getStatus().state, 'CLOSED');
  assert.strictEqual(kernel.loadDbFacade().sanitizeFts5Query('hello world'), 'hello world');
  assert.strictEqual(kernel.loadDbFacade().sanitizeFts5Query('hello AND'), 'hello and');
  assert.strictEqual(kernel.loadConfigAccess().isEncryptedValue('enc:v1:abc'), true);
  assert.throws(() => kernel.loadKernelModule('nonexistent'), /Unknown kernel module/);

  const domain = require(path.join(ROOT, 'packages', 'domain', 'dist', 'index.js'));
  assert.deepStrictEqual(
    domain.listDomainContexts().map((c) => c.id).sort(),
    ['agents', 'code_intel', 'queue', 'skills', 'workflow']
  );
  for (const ctx of domain.listDomainContexts()) {
    for (const rel of ctx.backingModules) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `missing domain backing module ${rel}`);
    }
  }
  const agentsMod = domain.loadAgentsDomain();
  assert.ok(agentsMod.getOfficialAgentNames().includes('anbu'));
  assert.strictEqual(agentsMod.validateWorkflowDispatch({ prompt: '' }).ok, false);
  assert.throws(() => domain.loadDomainContext('unknown_ctx'), /Unknown domain bounded context/);

  const adapters = require(path.join(ROOT, 'packages', 'adapters', 'dist', 'index.js'));
  assert.deepStrictEqual(
    adapters.listAdapters().map((a) => a.id).sort(),
    ['bridge', 'http', 'mcp', 'mcp_clients', 'telegram']
  );
  for (const adapter of adapters.listAdapters()) {
    for (const rel of adapter.backingModules) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `missing adapter backing module ${rel}`);
    }
  }
  assert.ok(adapters.loadHttpAdapter().generateSessionToken().length >= 32);
  assert.strictEqual(adapters.loadBridgeAdapter().isLocalhostOrigin('http://127.0.0.1:1404'), true);
  assert.strictEqual(adapters.loadBridgeAdapter().isLocalhostOrigin('https://evil.example'), false);
  assert.throws(() => adapters.loadAdapter('unknown_adapter'), /Unknown adapter descriptor/);

  const cliApp = require(path.join(ROOT, 'apps', 'cli', 'dist', 'index.js'));
  assert.strictEqual(path.basename(cliApp.resolveCliEntrypoint()), 'cli.js');
  const helpRun = await cliApp.runCli(['--help'], { timeoutMs: 30000 });
  assert.strictEqual(helpRun.status, 0, `CLI --help failed: ${helpRun.stderr}`);
  assert.ok(helpRun.stdout.toLowerCase().includes('konoha'));
  const badCliRun = await cliApp.runCli(['nonexistent-subcommand-xyz'], { timeoutMs: 30000 });
  assert.notStrictEqual(badCliRun.status, 0);
  assert.throws(() => cliApp.resolveCliEntrypoint(path.join(os.tmpdir(), 'missing-konoha-root')), /not found/);

  const mcpApp = require(path.join(ROOT, 'apps', 'mcp-server', 'dist', 'index.js'));
  assert.strictEqual(path.basename(mcpApp.resolveMcpEntrypoint('stdio')), 'file_tools_mcp.js');
  assert.strictEqual(path.basename(mcpApp.resolveMcpEntrypoint('sse')), 'web_server.js');
  assert.throws(() => mcpApp.resolveMcpEntrypoint('invalid_mode'), /Unsupported MCP transport mode/);

  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-mcp-app-home-'));
  try {
    fs.mkdirSync(path.join(isolatedHome, '.konoha'), { recursive: true });
    const mcpDistPath = path.join(ROOT, 'apps', 'mcp-server', 'dist', 'index.js');
    const sseProbe = spawnSync(
      process.execPath,
      [
        '-e',
        [
          "const assert = require('node:assert/strict');",
          `const mcpApp = require(${JSON.stringify(mcpDistPath)});`,
          "(async () => {",
          "  const srv = await mcpApp.startMcpServer({ mode: 'sse', port: 0, host: '127.0.0.1' });",
          "  try {",
          "    assert.ok(srv.port > 0);",
          "    const res = await fetch(`${srv.url}/api/v1/health`);",
          "    assert.strictEqual(res.status, 200);",
          "  } finally {",
          "    await srv.stop();",
          "  }",
          "})().catch((e) => { console.error(e); process.exit(1); });"
        ].join('\n')
      ],
      {
        cwd: ROOT,
        env: { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome },
        encoding: 'utf8',
        timeout: 30000
      }
    );
    assert.strictEqual(sseProbe.status, 0, `SSE composition root failed:\n${sseProbe.stdout}\n${sseProbe.stderr}`);
  } finally {
    fs.rmSync(isolatedHome, { recursive: true, force: true });
  }

  console.log('  ok   @konoha/kernel, @konoha/domain, @konoha/adapters, @konoha/cli, and @konoha/mcp-server verified at runtime');
}

function checkPhysicalExtractionReexports() {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const buildTsScript = String((rootPkg.scripts && rootPkg.scripts['build:ts']) || '');
  const wsBuildIdx = buildTsScript.indexOf('scripts/build_workspaces.js');
  const rootTscIdx = buildTsScript.indexOf('tsconfig.build.json');
  assert.ok(wsBuildIdx !== -1 && rootTscIdx !== -1 && wsBuildIdx < rootTscIdx,
    'package.json build:ts must run scripts/build_workspaces.js before root tsconfig.build.json');

  const { TOPOLOGICAL_BUILD_ORDER, WORKSPACE_LINKS } = require(path.join(ROOT, 'scripts', 'build_workspaces.js'));
  assert.ok(
    TOPOLOGICAL_BUILD_ORDER.indexOf('packages/primitives') < TOPOLOGICAL_BUILD_ORDER.indexOf('packages/kernel') &&
    TOPOLOGICAL_BUILD_ORDER.indexOf('packages/kernel') < TOPOLOGICAL_BUILD_ORDER.indexOf('packages/domain') &&
    TOPOLOGICAL_BUILD_ORDER.indexOf('packages/domain') < TOPOLOGICAL_BUILD_ORDER.indexOf('packages/adapters'),
    'build_workspaces.js must compile packages in ADR-0001 topological order'
  );
  for (const [pkgName] of WORKSPACE_LINKS) {
    const shortName = pkgName.split('/')[1];
    assert.ok(
      fs.existsSync(path.join(ROOT, 'node_modules', '@konoha', shortName, 'package.json')),
      `missing node_modules workspace link for ${pkgName}`
    );
  }
  const filesList = Array.isArray(rootPkg.files) ? rootPkg.files : [];
  for (const pkg of ['primitives', 'kernel', 'domain', 'adapters']) {
    assert.ok(
      filesList.some((entry) => entry.startsWith(`packages/${pkg}/dist`)),
      `package.json files must include packages/${pkg}/dist outputs`
    );
  }

  const extractedModules = [
    {
      srcRel: 'yaml_utils',
      pkgName: '@konoha/primitives',
      pkgDist: path.join(ROOT, 'packages', 'primitives', 'dist', 'index.js'),
      expectedKeys: ['parseYaml', 'stringifyYaml']
    },
    {
      srcRel: 'circuit_breaker',
      pkgName: '@konoha/kernel',
      pkgDist: path.join(ROOT, 'packages', 'kernel', 'dist', 'index.js'),
      expectedKeys: ['CircuitBreaker', 'CircuitBreakerRegistry', 'CircuitState', 'globalCircuitRegistry'],
      shimOnlyKeys: ['global_circuit_registry']
    },
    {
      srcRel: 'swallowed_error',
      pkgName: '@konoha/kernel',
      pkgDist: path.join(ROOT, 'packages', 'kernel', 'dist', 'index.js'),
      expectedKeys: ['MAX_RECORDS', 'getSwallowed', 'getSwallowedCounts', 'hasFatalSwallowed', 'resetSwallowed', 'swallow']
    },
    {
      srcRel: 'platform_utils',
      pkgName: '@konoha/kernel',
      pkgDist: path.join(ROOT, 'packages', 'kernel', 'dist', 'index.js'),
      expectedKeys: [
        'IS_WIN', 'checkPortActive', 'clearFileStatCache', 'detectPython',
        'detectPythonOrDefault', 'ensureDir', 'ensureUserBinInPath', 'expandUser',
        'fileExists', 'fileExistsCached', 'getRtkCommand', 'getUvCommand',
        'isCommandAvailable', 'isRtkInstalled', 'killProcessOnPort', 'normPath',
        'normalizeCommand', 'normalizePath', 'resolveRepoAsset', 'safeSymlink',
        'stripWinExtendedPrefix', 'uriToPath'
      ]
    },
    {
      srcRel: 'canonical_agents',
      pkgName: '@konoha/kernel',
      pkgDist: path.join(ROOT, 'packages', 'kernel', 'dist', 'index.js'),
      expectedKeys: [
        'ADVISOR_AGENT_DEFINITION', 'CANONICAL_AGENT_NAMES', 'CANONICAL_AGENT_SET',
        'CANONICAL_NINJAS', 'FALLBACK_AGENT_NAMES', 'RESIDENT_SUPERVISOR_AGENTS',
        'RESIDENT_SUPERVISOR_SET', 'getAdvisorAgentDefinition', 'getCanonicalAgent',
        'getCanonicalAgentNames', 'getCanonicalIdentitySkills', 'getDeployableAgentNames',
        'getDeployableAgents', 'isCanonicalAgent', 'isResidentSupervisorAgent',
        'normalizeAgentName', 'resetCanonicalAgentCache'
      ]
    }
  ];

  const disallowedImplPatterns = [
    /\bfunction\s+\w+\s*\(/,
    /\bclass\s+\w+/,
    /\bfor\s*\(/,
    /\bwhile\s*\(/,
    /\bswitch\s*\(/,
    /=>\s*\{/
  ];

  for (const mod of extractedModules) {
    const tsPath = path.join(ROOT, 'src', `${mod.srcRel}.ts`);
    const tsSource = fs.readFileSync(tsPath, 'utf8');
    const lineCount = tsSource.split('\n').length;
    assert.ok(lineCount <= 55, `src/${mod.srcRel}.ts must stay a thin re-export (got ${lineCount} lines)`);
    assert.ok(tsSource.includes(mod.pkgName), `src/${mod.srcRel}.ts must delegate to ${mod.pkgName}`);
    const tsBody = tsSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const pattern of disallowedImplPatterns) {
      assert.ok(!pattern.test(tsBody), `src/${mod.srcRel}.ts must not retain implementation logic (${pattern})`);
    }

    const pkgMod = require(mod.pkgDist);
    const linkedPkgMod = require(mod.pkgName);
    const distMod = require(path.join(ROOT, 'dist', `${mod.srcRel}.js`));
    const shimMod = require(path.join(ROOT, 'src', `${mod.srcRel}.js`));
    assert.strictEqual(linkedPkgMod, pkgMod, `${mod.pkgName} workspace link must resolve to ${mod.pkgDist}`);

    const expectedSorted = [...mod.expectedKeys].sort();
    const expectedShimSorted = [...mod.expectedKeys, ...(mod.shimOnlyKeys || [])].sort();
    assert.deepStrictEqual(Object.keys(distMod).sort(), expectedSorted, `dist/${mod.srcRel}.js export mismatch`);
    assert.deepStrictEqual(Object.keys(shimMod).sort(), expectedShimSorted, `src/${mod.srcRel}.js shim export mismatch`);
    for (const key of mod.expectedKeys) {
      assert.strictEqual(distMod[key], pkgMod[key], `dist/${mod.srcRel}.js.${key} must strictly equal ${mod.pkgName}.${key}`);
      assert.strictEqual(shimMod[key], pkgMod[key], `src/${mod.srcRel}.js.${key} must strictly equal ${mod.pkgName}.${key}`);
    }
  }

  const primitives = require('@konoha/primitives');
  const kernel = require('@konoha/kernel');
  const srcYaml = require(path.join(ROOT, 'src', 'yaml_utils'));
  const binYaml = require(path.join(ROOT, 'bin', 'lib', 'yaml_utils'));
  assert.strictEqual(srcYaml.parseYaml, primitives.parseYaml);
  assert.strictEqual(binYaml.parseYaml, primitives.parseYaml);
  const pollutedCheck = srcYaml.parseYaml('__proto__: bad\nsafe: 1\n');
  assert.strictEqual(({}).bad, undefined);
  assert.strictEqual(Object.hasOwn(pollutedCheck, '__proto__'), false);

  const srcCb = require(path.join(ROOT, 'src', 'circuit_breaker'));
  const sharedBreaker = srcCb.globalCircuitRegistry.getOrCreate('phase3-shared-cb', 1, 60);
  sharedBreaker.recordFailure();
  assert.strictEqual(kernel.globalCircuitRegistry.getOrCreate('phase3-shared-cb').getStatus().state, 'OPEN');
  assert.strictEqual(kernel.loadCircuitBreaker().globalCircuitRegistry.getOrCreate('phase3-shared-cb').allowRequest(), false);
  assert.ok(sharedBreaker instanceof kernel.CircuitBreaker);
  kernel.globalCircuitRegistry.resetAll();

  const srcSwallow = require(path.join(ROOT, 'src', 'swallowed_error'));
  kernel.resetSwallowed();
  srcSwallow.swallow(new Error('phase3-trace'), 'phase3#reexport', { fatal: true });
  assert.strictEqual(kernel.getSwallowed().length, 1);
  assert.strictEqual(kernel.hasFatalSwallowed(), true);
  kernel.resetSwallowed();
  assert.strictEqual(srcSwallow.getSwallowed().length, 0);

  const srcPlatform = require(path.join(ROOT, 'src', 'platform_utils'));
  assert.ok(srcPlatform.resolveRepoAsset(['templates', 'rules', 'rtk-rules.md']));
  assert.strictEqual(srcPlatform.resolveRepoAsset(['__nonexistent_phase3_asset__']), null);
  assert.strictEqual(srcPlatform.stripWinExtendedPrefix('\\??\\unc\\srv\\share'), '\\\\srv\\share');
  assert.strictEqual(srcPlatform.stripWinExtendedPrefix(null), null);

  const srcCanon = require(path.join(ROOT, 'src', 'canonical_agents'));
  assert.strictEqual(srcCanon.normalizeAgentName('tokubetsu_jonin'), 'tokubetsu-jonin');
  assert.strictEqual(srcCanon.isCanonicalAgent('nonexistent-ninja'), false);
  assert.strictEqual(srcCanon.getCanonicalAgent('nonexistent-ninja'), null);
  assert.ok(srcCanon.getDeployableAgentNames().includes('advisor'));

  const { loadWorkspacePackage } = require(path.join(ROOT, 'src', 'workspace_pkg'));
  assert.throws(() => loadWorkspacePackage('@konoha/nonexistent-phase3', 'nonexistent'), /MODULE_NOT_FOUND|Cannot find module/);

  console.log(`  ok   ${extractedModules.length} physically extracted modules verified as thin 1:1 re-exports`);
}

async function main() {
  console.log('Running test_monorepo_layer_packages...');
  checkManifestsAndZeroNestjs();
  checkLayerDagEnforcement();
  compileBuildPackages();
  checkPrimitivesHardening();
  await checkCompiledLayerPackagesAndApps();
  checkPhysicalExtractionReexports();
  console.log('\nAll test_monorepo_layer_packages checks passed!');
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
