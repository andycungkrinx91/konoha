#!/usr/bin/env node
'use strict';

/**
 * Verifies every countable claim in docs/architecture/SCOPE.md against the live
 * repository, manifest, layer graph, and tests/run_all.ts discovery classification.
 */

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const SCOPE_PATH = path.join(ROOT_DIR, 'docs', 'architecture', 'SCOPE.md');
const MANIFEST_PATH = path.join(ROOT_DIR, 'src', 'mcp_tool_manifest.json');
const PKG_PATH = path.join(ROOT_DIR, 'package.json');
const DB_SCHEMA_PATH = path.join(ROOT_DIR, 'packages', 'kernel', 'src', 'db_schema.ts');
const TRACEABILITY_PATH = path.join(ROOT_DIR, 'tests', 'test_schema_traceability.ts');
const RUN_ALL_PATH = path.join(ROOT_DIR, 'tests', 'run_all.ts');
const CHECK_LAYERS_PATH = path.join(ROOT_DIR, 'scripts', 'check_layers.ts');

const SKIP_WALK_DIRS = new Set([
  'node_modules',
  '.svelte-kit',
  'dist',
  'build',
  'test-results',
  'playwright-report',
  'after',
  'baseline'
]);

interface ScopeRepoCounts {
  manifestTools: number;
  codeTools: number;
  schemaVersion: number;
  rawTables: number;
  declaredTables: number;
  workspacePackages: number;
  workspaceEdges: number;
  crossDomainEdges: number;
  webSvelte: number;
  webTs: number;
  webSrcTs: number;
  trackedTestsTs: number;
  topTestsTs: number;
  nestedTestsTs: number;
  testPrefixCount: number;
  dotTestCount: number;
  verifyPrefixCount: number;
  nonSuiteTopTsCount: number;
  discoveredSuites: number;
  unreleasedSuites: number;
  executedSuites: number;
  e2eSpecs: number;
  codeIntelSuites: number;
  telegramSuites: number;
  bridgeGlobSuites: number;
  bridgeStrictSuites: number;
  documentStrictSuites: number;
  documentCompanionSuites: number;
  akatsukiSuites: number;
  cyberPackSuites: number;
  yamanakaSuites: number;
  threeAssetSuites: number;
}

function walkFiles(dir: string, relBase = ''): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP_WALK_DIRS.has(entry.name)) continue;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, rel));
    else out.push(rel);
  }
  return out;
}

function parseIntMatch(text: string, re: RegExp, label: string): number {
  const m = re.exec(text);
  if (!m) throw new Error(`Missing expected pattern for ${label}`);
  return Number.parseInt(m[1], 10);
}

/** Mirror tests/run_all.ts top-level suite classification and 2.2.* skip prefix. */
function isRunAllSuiteFile(fileName: string): boolean {
  return (
    ((fileName.endsWith('.test.ts') || fileName.endsWith('.test.js')) ||
      fileName.startsWith('test_') ||
      fileName.startsWith('verify_')) &&
    (fileName.endsWith('.ts') || fileName.endsWith('.js')) &&
    fileName !== 'run_all.ts'
  );
}

