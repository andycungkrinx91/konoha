#!/usr/bin/env node
'use strict';

/**
 * tests/test_docs_currency.js — verifies all konoha documentation is up to date with current source code.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  findBrokenActiveDocPaths,
  verifyHistoricalAllowlistBanners,
  parseLegacyFlatRuntimeDirs,
  findStaleRuntimeLayoutClaims
} = require('./helpers/docs_path_currency.ts');

const ROOT_DIR = path.resolve(__dirname, '..');
const DOC_DIR = path.join(ROOT_DIR, 'docs');
const SRC_DIR = path.join(ROOT_DIR, 'src');

const LIVE_DOCS = [
  'README.md',
  'docs/ARCHITECTURE.md',
  'docs/BENCHMARK.md',
  'docs/LLM-BRIDGE-GATEWAY.md',
  'docs/SETUP-IDE.md',
  'docs/SETUP-CLI.md',
  'docs/SETUP-CURSOR.md',
  'docs/SETUP-MCP-CLIENTS.md',
  'docs/ADDING-SKILLS.md',
  'docs/TROUBLESHOOTING.md',
  'docs/QA-AUTOMATION.md',
  'docs/QA-TEST-CHECKLIST.md',
  'docs/diagrams/README.md',
  'docs/diagrams/konoha-architecture.drawio',
  'docs/TELEGRAM_INTEGRATION_GUIDE.md'
];

// Archived compliance reports stay under test as history. They resolve against
// docs/archive/security-compliance/ because the live tree keeps only the current record.
const LEGACY_DOCS = [
  'security_compliance_report_google_policy_2.0.0_2026-08-27.md',
  'security_compliance_report_google_policy_2.0.1_2026-09-25.md',
  'security_compliance_report_google_policy_2.0.2_2026-10-02.md',
  'security_compliance_report_google_policy_2.1.0_2026-10-06.md',
  'security_compliance_report_google_policy_2.1.1_2026-10-06.md',
  'security_compliance_report_google_policy_2.1.2_2026-10-06.md',
  'security_compliance_report_google_policy_2.1.3_2026-10-06.md',
  'security_compliance_report_google_policy_2.1.4_2026-10-06.md',
  'security_compliance_report_google_policy_2.1.5_2026-10-07.md',
  'security_compliance_report_google_policy_2.1.6_2026-10-07.md',
  'security_compliance_report_google_policy_2.1.7_2026-10-07.md',
  'security_compliance_report_google_policy_2.1.8_2026-10-07.md',
  'security_compliance_report_google_policy_2.1.9_2026-10-07.md',
  'security_compliance_report_google_policy_2.1.10_2026-10-07.md',
  'security_compliance_report_google_policy_2.1.11_2026-10-07.md',
  'security_compliance_report_google_policy_2.1.12_2026-10-07.md',
  'security_compliance_report_google_policy_2.1.13_2026-10-07.md',
  'security_compliance_report_google_policy_2.1.14_2026-10-08.md',
  'security_compliance_report_google_policy_2.1.15_2026-10-08.md',
  'security_compliance_report_google_policy_2.1.16_2026-10-08.md',
  'security_compliance_report_google_policy_2.1.17_2026-10-08.md',
  'security_compliance_report_google_policy_2.1.18_2026-10-15.md',
  'security_compliance_report_google_policy_2.2.0_2026-10-18.md',
  'security_compliance_report_google_policy_2.2.1_2026-10-19.md',
  'security_compliance_report_google_policy_2.2.2_2026-10-19.md',
  'security_compliance_report_google_policy_2.2.3_2026-10-19.md',
  'security_compliance_report_google_policy_2.2.10_2026-10-27.md',
  'security_compliance_report_google_policy_2.2.11_2026-10-28.md',
  'security_compliance_report_google_policy_2.2.12_2026-10-29.md',
  'security_compliance_report_google_policy_2.2.13_2026-10-29.md',
  'security_compliance_report_google_policy_2.2.14_2026-10-30.md',
  'security_compliance_report_google_policy_2.2.15_2026-10-30.md',
  'security_compliance_report_google_policy_2.2.16_2026-11-01.md',
  'security_compliance_report_google_policy_2.2.17_2026-11-01.md'
];

function checkLocalLinks() {
  const failures: string[] = [];
  const mdFiles = [path.join(ROOT_DIR, 'README.md')];

  function collectMd(dir) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) collectMd(full);
      else if (e.name.endsWith('.md')) mdFiles.push(full);
    }
  }
  collectMd(DOC_DIR);

  const pattern = /!?\[[^\]]*\]\(([^)]+)\)/g;
  for (const source of mdFiles) {
    const content = fs.readFileSync(source, 'utf-8');
    let m;
    while ((m = pattern.exec(content)) !== null) {
      let raw = m[1].trim();
      if (!raw || /^(?:https?:|mailto:|tel:|data:|#)/i.test(raw)) continue;
      let resolved;
      if (raw.toLowerCase().startsWith('file://')) {
        const u = new URL(raw);
        resolved = path.resolve(decodeURIComponent(u.pathname));
      } else {
        const target = raw.split('#')[0].split('?')[0];
        resolved = path.resolve(path.dirname(source), target);
      }
      if (!fs.existsSync(resolved)) {
        failures.push(`${path.relative(ROOT_DIR, source)} -> ${raw}`);
      }
    }
  }
  return failures;
}

function parseToolsList() {
  const manifestPath = path.join(SRC_DIR, 'mcp_tool_manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  return (manifest.tools || []).map(t => t.name);
}

/** Every dispatch key declared in one `const NAME... = {` block of the router. */
function parseHandlerBlock(content, marker) {
  const start = content.indexOf(marker);
  assert.ok(start !== -1, `Router must declare ${marker}`);
  const end = content.indexOf('};', start);
  const block = content.slice(start, end);
  const names: string[] = [];
  const re = /^\s{2}([a-z0-9_]+):/gm;
  let m;
  while ((m = re.exec(block)) !== null) {
    names.push(m[1]);
  }
  return names;
}

