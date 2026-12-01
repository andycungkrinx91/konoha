#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Verifies ADR-0001 workspace layer packages, app composition roots,
 * workspace DAG enforcement in scripts/check_layers.ts, and @konoha/primitives hardening.
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildPhase4b2DomainSpecs } = require('./helpers/phase4b2_domain_specs.ts');
const { buildPhase4b3KernelSpecs } = require('./helpers/phase4b3_kernel_specs.ts');
const { buildPhase4b4DomainSpecs } = require('./helpers/phase4b4_domain_specs.ts');
const { buildPhase5AdaptersSpecs } = require('./helpers/phase5_adapters_specs.ts');
const { buildPhase6aMcpServerSpecs } = require('./helpers/phase6a_mcp_server_specs.ts');
const { buildPhase6bCliSpecs } = require('./helpers/phase6b_cli_specs.ts');

const ROOT = path.resolve(__dirname, '..');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const CHECK_LAYERS = path.join(ROOT, 'scripts', 'check_layers.ts');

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
  console.log('  ok   scripts/check_layers.ts --enforce passes live tree and rejects upward workspace DAG edges');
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
  assert.strictEqual(({} as Record<string, unknown>).polluted_root, undefined);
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
  assert.strictEqual(({} as Record<string, unknown>).isAdmin, undefined);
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
  const queueMod = domain.loadQueueDomain();
  assert.strictEqual(queueMod, domain.queueWorker);
  assert.strictEqual(queueMod.isOperationalCommand('npm test'), true);
  assert.ok(Array.isArray(queueMod.DANGEROUS_PATTERNS) && queueMod.DANGEROUS_PATTERNS.length > 0);
  const codeIntelMod = domain.loadCodeIntelDomain();
  assert.strictEqual(codeIntelMod, domain.codeIntelIndexer);
  assert.strictEqual(typeof codeIntelMod.indexRepository, 'function');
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
  const wsBuildIdx = buildTsScript.indexOf('scripts/build_workspaces.ts');
  const rootTscIdx = buildTsScript.indexOf('tsconfig.build.json');
  assert.ok(wsBuildIdx !== -1 && rootTscIdx !== -1 && wsBuildIdx < rootTscIdx,
    'package.json build:ts must run scripts/build_workspaces.ts before root tsconfig.build.json');

  const { TOPOLOGICAL_BUILD_ORDER, WORKSPACE_LINKS } = require(path.join(ROOT, 'scripts', 'build_workspaces.ts'));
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
  for (const app of ['mcp-server', 'cli']) {
    assert.ok(filesList.includes(`apps/${app}/package.json`), `package.json files must include apps/${app}/package.json`);
    assert.ok(filesList.includes(`apps/${app}/dist/**/*.js`), `package.json files must include apps/${app}/dist/**/*.js`);
    assert.ok(filesList.includes(`apps/${app}/dist/**/*.d.ts`), `package.json files must include apps/${app}/dist/**/*.d.ts`);
  }

  const PRIMITIVES_DIST = path.join(ROOT, 'packages', 'primitives', 'dist', 'index.js');
  const KERNEL_DIST = path.join(ROOT, 'packages', 'kernel', 'dist', 'index.js');
  const DOMAIN_DIST = path.join(ROOT, 'packages', 'domain', 'dist', 'index.js');
  const ADAPTERS_DIST = path.join(ROOT, 'packages', 'adapters', 'dist', 'index.js');
  const MCP_SERVER_DIST = path.join(ROOT, 'apps', 'mcp-server', 'dist', 'index.js');
  const CLI_DIST = path.join(ROOT, 'apps', 'cli', 'dist', 'index.js');
  const primSpec = (srcRel, expectedKeys) => ({ srcRel, pkgName: '@konoha/primitives', pkgDist: PRIMITIVES_DIST, expectedKeys });
  const kernelSpec = (srcRel, expectedKeys, extra = {}) => ({ srcRel, pkgName: '@konoha/kernel', pkgDist: KERNEL_DIST, expectedKeys, ...extra });
  const domainSpec = (srcRel, nsKey, expectedKeys, extra = {}) => ({ srcRel, pkgName: '@konoha/domain', pkgDist: DOMAIN_DIST, pkgSelect: (pkg) => pkg[nsKey], expectedKeys, ...extra });

  const extractedModules = [
    primSpec('yaml_utils', ['parseYaml', 'stringifyYaml']),
    primSpec('url_canonical', ['TRACKING_PARAM_RE', 'canonicalizeUrl']),
    primSpec('token_usage', ['extractCachedTokens', 'normalizeUsage']),
    primSpec('secret_redaction', ['redactPayloadKeys', 'redactSecrets']),
    primSpec('search_policy', [
      'CODE_SEARCH_CONSTRAINT', 'FILE_TOOLS_CONSTRAINT', 'buildCodeSearchPolicy',
      'buildCodeSearchPolicyCompact', 'buildFileToolsPolicy', 'buildFileToolsPolicyCompact'
    ]),
    primSpec('semantic_status', ['classifySemanticStatus', 'mergeSemanticStatuses']),
    primSpec('workflow_constants', ['HITL_GATES', 'VALIDATION_EVIDENCE_PATTERN', 'WORKFLOW_PHASES']),
    primSpec('guardrails', ['buildGuardrailCheckerSource', 'checkCommandGuardrails']),
    kernelSpec('circuit_breaker', ['CircuitBreaker', 'CircuitBreakerRegistry', 'CircuitState', 'globalCircuitRegistry'], { shimOnlyKeys: ['global_circuit_registry'] }),
    kernelSpec('swallowed_error', ['MAX_RECORDS', 'getSwallowed', 'getSwallowedCounts', 'hasFatalSwallowed', 'resetSwallowed', 'swallow']),
    kernelSpec('platform_utils', [
      'IS_WIN', 'checkPortActive', 'clearFileStatCache', 'detectPython',
      'detectPythonOrDefault', 'ensureDir', 'ensureUserBinInPath', 'expandUser',
      'fileExists', 'fileExistsCached', 'getRtkCommand', 'getUvCommand',
      'isCommandAvailable', 'isRtkInstalled', 'killProcessOnPort', 'normPath',
      'normalizeCommand', 'normalizePath', 'resolveRepoAsset', 'safeSymlink',
      'stripWinExtendedPrefix', 'uriToPath'
    ]),
    kernelSpec('canonical_agents', [
      'ADVISOR_AGENT_DEFINITION', 'CANONICAL_AGENT_NAMES', 'CANONICAL_AGENT_SET',
      'CANONICAL_NINJAS', 'FALLBACK_AGENT_NAMES', 'RESIDENT_SUPERVISOR_AGENTS',
      'RESIDENT_SUPERVISOR_SET', 'getAdvisorAgentDefinition', 'getCanonicalAgent',
      'getCanonicalAgentNames', 'getCanonicalIdentitySkills', 'getDeployableAgentNames',
      'getDeployableAgents', 'isCanonicalAgent', 'isResidentSupervisorAgent',
      'normalizeAgentName', 'resetCanonicalAgentCache'
    ]),
    kernelSpec('schema_ddl', ['CORE_SCHEMA_DDL']),
    kernelSpec('db_schema_repairs', ['_mergeLegacyAgyClientRows', '_renameLegacyClaudeHarnessLabel']),
    kernelSpec('code_intel_ddl', [
      'CODE_CHUNKS_CANONICAL_COLUMNS', 'CODE_INTELLIGENCE_DDL', 'CODE_INTELLIGENCE_FTS_DDL',
      'CODE_INTELLIGENCE_V7_DDL', 'V7_ADDITIVE_COLUMNS', 'applyV7AdditiveColumns',
      'ensureCodeChunksCanonicalLayout', 'ensureCodeChunksFts', 'hasCanonicalCodeChunksLayout'
    ]),
    kernelSpec('memory_brain_ddl', [
      'MEMORY_BRAIN_V8_DDL', 'PERSONA_MEMORY_V8_COLUMNS', 'applyMemoryBrainAdditiveColumns',
      'applyMemoryBrainMigration', 'backfillExistingPersonaMemories', 'hasCanonicalMemoryBrainLayout'
    ]),
    kernelSpec('chunin_knowledge_ddl', [
      'CHUNIN_KNOWLEDGE_COLUMNS', 'CHUNIN_KNOWLEDGE_FTS', 'CHUNIN_KNOWLEDGE_TABLE',
      'CHUNIN_KNOWLEDGE_V11_DDL', 'applyChuninKnowledgeSchema'
    ]),
    kernelSpec('three_asset_profile_migration', [
      'PROFILE_TABLES', 'PROFILE_VOCABULARY_MIGRATION_ID',
      'PROFILE_WIDE', 'applyProfileVocabularyMigration'
    ]),
    kernelSpec('three_asset_db_ddl', [
      'CANONICAL_3D_TABLES', 'FORBIDDEN_LEGACY_PATTERNS', 'MIGRATION_ID',
      'QUALITY_LADDER_MIGRATION_ID', 'QUALITY_LADDER_TABLES', 'applyQualityLadderMigration',
      'ensureAdditiveColumns', 'purgeLegacy3DTables', 'runGate1PreCheckAudit',
      'safeIdent', 'verifyAndApplyCanonicalSchema'
    ]),
    kernelSpec('db_migration_safety', [
      'createAndVerifyPreMigrationBackup', 'needsSchemaMigrationOrRepair',
      'restoreFromVerifiedBackupFile', 'verifySqliteBackupFile'
    ]),
    kernelSpec('config_access', [
      'ALLOWED_KEYS', 'CONFIG_DEFAULTS', 'DEFAULT_KEYS', 'ENV_ALIASES', 'SECRET_KEYS',
      'applyConfigEnv', 'getConfig', 'getConfigValue', 'isEncryptedValue', 'loadBinLib',
      'readUserConfig'
    ]),
    kernelSpec('crypto_vault', [
      'decryptSecret', 'encryptSecret', 'getKeyFilePath', 'getVaultKey',
      'isEncrypted', 'isLegacyV1', 'maskSecret', 'resetVaultKeyCache'
    ]),
    kernelSpec('db_schema', [
      'CURRENT_SCHEMA_VERSION', 'ensureSchema', 'getCurrentUserVersion',
      'hasFts5Support', 'setUserVersion', 'setupSchema',
      'validateCanonicalSchema', 'verifyIntegrity'
    ], { pkgSelect: (pkg) => pkg.dbSchemaFacade }),
    kernelSpec('sqlite_driver', ['Database', 'normalizeRow'], { pkgSelect: (pkg) => pkg.SqliteDatabase, strictIdentity: true }),
    kernelSpec('db', [
      'DB_PATH', 'backupDatabase', 'ensureSchema', 'ensure_schema',
      'getConnection', 'getDb', 'get_connection', 'hasFts5Support',
      'has_fts5_support', 'openRawConnection', 'rebuildAllFts',
      'sanitizeFts5Query', 'sanitize_fts5_query', 'setupSchema',
      'setup_schema', 'validateCanonicalSchema'
    ], { pkgSelect: (pkg) => pkg.dbFacade, strictIdentity: true }),
    domainSpec('queue/inbox', 'queueInbox', ['claimNextPendingPrompt', 'closeInboxConnection', 'completePrompt', 'enqueuePrompt', 'getInboxDir', 'getNextPendingPrompt', 'getPromptById', 'listPrompts', 'markPromptProcessing']),
    domainSpec('queue/worker', 'queueWorker', ['DANGEROUS_PATTERNS', 'detectExecutingAgent', 'extractCommand', 'extractKageScore', 'extractSshInnerCommand', 'extractTaskSummary', 'formatDuration', 'isOperationalCommand', 'isWorkerRunning', 'pollAndExecute', 'startWorker', 'stopWorker']),
    domainSpec('code_intel/ast_inspectors', 'codeIntelAstInspectors', ['parseConfigStructured', 'parseMarkdownStructured', 'walkAst']),
    domainSpec('code_intel/auto_index', 'codeIntelAutoIndex', ['AUTO_INDEX_MAX_FILES', 'AUTO_INDEX_TIMEOUT_MS', 'describeMissingRoot', 'ensureRootIndexed', 'ensureRootIndexedAsync', 'isUsableRoot']),
    domainSpec('code_intel/capabilities', 'codeIntelCapabilities', ['BRACE_LANGUAGES', 'EXCLUDED_EXTENSIONS', 'EXCLUDED_LANGUAGES', 'FALLBACK_SUPPORTED_LANGUAGES', 'GRAMMAR_BY_EXT', 'GRAMMAR_BY_LANG', 'LANGUAGE_CAPABILITIES', 'LANG_BY_EXT', 'RESOLVE_EXTENSIONS', 'STRUCTURED_DOC_CAPABILITIES', 'STRUCTURED_FORMATS', 'SUPPORTED_LANGUAGES', 'detectLanguageByPath', 'getCapability', 'getExcludedLanguages', 'getLspCandidates', 'getWasmGrammarKey', 'isIndexableLanguage', 'isLanguageExcluded', 'isLanguageSupported', 'isStructuredFormat']),
    domainSpec('code_intel/chunker', 'codeIntelChunker', ['CHUNK_SCHEMA_VERSION', 'buildChunks']),
    domainSpec('code_intel/config', 'codeIntelConfig', ['CHUNK_MAX_CHARS', 'CHUNK_MAX_LINES', 'CHUNK_OVERLAP_LINES', 'CHUNK_TOKEN_MIN', 'CHUNK_TOKEN_TARGET', 'CONTENT_KINDS', 'EXCLUDED_BASENAMES', 'EXCLUDED_DIRS', 'EXCLUDED_EXTENSIONS', 'IMPACT_MAX_DEPTH', 'IMPACT_MAX_NODES', 'MAX_FILES_PER_ROOT', 'MAX_FILE_BYTES', 'MAX_REFS_PER_FILE', 'MAX_SYMBOLS_PER_FILE', 'SEARCH_MAX_HITS', 'SEARCH_SNIPPET_MAX_CHARS', 'isExcludedDir', 'isExcludedFile']),
    domainSpec('code_intel/ddl', 'codeIntelDdl', ['CODE_CHUNKS_CANONICAL_COLUMNS', 'CODE_INTELLIGENCE_DDL', 'CODE_INTELLIGENCE_FTS_DDL', 'CODE_INTELLIGENCE_V7_DDL', 'V7_ADDITIVE_COLUMNS', 'applyV7AdditiveColumns', 'ensureCodeChunksCanonicalLayout', 'ensureCodeChunksFts', 'hasCanonicalCodeChunksLayout']),
    domainSpec('code_intel/genin_retrieval', 'codeIntelGeninRetrieval', ['DEFAULT_MAX_CHARS', '_extractCandidateSymbols', 'ensureCodeIndexFresh', 'ensureCodeIndexFreshAsync', 'retrieveUnifiedContextAsync', 'retrieveUnifiedContextSync', 'syncCodebaseMemory']),
    domainSpec('code_intel/graph_resolver', 'codeIntelGraphResolver', ['loadProjectAliases', 'resolveEdgesForRoot', 'resolveModuleSpecifier']),
    domainSpec('code_intel/impact', 'codeIntelImpact', ['impact']),
    domainSpec('code_intel/indexer', 'codeIntelIndexer', ['indexRepository', 'indexRepositoryAsync'], { strictIdentity: true }),
    domainSpec('code_intel/lexer_fallback', 'codeIntelLexerFallback', ['BRACE_LANGS', 'FALLBACK_PARSER_VERSION', 'KEYWORDS', 'SUPPORTED', 'matchDelimiters', 'parseFile', 'tokenize']),
    domainSpec('code_intel/lsp_client', 'codeIntelLspClient', ['LspClient', '_encodeJsonRpc', '_safeUriToRelPath']),
    domainSpec('code_intel/lsp_manager', 'codeIntelLspManager', ['LspManager', '_findExecutable', 'defaultManager']),
    domainSpec('code_intel/parser', 'codeIntelParser', ['FALLBACK_PARSER_VERSION', 'LANG_BY_EXT', 'buildChunks', 'detectContentKind', 'detectLanguage', 'parseFile', 'tokenize']),
    domainSpec('code_intel/parser_wasm', 'codeIntelParserWasm', ['EXTRACTOR_VERSION', 'GRAMMAR_BY_EXT', 'GRAMMAR_BY_LANG', 'getBundledGrammarsDir', 'getParserVersion', 'parseFileAsync']),
    domainSpec('code_intel/provenance', 'codeIntelProvenance', ['assembleContextText', 'buildFileProvenance', 'buildHitProvenance', 'buildSnapshotMetadata', 'classifyEngineProvenance', 'classifySemanticStatus', 'formatAsyncHit', 'formatSyncHit', 'mergeSemanticStatuses', 'parseMetricsJson', 'resolveEdgeProvenance', 'resolveRefProvenance']),
    domainSpec('code_intel/query', 'codeIntelQuery', ['findSymbol', 'getContext', 'impact', 'related', 'relatedAsync', 'search', 'searchAsync', 'status', 'toFtsOrQuery', 'toFtsQuery']),
    domainSpec('code_intel/related', 'codeIntelRelated', ['related', 'relatedAsync']),
    domainSpec('code_intel/search_setup', 'codeIntelSearchSetup', ['describeMissingRoot', 'prepareSearchSetup', 'prepareSearchSetupAsync', 'resolveRoot']),
    domainSpec('code_intel/store', 'codeIntelStore', ['VECTOR_SCAN_PAGE_SIZE', 'VECTOR_SLAB_MAX_BYTES', 'VECTOR_SLAB_MAX_CHUNKS_PER_ROOT', 'VECTOR_SLAB_MAX_ROOTS', '_vectorSlabs', 'attachEmbeddings', 'clearRoot', 'closeConnection', 'computeRootHash', 'contentHash', 'ensureRoot', 'finalizeRoot', 'ftsAvailable', 'getFileGraphNeighbors', 'getFileRecord', 'getFileSummariesByRoot', 'getRoot', 'getUnembeddedChunks', 'getVectorSlab', 'invalidateVectorSlab', 'listRoots', 'markRootStatus', 'normalizeContentFilter', 'openConnection', 'removeRoot', 'resolveGitHeadSha', 'searchVectorCandidates', 'touchFileStats', 'writeChunkEmbeddingsById', 'writeFile'], { strictIdentity: true }),
    domainSpec('code_intel/tools', 'codeIntelTools', ['code_context', 'code_context_async', 'code_impact', 'code_impact_async', 'code_index', 'code_index_async', 'code_related', 'code_related_async', 'code_remove', 'code_search', 'code_search_async', 'code_status', 'code_symbol', 'code_symbol_async']),
    domainSpec('code_intel/vector_cache', 'codeIntelVectorCache', ['VECTOR_SCAN_PAGE_SIZE', 'VECTOR_SLAB_MAX_BYTES', 'VECTOR_SLAB_MAX_CHUNKS_PER_ROOT', 'VECTOR_SLAB_MAX_ROOTS', '_vectorSlabs', 'getVectorSlab', 'invalidateVectorSlab', 'searchVectorCandidates']),
    domainSpec('code_intel/walker', 'codeIntelWalker', ['walk', 'walkAsync']),
    ...buildPhase4b2DomainSpecs(DOMAIN_DIST),
    ...buildPhase4b3KernelSpecs(KERNEL_DIST),
    ...buildPhase4b4DomainSpecs(DOMAIN_DIST),
    ...buildPhase5AdaptersSpecs(ADAPTERS_DIST),
    ...buildPhase6aMcpServerSpecs(MCP_SERVER_DIST),
    ...buildPhase6bCliSpecs(CLI_DIST)
  ];
  assert.strictEqual(extractedModules.length, 236, 'Phase 6B must track 236 extracted src/ modules (237 total with bin/cli.ts)');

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
    const targetPkgMod = mod.pkgSelect ? mod.pkgSelect(pkgMod) : pkgMod;
    const linkedPkgMod = require(mod.pkgName);
    const distMod = require(path.join(ROOT, 'dist', 'src', `${mod.srcRel}.js`));
    assert.ok(!fs.existsSync(path.join(ROOT, 'src', `${mod.srcRel}.js`)), `legacy shim src/${mod.srcRel}.js must not exist`);
    assert.strictEqual(linkedPkgMod, pkgMod, `${mod.pkgName} workspace link must resolve to ${mod.pkgDist}`);
    if (mod.strictIdentity) {
      assert.strictEqual(distMod, targetPkgMod, `dist/src/${mod.srcRel}.js must strictly equal ${mod.pkgName} target`);
    }

    const expectedSorted = [...mod.expectedKeys].sort();
    assert.deepStrictEqual(Object.keys(distMod).sort(), expectedSorted, `dist/src/${mod.srcRel}.js export mismatch`);
    for (const key of mod.expectedKeys) {
      assert.strictEqual(distMod[key], targetPkgMod[key], `dist/src/${mod.srcRel}.js.${key} must strictly equal ${mod.pkgName}.${key}`);
    }
  }

  const primitives = require('@konoha/primitives');
  const kernel = require('@konoha/kernel');
  const srcYaml = require(path.join(ROOT, 'dist', 'src', 'yaml_utils'));
  const binYaml = require(path.join(ROOT, 'dist', 'bin', 'lib', 'yaml_utils'));
  assert.strictEqual(srcYaml.parseYaml, primitives.parseYaml);
  assert.strictEqual(binYaml.parseYaml, primitives.parseYaml);
  const pollutedCheck = srcYaml.parseYaml('__proto__: bad\nsafe: 1\n');
  assert.strictEqual(({} as Record<string, unknown>).bad, undefined);
  assert.strictEqual(Object.hasOwn(pollutedCheck, '__proto__'), false);

  const srcCb = require(path.join(ROOT, 'dist', 'src', 'circuit_breaker'));
  const sharedBreaker = srcCb.globalCircuitRegistry.getOrCreate('phase3-shared-cb', 1, 60);
  sharedBreaker.recordFailure();
  assert.strictEqual(kernel.globalCircuitRegistry.getOrCreate('phase3-shared-cb').getStatus().state, 'OPEN');
  assert.strictEqual(kernel.loadCircuitBreaker().globalCircuitRegistry.getOrCreate('phase3-shared-cb').allowRequest(), false);
  assert.ok(sharedBreaker instanceof kernel.CircuitBreaker);
  kernel.globalCircuitRegistry.resetAll();

  const srcSwallow = require(path.join(ROOT, 'dist', 'src', 'swallowed_error'));
  kernel.resetSwallowed();
  srcSwallow.swallow(new Error('phase3-trace'), 'phase3#reexport', { fatal: true });
  assert.strictEqual(kernel.getSwallowed().length, 1);
  assert.strictEqual(kernel.hasFatalSwallowed(), true);
  kernel.resetSwallowed();
  assert.strictEqual(srcSwallow.getSwallowed().length, 0);

  const srcPlatform = require(path.join(ROOT, 'dist', 'src', 'platform_utils'));
  assert.ok(srcPlatform.resolveRepoAsset(['templates', 'rules', 'rtk-rules.md']));
  assert.strictEqual(srcPlatform.resolveRepoAsset(['__nonexistent_phase3_asset__']), null);
  assert.strictEqual(srcPlatform.stripWinExtendedPrefix('\\??\\unc\\srv\\share'), '\\\\srv\\share');
  assert.strictEqual(srcPlatform.stripWinExtendedPrefix(null), null);

  const srcCanon = require(path.join(ROOT, 'dist', 'src', 'canonical_agents'));
  assert.strictEqual(srcCanon.normalizeAgentName('tokubetsu_jonin'), 'tokubetsu-jonin');
  assert.strictEqual(srcCanon.isCanonicalAgent('nonexistent-ninja'), false);
  assert.strictEqual(srcCanon.getCanonicalAgent('nonexistent-ninja'), null);
  assert.ok(srcCanon.getDeployableAgentNames().includes('advisor'));

  const srcUrl = require(path.join(ROOT, 'dist', 'src', 'url_canonical'));
  assert.strictEqual(srcUrl.canonicalizeUrl('http://Example.com/docs/?utm_source=x&a=1#frag'), 'https://example.com/docs?a=1');
  const srcUsage = require(path.join(ROOT, 'dist', 'src', 'token_usage'));
  assert.strictEqual(srcUsage.normalizeUsage({ prompt_tokens: 12, completion_tokens: 8 }).total_tokens, 20);
  const srcRedact = require(path.join(ROOT, 'dist', 'src', 'secret_redaction'));
  assert.strictEqual(srcRedact.redactSecrets('Bearer secret_token_123456'), 'Bearer [REDACTED]');
  const srcPolicy = require(path.join(ROOT, 'dist', 'src', 'search_policy'));
  assert.ok(srcPolicy.buildCodeSearchPolicyCompact().includes('code_search'));
  const srcSem = require(path.join(ROOT, 'dist', 'src', 'semantic_status'));
  assert.strictEqual(srcSem.classifySemanticStatus({ enabled: false }).semanticStatus, 'disabled');
  const srcConst = require(path.join(ROOT, 'dist', 'src', 'workflow_constants'));
  assert.ok(srcConst.WORKFLOW_PHASES.includes('review'));
  const srcGuard = require(path.join(ROOT, 'dist', 'src', 'guardrails'));
  assert.strictEqual(srcGuard.checkCommandGuardrails('cat .env.local').category, 'secrets');
  assert.ok(srcGuard.buildGuardrailCheckerSource().includes('checkCommandGuardrails'));

  const srcSqlite = require(path.join(ROOT, 'dist', 'src', 'sqlite_driver'));
  assert.strictEqual(srcSqlite, kernel.loadSqliteDriver());
  const memConn = new srcSqlite(':memory:');
  assert.ok(memConn instanceof kernel.SqliteDatabase);
  assert.strictEqual(memConn.prepare('SELECT 1 AS n').get().n, 1);
  memConn.close();

  const srcDb = require(path.join(ROOT, 'dist', 'src', 'db'));
  const distDb = require(path.join(ROOT, 'dist', 'src', 'db'));
  assert.strictEqual(srcDb, kernel.loadDbFacade());
  const prevDbPath = srcDb.DB_PATH;
  const probeDbPath = path.join(os.tmpdir(), 'konoha-phase4a-probe.db');
  try {
    srcDb.DB_PATH = probeDbPath;
    assert.strictEqual(kernel.dbFacade.DB_PATH, probeDbPath);
    assert.strictEqual(distDb.DB_PATH, probeDbPath);
  } finally {
    srcDb.DB_PATH = prevDbPath;
  }

  const schemaConn = srcDb.getConnection(':memory:', false);
  srcDb.setupSchema(schemaConn);
  assert.strictEqual(srcDb.validateCanonicalSchema(schemaConn).valid, true);
  schemaConn.close();

  const srcConfig = require(path.join(ROOT, 'dist', 'src', 'config_access'));
  assert.strictEqual(srcConfig.isEncryptedValue, kernel.loadConfigAccess().isEncryptedValue);
  assert.strictEqual(srcConfig.getConfigValue('nonexistent_phase4a_key', 'fallback'), 'fallback');

  const srcVault = require(path.join(ROOT, 'dist', 'src', 'crypto_vault'));
  assert.strictEqual(srcVault.encryptSecret, kernel.loadCryptoVault().encryptSecret);
  const prevMaster = process.env.KONOHA_MASTER_KEY;
  try {
    process.env.KONOHA_MASTER_KEY = 'phase4a-master-probe';
    srcVault.resetVaultKeyCache();
    const cipher = srcVault.encryptSecret('phase4a-secret');
    assert.strictEqual(srcVault.isEncrypted(cipher), true);
    assert.strictEqual(srcVault.decryptSecret(cipher), 'phase4a-secret');
  } finally {
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    srcVault.resetVaultKeyCache();
  }

  const domain = require('@konoha/domain');
  const srcQueueWorker = require(path.join(ROOT, 'dist', 'src', 'queue', 'worker'));
  assert.strictEqual(srcQueueWorker.isOperationalCommand, domain.queueWorker.isOperationalCommand);
  assert.strictEqual(srcQueueWorker.isOperationalCommand('npm test'), true);
  assert.ok(srcQueueWorker.DANGEROUS_PATTERNS.length > 0);
  const srcQueueInbox = require(path.join(ROOT, 'dist', 'src', 'queue', 'inbox'));
  assert.strictEqual(srcQueueInbox.getInboxDir, domain.queueInbox.getInboxDir);
  const srcCodeCap = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'capabilities'));
  assert.strictEqual(srcCodeCap.detectLanguageByPath('app.ts'), 'typescript');
  assert.strictEqual(srcCodeCap.getCapability('tsx').id, 'typescript');
  const srcCodeParser = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'parser'));
  assert.strictEqual(srcCodeParser.detectLanguage('app.ts'), 'typescript');
  const srcCodeWasm = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'parser_wasm'));
  assert.ok(fs.existsSync(srcCodeWasm.getBundledGrammarsDir()));
  const srcCodeDdl = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'ddl'));
  assert.ok(srcCodeDdl.CODE_CHUNKS_CANONICAL_COLUMNS.includes('chunk_kind'));
  const srcCodeTools = require(path.join(ROOT, 'dist', 'src', 'code_intel', 'tools'));
  assert.strictEqual(srcCodeTools.code_status, domain.codeIntelTools.code_status);
  const srcFileCommon = require(path.join(ROOT, 'dist', 'src', 'file_tools', 'common'));
  assert.strictEqual(srcFileCommon.stripWinPrefix('\\\\?\\/tmp'), '/tmp');
  const srcReadHead = require(path.join(ROOT, 'dist', 'src', 'file_tools', 'read_file_head'));
  assert.strictEqual(srcReadHead.readFileHead({ path: path.join(ROOT, 'package.json'), max_lines: 3 }).line_count, 3);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'workflow', 'chunin-intel', 'chunin_knowledge')), domain.workflowChuninKnowledge);
  const srcPsg = require(path.join(ROOT, 'dist', 'src', 'workflow', 'jonin-builder', 'project_skill_generator'));
  assert.strictEqual(srcPsg, domain.workflowJoninProjectSkillGenerator);
  assert.strictEqual(srcPsg.toProjectSlug('My App'), 'my-app');
  assert.ok(require(path.join(ROOT, 'dist', 'src', 'workflow', 'akatsuki', 'init')).loadKaliToolsCatalog().length >= 360);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'sdlc_readiness')).isKonohaRepository(ROOT), true);
  assert.deepStrictEqual(require(path.join(ROOT, 'dist', 'src', 'workflow', 'qa-automation', 'qa_runner')).PLAYWRIGHT_ARTIFACT_ARGS, ['--trace', 'retain-on-failure']);
  assert.ok(require(path.join(ROOT, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder')).REMINDER.includes('awaiting_human'));
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'doc_engine_spreadsheet')).sanitizeFormula('=SUM(A1:A2)'), 'SUM(A1:A2)');

  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'auth_rate_limit')).RATE_LIMIT_MAX_ENTRIES, kernel.authRateLimit.RATE_LIMIT_MAX_ENTRIES);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'network_guard')).isLoopbackHost('127.0.0.1'), true);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'context_budget')).slicePreservingHeadMiddleTail('abcdef', 6), 'abcdef');
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'docs_freshness')).REPO_ROOT, ROOT);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'aislop_config')).normalizeAislopClient('agy'), 'antigravity');
  assert.strictEqual(require(path.join(ROOT, 'packages', 'kernel', 'dist', 'index.js')).vectorChunker.reciprocalRankFusion([['a', 'b']])[0][0], 'a');
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'db_bridges')), kernel.dbBridges);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'webhook_manager')), kernel.webhookManager);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'persona_memory')), domain.personaMemory);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'agent_contract')).CONTRACT_VERSION, domain.agentContract.CONTRACT_VERSION);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'canonical_skills')).isCanonicalSkill('konoha'), true);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'langgraph_checkpointer')).KonohaCheckpointSaver, domain.langgraphCheckpointer.KonohaCheckpointSaver);
  assert.strictEqual(require(path.join(ROOT, 'dist', 'src', 'migrate')).normalizeLegacySkillNames, domain.migrate.normalizeLegacySkillNames);

  const { loadWorkspacePackage } = require(path.join(ROOT, 'dist', 'src', 'workspace_pkg'));
  assert.throws(() => loadWorkspacePackage('@konoha/nonexistent-phase3', 'nonexistent'), /MODULE_NOT_FOUND|Cannot find module/);

  const cliAppPkg = require('@konoha/cli');
  assert.strictEqual(require(path.join(ROOT, 'dist', 'bin', 'cli.js')), cliAppPkg.cli, 'dist/bin/cli.js must strictly equal @konoha/cli.cli');
  console.log(`  ok   ${extractedModules.length} src/ modules + bin/cli.ts (${extractedModules.length + 1} total) verified as thin 1:1 re-exports`);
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