function computeRepoCounts(rootDir: string = ROOT_DIR): ScopeRepoCounts {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'src', 'mcp_tool_manifest.json'), 'utf8')) as {
    tools: Array<{ name: string }>;
  };
  const manifestTools = manifest.tools.length;
  const codeTools = manifest.tools.filter((t) => t.name.startsWith('code_')).length;

  const schemaSrc = fs.readFileSync(DB_SCHEMA_PATH, 'utf8');
  const traceSrc = fs.readFileSync(TRACEABILITY_PATH, 'utf8');
  const schemaVersion = parseIntMatch(schemaSrc, /CURRENT_SCHEMA_VERSION\s*=\s*(\d+)/, 'CURRENT_SCHEMA_VERSION');
  const rawTables = parseIntMatch(traceSrc, /RAW_TABLE_COUNT\s*=\s*(\d+)/, 'RAW_TABLE_COUNT');
  const declaredTables = parseIntMatch(traceSrc, /DECLARED_TABLE_COUNT\s*=\s*(\d+)/, 'DECLARED_TABLE_COUNT');

  const layerRaw = execFileSync(process.execPath, [CHECK_LAYERS_PATH, '--enforce', '--json'], {
    cwd: rootDir,
    encoding: 'utf8'
  });
  const layerReport = JSON.parse(layerRaw) as {
    summary: { crossDomainEdges: number; violatingEdges: number };
    workspace: { summary: { packages: number; workspaceEdges: number; violatingEdges: number } };
  };
  assert.strictEqual(layerReport.summary.violatingEdges, 0, 'layer check must have 0 violating cross-domain edges');
  assert.strictEqual(layerReport.workspace.summary.violatingEdges, 0, 'layer check must have 0 violating workspace edges');

  const webFiles = walkFiles(path.join(rootDir, 'apps', 'web'));
  const webSrcFiles = walkFiles(path.join(rootDir, 'apps', 'web', 'src'));
  const webSvelte = webFiles.filter((f) => f.endsWith('.svelte')).length;
  const webTs = webFiles.filter((f) => f.endsWith('.ts')).length;
  const webSrcTs = webSrcFiles.filter((f) => f.endsWith('.ts')).length;

  const testTreeFiles = walkFiles(path.join(rootDir, 'tests')).filter((f) => f.endsWith('.ts'));
  const topTests = fs
    .readdirSync(path.join(rootDir, 'tests'))
    .filter((f) => f.endsWith('.ts'))
    .sort();
  const nestedTestsTs = testTreeFiles.length - topTests.length;

  const testPrefixCount = topTests.filter((f) => f.startsWith('test_')).length;
  const dotTestCount = topTests.filter((f) => f.endsWith('.test.ts')).length;
  const verifyPrefixCount = topTests.filter((f) => f.startsWith('verify_')).length;
  const discovered = topTests.filter(isRunAllSuiteFile);
  const nonSuiteTopTsCount = topTests.length - discovered.length;

  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8')) as { version: string };
  const runAllSrc = fs.readFileSync(RUN_ALL_PATH, 'utf8');
  assert.ok(
    runAllSrc.includes("['test_yamanaka_']"),
    'Expected tests/run_all.ts to skip test_yamanaka_ under 2.2.*'
  );
  const unreleased = /^2\.2\./.test(String(pkg.version || ''))
    ? discovered.filter((f) => f.startsWith('test_yamanaka_'))
    : [];
  const executed = discovered.length - unreleased.length;

  const e2eSpecs = fs
    .readdirSync(path.join(rootDir, 'tests', 'e2e'))
    .filter((f) => f.endsWith('.spec.ts')).length;

  const docCompanionSet = new Set([
    'test_document_tools.ts',
    'test_document_engine_security.ts',
    'test_document_animation_webp.ts',
    'test_all_assets_webp.ts',
    'test_manual_book.ts',
    'test_motion_package.ts'
  ]);
  const cyberPackSet = new Set([
    'test_cyber_pack_opt_in.ts',
    'test_anthropic_cybersecurity_skills.ts',
    'test_upgrade_cyber_pack_purge.ts'
  ]);

  return {
    manifestTools,
    codeTools,
    schemaVersion,
    rawTables,
    declaredTables,
    workspacePackages: layerReport.workspace.summary.packages,
    workspaceEdges: layerReport.workspace.summary.workspaceEdges,
    crossDomainEdges: layerReport.summary.crossDomainEdges,
    webSvelte,
    webTs,
    webSrcTs,
    trackedTestsTs: testTreeFiles.length,
    topTestsTs: topTests.length,
    nestedTestsTs,
    testPrefixCount,
    dotTestCount,
    verifyPrefixCount,
    nonSuiteTopTsCount,
    discoveredSuites: discovered.length,
    unreleasedSuites: unreleased.length,
    executedSuites: executed,
    e2eSpecs,
    codeIntelSuites: topTests.filter((f) => f.startsWith('test_code_intel_')).length,
    telegramSuites: topTests.filter((f) => f.startsWith('test_telegram_')).length,
    bridgeGlobSuites: topTests.filter((f) => f.startsWith('test_') && f.includes('bridge')).length,
    bridgeStrictSuites: topTests.filter((f) => f.startsWith('test_bridge_')).length,
    documentStrictSuites: topTests.filter((f) => f.startsWith('test_document_')).length,
    documentCompanionSuites: topTests.filter((f) => docCompanionSet.has(f)).length,
    akatsukiSuites: topTests.filter((f) => f.startsWith('test_akatsuki_')).length,
    cyberPackSuites: topTests.filter((f) => cyberPackSet.has(f)).length,
    yamanakaSuites: topTests.filter((f) => f.startsWith('test_yamanaka_')).length,
    threeAssetSuites: topTests.filter((f) => f.startsWith('test_three_asset_')).length
  };
}