/**
 * A tool is dispatchable when the sync router block, the async router block or
 * `src/mcp/tool_dispatch.ts` owns a handler for it. `image_search` sits in
 * tool_dispatch, so comparing the manifest against the router alone reports a
 * phantom mismatch.
 */
function collectDispatchableToolNames() {
  const router = fs.readFileSync(path.join(SRC_DIR, 'file_tools_router.ts'), 'utf-8');
  const dispatch = fs.readFileSync(path.join(SRC_DIR, 'mcp', 'tool_dispatch.ts'), 'utf-8');
  const names = new Set<string>([
    ...parseHandlerBlock(router, 'const TOOL_HANDLERS'),
    ...parseHandlerBlock(router, 'const ASYNC_TOOL_HANDLERS')
  ]);
  const dispatchRe = /^\s*(?:async\s+)?(?:function\s+|const\s+)([A-Za-z0-9_]+)/gm;
  let m;
  while ((m = dispatchRe.exec(dispatch)) !== null) names.add(m[1]);
  return names;
}

const REMOVED_ALIASES = new Set(['find_skills', 'build_with_image_design']);

async function run() {
  console.log('Running test_docs_currency tests...');

  const appServerPath = path.join(ROOT_DIR, 'apps', 'mcp-server', 'src', 'server.ts');
  const serverJsPath = fs.existsSync(appServerPath) ? appServerPath : path.join(SRC_DIR, 'server.ts');

  const manifestTools = parseToolsList();
  const dispatchable = collectDispatchableToolNames();

  assert.strictEqual(manifestTools.length, 58, `Expected 58 manifest-backed canonical tools, found ${manifestTools.length}`);
  assert.ok(!manifestTools.some((name) => REMOVED_ALIASES.has(name)), 'Deprecated aliases must not exist in manifest');

  // Every advertised tool must have a handler somewhere.
  const undispatched = manifestTools.filter((name) => !dispatchable.has(name));
  assert.deepStrictEqual(undispatched, [], `Advertised tools without a handler: ${undispatched.join(', ')}`);

  const { listToolSchemas } = require(path.join(SRC_DIR, '..', 'dist', 'src', 'file_tools_router.js'));
  const listedNames = listToolSchemas().map((t) => t.name);

  // Table presence is not dispatchability: a name can be advertised and still
  // answer "Unknown tool" (image_search did exactly that). Resolve each listed
  // tool against the router tables and the tool_dispatch branches, statically, so
  // the check cannot trigger a real tool run.
  const dispatchSource = fs.readFileSync(path.join(SRC_DIR, 'mcp', 'tool_dispatch.ts'), 'utf-8');
  const dispatchNames = new Set(
    [...dispatchSource.matchAll(/'([a-z][a-z0-9_]{2,})'/g)].map((m) => m[1])
  );
  const unresolved = listedNames.filter((name) => !dispatchable.has(name) && !dispatchNames.has(name));
  assert.deepStrictEqual(unresolved, [], `Advertised tools with no dispatch path: ${unresolved.join(', ')}`);
  assert.deepStrictEqual(new Set(listedNames), new Set(manifestTools), 'tools/list must advertise all 58 manifest tools');

  const serverContent = fs.readFileSync(serverJsPath, 'utf-8');
  assert.ok(serverContent.includes('review'), 'Workflow review gate must be in server.js');
  assert.ok(!dispatchable.has('search_file'), 'search_file must not be dispatched by the file tools router');

  // Check required docs
  const legacyDocDir = path.join(DOC_DIR, 'archive', 'security-compliance');
  const missingDocs = [
    ...LIVE_DOCS.filter(d => !fs.existsSync(path.join(ROOT_DIR, d))),
    ...LEGACY_DOCS.filter(f => !fs.existsSync(path.join(legacyDocDir, f))).map(f => `archive/security-compliance/${f}`)
  ];
  assert.strictEqual(missingDocs.length, 0, `Missing required docs: ${missingDocs.join(', ')}`);

  // Check local links
  const brokenLinks = checkLocalLinks();
  assert.strictEqual(brokenLinks.length, 0, `Broken local links found: ${brokenLinks.join(', ')}`);

  // Check README.md
  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf-8');
  assert.ok(
    readme.includes('andycungkrinx91.konoha-bridge-master-universal'),
    'README must document master extension path'
  );
  // konoha init demonstrably creates ~/.cursor/skills, so the README must
  // document it as a mirror root rather than deny it.
  assert.ok(
    readme.includes('~/.cursor/skills'),
    'README must document ~/.cursor/skills as a mirror root'
  );

  // Check ARCHITECTURE.md
  const archContent = fs.readFileSync(path.join(DOC_DIR, 'ARCHITECTURE.md'), 'utf-8');
  const expectedTools = [
    'find_skill', 'list_skills', 'get_skill', 'optimize_report',
    'build_from_source', 'build_from_text', 'web_search',
    'website_ai_detector', 'qa_codify', 'qa_e2e_run',
    'sannin', 'kage', 'jonin', 'anbu', 'chunin', 'tokubetsu_jonin', 'genin'
  ];
  for (const t of expectedTools) {
    assert.ok(archContent.includes(t), `ARCHITECTURE.md missing tool: ${t}`);
  }

  const expectedAgents = ['kage', 'jonin', 'anbu', 'chunin', 'tokubetsu-jonin', 'genin', 'sannin'];
  for (const a of expectedAgents) {
    assert.ok(archContent.toLowerCase().includes(a), `ARCHITECTURE.md missing agent: ${a}`);
  }

  // Check BENCHMARK.md
  const benchContent = fs.readFileSync(path.join(DOC_DIR, 'BENCHMARK.md'), 'utf-8');
  assert.ok(benchContent.length >= 500, 'BENCHMARK.md seems too short');

  // Check TROUBLESHOOTING.md
  const troubleContent = fs.readFileSync(path.join(DOC_DIR, 'TROUBLESHOOTING.md'), 'utf-8');
  const knownSections = ['database', 'bridge', 'indexing', 'skill', 'agent'];
  for (const s of knownSections) {
    assert.ok(troubleContent.toLowerCase().includes(s), `TROUBLESHOOTING.md missing section: ${s}`);
  }

  // Check SETUP-IDE.md & SETUP-CURSOR.md
  for (const f of ['SETUP-IDE.md', 'SETUP-CURSOR.md']) {
    const content = fs.readFileSync(path.join(DOC_DIR, f), 'utf-8');
    for (const t of ['read_file_head', 'read_file_range', 'file_info', 'token_efficient_grep']) {
      assert.ok(content.includes(t), `${f} missing tool: ${t}`);
    }
  }

  // Check Canonical TypeScript source path currency in LIVE_DOCS
  const PRESERVED_JS = new Set([
    'bin/lib/yaml_utils.js',
    'src/mcp/discipline_contract.js',
    'src/workflow/sannin-orchestrator/workflow_reminder.js',
    'src/workflow/yamanaka/state_annotation.js'
  ]);
  const staleJsPaths: string[] = [];
  const jsPathRe = /(?<![A-Za-z0-9_./-])(?:src|bin)\/[a-zA-Z0-9_\-\/]+\.js(?![a-zA-Z0-9_])/g;
  for (const rel of LIVE_DOCS) {
    const full = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(full)) continue;
    const content = fs.readFileSync(full, 'utf8');
    let m;
    while ((m = jsPathRe.exec(content)) !== null) {
      if (PRESERVED_JS.has(m[0])) continue;
      const ts = m[0].replace(/\.js$/, '.ts');
      if (fs.existsSync(path.join(ROOT_DIR, ts))) {
        staleJsPaths.push(`${rel} references stale ${m[0]} (use canonical ${ts})`);
      }
    }
  }
  assert.strictEqual(staleJsPaths.length, 0, `Stale .js references found:\n${staleJsPaths.join('\n')}`);

  // Regression guard: ensure no stale 83-98% / 80-98% product claim remains in active surfaces.
  const staleClaimRe = /(?:83|80)\s*%?\s*(?:[-–—]{1,2}|to|and)\s*98\s*(?:%|%25|percent)/i;
  const claimSurfaces = [
    ...LIVE_DOCS,
    'package.json',
    'bin/commands/help.ts',
    'bin/commands/init.ts',
    'bin/lib/format.ts',
    'packages/adapters/src/telegram/notifier.ts',
    'packages/adapters/src/telegram/poller.ts',
    'docs/MANUAL.md',
    'docs/README.md',
    'docs/SETUP-WEB-UI.md',
    'docs/architecture/CAPABILITY-MAP.md',
    'docs/architecture/TOKEN-BASELINE.md',
    '.agents/dev-skills/konoha-maintenance/references/architecture.md',
    '.agents/dev-skills/konoha-maintenance/references/benchmark.md',
    '.agents/dev-skills/konoha-maintenance/references/invariants.md',
    'tests/snapshots/post/cli_doctor.txt',
    'tests/snapshots/post/cli_help.txt',
    'tests/snapshots/post/cli_status.txt',
    'tests/snapshots/pre/cli_help.txt'
  ];
  const staleClaims: string[] = [];
  for (const rel of claimSurfaces) {
    const full = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(full)) continue;
    const text = fs.readFileSync(full, 'utf8');
    const match = text.match(staleClaimRe);
    if (match) {
      staleClaims.push(`${rel} contains stale claim "${match[0]}"`);
    }
  }
  assert.strictEqual(staleClaims.length, 0, `Stale 83-98% / 80-98% claims found:\n${staleClaims.join('\n')}`);

  // Regression guard: retired MCP aliases must not appear in docs, archives, changelog, maintenance refs, or Web UI docs data.
  const retiredAliasRe = /\b(?:find_skills|build_with_image_design)\b/;
  const liveAliasSurfaces = new Set<string>([
    ...LIVE_DOCS,
    'CHANGELOG.md',
    'docs/MANUAL.md',
    'docs/README.md',
    'docs/SETUP-WEB-UI.md',
    'docs/architecture/CAPABILITY-MAP.md',
    'docs/architecture/TOKEN-BASELINE.md',
    'docs/archive/reviews/SUGGESTION.md',
    '.agents/dev-skills/konoha-maintenance/references/architecture.md',
    '.agents/dev-skills/konoha-maintenance/references/benchmark.md',
    '.agents/dev-skills/konoha-maintenance/references/docs.md',
    '.agents/dev-skills/konoha-maintenance/references/invariants.md',
    'apps/web/src/lib/features/docs/docsData.ts',
    ...LEGACY_DOCS.map((f) => `docs/archive/security-compliance/${f}`)
  ]);
  const retiredDocHits: string[] = [];
  for (const rel of liveAliasSurfaces) {
    const full = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(full)) continue;
    const text = fs.readFileSync(full, 'utf8');
    const match = text.match(retiredAliasRe);
    if (match) {
      retiredDocHits.push(`${rel} mentions retired alias "${match[0]}"`);
    }
  }
  assert.strictEqual(retiredDocHits.length, 0, `Retired MCP aliases found in live docs:\n${retiredDocHits.join('\n')}`);

  // Regression guard: every scripts/*, tests/*, src/*, packages/* reference in active docs must resolve on disk.
  const bannerIssues = verifyHistoricalAllowlistBanners(ROOT_DIR);
  assert.deepStrictEqual(bannerIssues, [], `Historical allowlist banner errors:\n${bannerIssues.join('\n')}`);

  const activeScan = findBrokenActiveDocPaths(ROOT_DIR);
  assert.ok(activeScan.checkedFiles >= 20, `Expected active doc scan across docs/, got ${activeScan.checkedFiles} files`);
  assert.deepStrictEqual(
    activeScan.missing.map((m: { file: string; line: number; refPath: string }) => `${m.file}:${m.line} -> ${m.refPath}`),
    [],
    `Missing repo paths referenced in active docs:\n${activeScan.missing.map((m: { file: string; line: number; refPath: string }) => `  ${m.file}:${m.line} -> ${m.refPath}`).join('\n')}`
  );

  // Induced-failure self-test: guard must reject nonexistent path references in active docs.
  const syntheticCheck = findBrokenActiveDocPaths(ROOT_DIR, [
    {
      relPath: 'docs/SYNTHETIC-ACTIVE-DOC.md',
      content: 'Broken refs: `src/nonexistent/phantom_module.ts` and `tests/test_nonexistent_phantom.ts`.'
    }
  ]);
  assert.strictEqual(
    syntheticCheck.missing.length,
    2,
    `Active-doc path guard must fail on nonexistent paths (got ${syntheticCheck.missing.length})`
  );

  // Regression guard: active docs must reflect ~/.konoha/dist/src/ and legacy prune/quarantine rules rather than flat-mirror invariants.
  const staleRuntimeClaims = findStaleRuntimeLayoutClaims(ROOT_DIR);
  assert.deepStrictEqual(
    staleRuntimeClaims,
    [],
    `Stale runtime-layout claims found in active docs:\n${staleRuntimeClaims.join('\n')}`
  );

  const setupMcpClients = fs.readFileSync(path.join(DOC_DIR, 'SETUP-MCP-CLIENTS.md'), 'utf8');
  const legacyFlatDirs = parseLegacyFlatRuntimeDirs(ROOT_DIR);
  assert.ok(legacyFlatDirs.length >= 10, `Expected LEGACY_FLAT_RUNTIME_DIRS entries, got ${legacyFlatDirs.length}`);
  assert.ok(
    setupMcpClients.includes('~/.konoha/dist/src/'),
    'docs/SETUP-MCP-CLIENTS.md must document ~/.konoha/dist/src/ runtime layout'
  );
  assert.ok(
    setupMcpClients.includes('dist/src/file_tools_launcher.js'),
    'docs/SETUP-MCP-CLIENTS.md must point MCP configs at ~/.konoha/dist/src/file_tools_launcher.js'
  );
  assert.ok(
    setupMcpClients.includes('~/.konoha/backups/legacy-runtime-<timestamp>/'),
    'docs/SETUP-MCP-CLIENTS.md must document quarantine to ~/.konoha/backups/legacy-runtime-<timestamp>/'
  );
  for (const dirName of legacyFlatDirs) {
    assert.ok(
      new RegExp(`\\b${dirName}\\b`).test(setupMcpClients),
      `docs/SETUP-MCP-CLIENTS.md must reflect pruned LEGACY_FLAT_RUNTIME_DIRS entry "${dirName}"`
    );
  }

  // Induced-failure self-test: prove the runtime-layout guard rejects pre-fix docs/SETUP-MCP-CLIENTS.md prose and launcher path.
  const preFixSetupMcpSnippet = [
    '> **Runtime layout invariant**: `~/.konoha/mcp/`, `~/.konoha/file_tools/`, and `~/.konoha/workflow/` are **valid** and required when present — the deployed `file_tools_router.js` requires `./mcp/runtime_state` and `./workflow/qa-automation/qa_tools` from the runtime root. Only *flattened* mirrors (loose files with the nested directories missing) are invalid; `konoha doctor --yes` purges exactly those and leaves intact trees alone. `~/.konoha/src/` is mirrored in full, so `~/.konoha/src/mcp/langgraph/nodes/*.js` must exist and load.',
    'args = ["/home/<user>/.konoha/file_tools_launcher.js"]'
  ].join('\n');
  const inducedRuntimeHits = findStaleRuntimeLayoutClaims(ROOT_DIR, [
    { relPath: 'docs/SETUP-MCP-CLIENTS.md', content: preFixSetupMcpSnippet }
  ]);
  assert.ok(
    inducedRuntimeHits.length >= 4,
    `Runtime-layout guard must catch stale claims and root launcher path (got ${inducedRuntimeHits.length}: ${inducedRuntimeHits.join('; ')})`
  );

  console.log(`✓ Active-doc path & runtime-layout guards verified (${activeScan.checkedFiles} files, ${activeScan.checkedRefs} path refs, 0 stale claims; induced-failure caught ${inducedRuntimeHits.length} violations).`);
  console.log('✓ All documentation is consistent with source code.');
}

if (require.main === module) {
  run().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