function assertIncludesAll(scopeText: string, expectedSnippets: Array<[string, string]>): void {
  const failures: string[] = [];
  for (const [label, snippet] of expectedSnippets) {
    if (!scopeText.includes(snippet)) {
      failures.push(`${label}: expected SCOPE.md to contain ${JSON.stringify(snippet)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`SCOPE.md drift detected:\n  ${failures.join('\n  ')}`);
  }
}

function verifyScopeDocSync(scopeText: string, counts: ScopeRepoCounts): void {
  const checks: Array<[string, string]> = [
    ['canonical MCP tools', `| Canonical MCP tools | \`${counts.manifestTools}\` |`],
    ['native code_* tools', `| Native \`code_*\` tools | \`${counts.codeTools}\` |`],
    [
      'SQLite schema version and table counts',
      `| SQLite schema & tables | \`v${counts.schemaVersion}\`, \`${counts.rawTables}\` base / \`${counts.declaredTables}\` declared |`
    ],
    [
      'layer packages and edges',
      `| Layer boundaries | \`${counts.workspacePackages}\` packages, \`${counts.workspaceEdges}\` ws / \`${counts.crossDomainEdges}\` cross-domain edges |`
    ],
    [
      'Web UI source counts',
      `| Web UI sources (\`apps/web/\`) | \`${counts.webSvelte}\` \`.svelte\`, \`${counts.webTs}\` \`.ts\` (\`${counts.webSrcTs}\` in \`apps/web/src/\`) |`
    ],
    [
      'tracked tests .ts breakdown',
      `| Tracked \`.ts\` files in \`tests/\` | \`${counts.trackedTestsTs}\` (\`${counts.topTestsTs}\` top-level + \`${counts.nestedTestsTs}\` nested) |`
    ],
    [
      'suite filename prefixes',
      `| \`tests/test_*.ts\` / \`*.test.ts\` / \`verify_*.ts\` | \`${counts.testPrefixCount}\` / \`${counts.dotTestCount}\` / \`${counts.verifyPrefixCount}\` (`
    ],
    ['non-suite top-level count', `| Non-suite top-level \`.ts\` in \`tests/\` | \`${counts.nonSuiteTopTsCount}\` |`],
    [
      'run_all discovered/withheld/executed',
      `| \`run_all.ts\` discovered / withheld / executed | \`${counts.discoveredSuites}\` / \`${counts.unreleasedSuites}\` / \`${counts.executedSuites}\` |`
    ],
    ['executed suites summary', `\`${counts.executedSuites}\` executed suites in \`tests/run_all.ts\``],
    [
      'Playwright E2E specs',
      `| Playwright E2E specs (\`${counts.e2eSpecs - 1}\` active, \`1\` skipped) | \`${counts.e2eSpecs}\` |`
    ],
    ['Code Intel suites', `| Code Intel suites | \`${counts.codeIntelSuites}\` |`],
    [
      'Telegram and Bridge suites',
      `| Telegram / Bridge suites | \`${counts.telegramSuites}\` / \`${counts.bridgeGlobSuites}\` (\`${counts.bridgeStrictSuites}\` strict \`test_bridge_*\`) |`
    ],
    [
      'Document suites',
      `| Document / companion doc suites | \`${counts.documentStrictSuites}\` (\`${counts.documentCompanionSuites}\` with WebP/manual/motion) |`
    ],
    ['Akatsuki and cyber-pack suites', `| Akatsuki / cyber-pack suites | \`${counts.akatsukiSuites}\` / \`${counts.cyberPackSuites}\` |`],
    ['Akatsuki table row', `\`${counts.akatsukiSuites}\` \`tests/test_akatsuki_*.ts\` + \`${counts.cyberPackSuites}\` cyber-pack suites`],
    ['Yamanaka and Three-Asset suites', `| Yamanaka / Three-Asset suites | \`${counts.yamanakaSuites}\` / \`${counts.threeAssetSuites}\` |`]
  ];
  assertIncludesAll(scopeText, checks);
}

function run(): void {
  console.log('Running test_scope_doc_sync...');
  const counts = computeRepoCounts(ROOT_DIR);
  const scopeText = fs.readFileSync(SCOPE_PATH, 'utf8');

  // Verify synced live document passes.
  verifyScopeDocSync(scopeText, counts);
  console.log(
    `✓ Live SCOPE.md counts verified (${counts.executedSuites}/${counts.discoveredSuites} suites, ${counts.akatsukiSuites} akatsuki, ${counts.crossDomainEdges} cross-domain edges).`
  );

  // Induced-failure self-checks: drift in any tracked metric must fail loudly.
  assert.throws(
    () =>
      verifyScopeDocSync(
        scopeText.replace(
          `| Akatsuki / cyber-pack suites | \`${counts.akatsukiSuites}\` / \`${counts.cyberPackSuites}\` |`,
          `| Akatsuki / cyber-pack suites | \`${counts.akatsukiSuites + 2}\` / \`${counts.cyberPackSuites}\` |`
        ),
        counts
      ),
    /SCOPE\.md drift detected/,
    'Drift guard must fail when akatsuki suite count drifts'
  );
  assert.throws(
    () =>
      verifyScopeDocSync(
        scopeText.replace(
          `| \`run_all.ts\` discovered / withheld / executed | \`${counts.discoveredSuites}\` / \`${counts.unreleasedSuites}\` / \`${counts.executedSuites}\` |`,
          `| \`run_all.ts\` discovered / withheld / executed | \`${counts.discoveredSuites}\` / \`${counts.unreleasedSuites}\` / \`${counts.executedSuites - 6}\` |`
        ),
        counts
      ),
    /SCOPE\.md drift detected/,
    'Drift guard must fail when executed suite count drifts'
  );
  assert.throws(
    () =>
      verifyScopeDocSync(
        scopeText.replace(
          `| Canonical MCP tools | \`${counts.manifestTools}\` |`,
          `| Canonical MCP tools | \`${counts.manifestTools - 1}\` |`
        ),
        counts
      ),
    /SCOPE\.md drift detected/,
    'Drift guard must fail when manifest tool count drifts'
  );
  assert.throws(
    () =>
      verifyScopeDocSync(
        scopeText.replace(
          `| Layer boundaries | \`${counts.workspacePackages}\` packages, \`${counts.workspaceEdges}\` ws / \`${counts.crossDomainEdges}\` cross-domain edges |`,
          `| Layer boundaries | \`${counts.workspacePackages}\` packages, \`${counts.workspaceEdges}\` ws / \`${counts.crossDomainEdges + 1}\` cross-domain edges |`
        ),
        counts
      ),
    /SCOPE\.md drift detected/,
    'Drift guard must fail when cross-domain edge count drifts'
  );
  console.log('✓ Drift self-test rejected stale akatsuki, executed-suite, tool, and edge counts.');
}

if (require.main === module) {
  run();
}

module.exports = { computeRepoCounts, verifyScopeDocSync, isRunAllSuiteFile, run };
