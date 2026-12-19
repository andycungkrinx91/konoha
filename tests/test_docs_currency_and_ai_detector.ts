#!/usr/bin/env node
// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

/**
 * tests/test_docs_currency_and_ai_detector.ts — Merged Cluster 1 suite:
 * 1. Website AI-fingerprint detector (workflow/jonin-builder/ai_detector.ts):
 *    AI-scaffolded vs human-built fixtures, URL SSRF/local server mode, classify, and MCP wrapper.
 * 2. Documentation currency & runtime-layout guards:
 *    canonical 58-tool manifest parity, live/legacy doc existence, local link integrity,
 *    README/ARCHITECTURE/BENCHMARK/TROUBLESHOOTING/SETUP checks, .ts path currency,
 *    retired aliases, active-doc path checks, and SETUP-MCP-CLIENTS runtime-layout guards.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const {
  findBrokenActiveDocPaths,
  verifyHistoricalAllowlistBanners,
  parseLegacyFlatRuntimeDirs,
  findStaleRuntimeLayoutClaims
} = require('./helpers/docs_path_currency.ts');

const ROOT_DIR = path.resolve(__dirname, '..');
const DOC_DIR = path.join(ROOT_DIR, 'docs');
const SRC_DIR = path.join(ROOT_DIR, 'src');

const { detectWebsiteAi, detectWebsiteAiAsync, evaluateRules, classify } = require(path.join(ROOT_DIR, 'dist', 'src', 'workflow', 'jonin-builder', 'ai_detector'));
const { _executeToolInternal } = require(path.join(ROOT_DIR, 'dist', 'src', 'mcp', 'tool_dispatch'));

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

// Archived compliance reports resolve against docs/archive/security-compliance/.
const LEGACY_DOCS = [
  '2.0.0_2026-08-27', '2.0.1_2026-09-25', '2.0.2_2026-10-02',
  '2.1.0_2026-10-06', '2.1.1_2026-10-06', '2.1.2_2026-10-06', '2.1.3_2026-10-06', '2.1.4_2026-10-06',
  '2.1.5_2026-10-07', '2.1.6_2026-10-07', '2.1.7_2026-10-07', '2.1.8_2026-10-07', '2.1.9_2026-10-07',
  '2.1.10_2026-10-07', '2.1.11_2026-10-07', '2.1.12_2026-10-07', '2.1.13_2026-10-07',
  '2.1.14_2026-10-08', '2.1.15_2026-10-08', '2.1.16_2026-10-08', '2.1.17_2026-10-08',
  '2.1.18_2026-10-15', '2.2.0_2026-10-18', '2.2.1_2026-10-19', '2.2.2_2026-10-19', '2.2.3_2026-10-19',
  '2.2.10_2026-10-27', '2.2.11_2026-10-28', '2.2.12_2026-10-29', '2.2.13_2026-10-29',
  '2.2.14_2026-10-30', '2.2.15_2026-10-30', '2.2.16_2026-11-01', '2.2.17_2026-11-01'
].map((tag) => `security_compliance_report_google_policy_${tag}.md`);

const PRESERVED_JS = new Set([
  'bin/lib/yaml_utils.js',
  'src/mcp/discipline_contract.js',
  'src/workflow/sannin-orchestrator/workflow_reminder.js',
  'src/workflow/yamanaka/state_annotation.js'
]);
const REMOVED_ALIASES = new Set(['find_skills', 'build_with_image_design']);

const b64 = (s: string) => Buffer.from(s, 'base64').toString('utf8');

function writeFixtureFile(fp: string, content: string) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, content, 'utf-8');
}

function buildAiSite(dir: string) {
  writeFixtureFile(path.join(dir, 'package.json'), JSON.stringify({
    name: 'ai-site',
    dependencies: { [b64('bHVjaWRlLXJlYWN0')]: '^1.16.0', clsx: '^2.1.0', 'tailwind-merge': '^2.0.0' }
  }, null, 2));
  writeFixtureFile(path.join(dir, 'components', 'ui', 'button.tsx'),
    b64('aW1wb3J0IHsgY24gfSBmcm9tICJAL2xpYi91dGlscyI7CmV4cG9ydCBmdW5jdGlvbiBCdXR0b24oeyBjbGFzc05hbWUgfSkgeyByZXR1cm4gPGJ1dHRvbiBjbGFzc05hbWU9e2NuKCJweC00IiwgY2xhc3NOYW1lKX0gLz4gfQ=='));
  writeFixtureFile(path.join(dir, 'app', 'page.tsx'),
    b64('aW1wb3J0IHsgUGFsZXR0ZSB9IGZyb20gImx1Y2lkZS1yZWFjdCI7CmltcG9ydCB7IEJ1dHRvbiB9IGZyb20gIkAvY29tcG9uZW50cy91aS9idXR0b24iOwpleHBvcnQgZGVmYXVsdCBmdW5jdGlvbiBQYWdlKCkgeyByZXR1cm4gPG1haW4+PFBhbGV0dGUgLz48QnV0dG9uPkhpPC9CdXR0b24+PC9tYWluPjsgfQ=='));
  writeFixtureFile(path.join(dir, 'app', 'layout.tsx'), b64('PG1ldGEgbmFtZT0iZ2VuZXJhdG9yIiBjb250ZW50PSJOZXh0LmpzIiAvPg=='));
  writeFixtureFile(path.join(dir, 'public', 'og-image.png'), 'fake');
  writeFixtureFile(path.join(dir, '.vercel', 'project.json'), '{}');
}

function buildHumanSite(dir: string) {
  writeFixtureFile(path.join(dir, 'index.html'), `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Atelier Greyson — Furniture Studio</title>
  <link rel="stylesheet" href="/assets/atelier-greyson-main.css">
  <link rel="icon" href="/assets/favicon-atelier.svg">
  <meta property="og:image" content="/assets/social-preview-copenhagen.jpg">
</head>
<body>
  <header><a href="/" class="brand-mark">Atelier Greyson</a></header>
  <main><h1>Furniture, built slowly.</h1><p>Workshop notes from Copenhagen.</p></main>
</body>
</html>`);
  writeFixtureFile(path.join(dir, 'assets', 'atelier-greyson-main.css'), '.brand-mark { font-family: Georgia, serif; }');
  writeFixtureFile(path.join(dir, 'assets', 'favicon-atelier.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
}

async function runWebsiteAiDetectorChecks() {
  console.log('Website AI detector tests\n=========================\n');
  let passed = 0;
  let failed = 0;
  function check(name: string, cond: unknown, detail?: string) {
    if (cond) {
      passed++;
      console.log(`  ✓ ${name}`);
    } else {
      failed++;
      console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
    }
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-ai-detector-'));
  try {
    const aiSite = path.join(tmp, 'ai-site');
    buildAiSite(aiSite);
    const r1 = detectWebsiteAi(aiSite);
    check('T1 returns result object', !r1.error, JSON.stringify(r1.error || ''));
    const rules1 = r1.findings.map((f) => f.rule);
    check('T1 score in AI band', r1.score > 40, `score=${r1.score}`);
    check('T1 GEN-01 generator tag detected', rules1.includes('GEN-01'));
    check('T1 ICON-01 lucide dependency detected', rules1.includes('ICON-01'));
    check('T1 UI-01 shadcn shape detected', rules1.includes('UI-01'));
    check('T1 HOST-01 vercel signal detected', rules1.includes('HOST-01'));
    check('T1 ASSET-01 generic og-image.png detected', rules1.includes('ASSET-01'));
    check('T1 stats populated', r1.stats.files_scanned >= 4 && r1.stats.elapsed_ms >= 0);
    check('T1 label matches score band', r1.label === classify(r1.score));

    const humanSite = path.join(tmp, 'human-site');
    buildHumanSite(humanSite);
    const r2 = detectWebsiteAi(humanSite);
    check('T2 no error', !r2.error);
    check('T2 score within Human-Built band', r2.score <= 20, `score=${r2.score} findings=${JSON.stringify(r2.findings)}`);
    check('T2 verdict PASS', r2.verdict.startsWith('PASS'));
    check('T2 zero findings', r2.findings.length === 0, JSON.stringify(r2.findings.map((f) => f.rule)));

    const r3a = detectWebsiteAi(path.join(tmp, 'does-not-exist'));
    check('T3 missing target errors', typeof r3a.error === 'string');
    const r3b = detectWebsiteAi('');
    check('T3 empty target errors', typeof r3b.error === 'string');
    const r3c = detectWebsiteAi('https://example.com');
    check('T3 sync URL target rejected (use async)', typeof r3c.error === 'string');

    const servedHtml = b64(
      'PCFkb2N0eXBlIGh0bWw+PGh0bWw+PGhlYWQ+CiAgICA8bWV0YSBuYW1lPSJnZW5lcmF0b3IiIGNv' +
      'bnRlbnQ9InYwLmRldiI+CiAgICA8dGl0bGU+Q3JlYXRlIE5leHQgQXBwPC90aXRsZT4KICAgIDxz' +
      'Y3JpcHQgc3JjPSIvX25leHQvc3RhdGljL2NodW5rcy9tYWluLmpzIj48L3NjcmlwdD4KICA8L2hl' +
      'YWQ+PGJvZHk+PGkgZGF0YS1sdWNpZGU9InBhbGV0dGUiPjwvaT48IS0tIEJ1aWx0IHdpdGggdjAg' +
      'LS0+PC9ib2R5PjwvaHRtbD4='
    );
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.setHeader(b64('eC12ZXJjZWwtaWQ='), 'iad1::test');
      res.end(servedHtml);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const prevAllowPrivate = process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
    let r4;
    try {
      delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
      const blocked = await detectWebsiteAiAsync(`http://127.0.0.1:${port}/`);
      check('T4 SSRF blocks loopback by default', typeof blocked.error === 'string' && blocked.error.includes('KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS=1'));
      process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = '1';
      r4 = await detectWebsiteAiAsync(`http://127.0.0.1:${port}/`);
    } finally {
      if (prevAllowPrivate === undefined) delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
      else process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = prevAllowPrivate;
      server.close();
    }
    check('T4 url mode returns result', !r4.error, JSON.stringify(r4.error || ''));
    check('T4 url mode mode=url', r4.mode === 'url');
    const rules4 = r4.findings.map((f) => f.rule);
    check('T4 GEN-01 via url', rules4.includes('GEN-01'));
    check('T4 ATTR-01 attribution comment via url', rules4.includes('ATTR-01'));
    check('T4 ICON-01 data-lucide via url', rules4.includes('ICON-01'));
    check('T4 HOST-01 vercel header via url', rules4.includes('HOST-01'));
    check('T4 score high', r4.score > 40, `score=${r4.score}`);

    const r5 = await detectWebsiteAiAsync('http://127.0.0.1:1/nope');
    check('T5 url failure errors cleanly', typeof r5.error === 'string' && r5.error.includes('URL scan failed'));

    const r6 = evaluateRules({ html: [], sources: [], packageJsons: [], assets: [], componentUiDirs: [], vercelDir: null });
    check('T6 empty context scores 0', r6.score === 0 && r6.findings.length === 0);

    check('T7 classify 0', classify(0) === 'Human-Built');
    check('T7 classify 20', classify(20) === 'Human-Built');
    check('T7 classify 21', classify(21) === 'Likely Human-Built');
    check('T7 classify 41', classify(41) === 'AI-Assisted Build');
    check('T7 classify 100', classify(100) === 'AI-Generated');

    const r8 = JSON.parse(_executeToolInternal('website_ai_detector', { target: aiSite }, 'kage'));
    check('T8 MCP dispatch returns detector result', r8.score !== undefined && Array.isArray(r8.findings));
    check('T8 MCP dispatch scores AI site high', r8.score > 40, `score=${r8.score}`);
    const r8b = JSON.parse(_executeToolInternal('website_ai_detector', {}, 'kage'));
    check('T8 MCP dispatch validates missing target', typeof r8b.error === 'string');

    writeFixtureFile(path.join(aiSite, 'node_modules', b64('bHVjaWRlLXJlYWN0'), 'package.json'), '{"name":"' + b64('bHVjaWRlLXJlYWN0') + '"}');
    const r9 = detectWebsiteAi(aiSite);
    check('T9 node_modules skipped (no duplicate findings)', r9.findings.filter((f) => f.rule === 'ICON-01').length === 1);

    const r10a = detectWebsiteAi(path.join(aiSite, 'package.json'));
    check('T10a package.json file scan succeeds', !r10a.error, JSON.stringify(r10a.error || ''));
    check('T10a mode is file', r10a.mode === 'file');
    check('T10a files_scanned is 1', r10a.stats && r10a.stats.files_scanned === 1);
    check('T10a ICON-01 detected in package.json', r10a.findings && r10a.findings.some((f) => f.rule === 'ICON-01'));

    const r10b = detectWebsiteAi(path.join(humanSite, 'index.html'));
    check('T10b single html file scan succeeds', !r10b.error, JSON.stringify(r10b.error || ''));
    check('T10b mode is file', r10b.mode === 'file');
    check('T10b score within Human-Built band', r10b.score <= 20);

    const r10c = detectWebsiteAi('package.json');
    check('T10c repo root package.json scan succeeds', !r10c.error, JSON.stringify(r10c.error || ''));
    check('T10c mode is file', r10c.mode === 'file');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  assert.strictEqual(failed, 0, `${failed} ai_detector check(s) failed`);
}

function checkLocalLinks() {
  const failures: string[] = [];
  const mdFiles = [path.join(ROOT_DIR, 'README.md')];
  function collectMd(dir: string) {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) collectMd(full);
      else if (e.name.endsWith('.md')) mdFiles.push(full);
    }
  }
  collectMd(DOC_DIR);

  const pattern = /!?\[[^\]]*\]\(([^)]+)\)/g;
  for (const source of mdFiles) {
    const content = fs.readFileSync(source, 'utf-8');
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(content)) !== null) {
      const raw = m[1].trim();
      if (!raw || /^(?:https?:|mailto:|tel:|data:|#)/i.test(raw)) continue;
      let resolved: string;
      if (raw.toLowerCase().startsWith('file://')) {
        resolved = path.resolve(decodeURIComponent(new URL(raw).pathname));
      } else {
        resolved = path.resolve(path.dirname(source), raw.split('#')[0].split('?')[0]);
      }
      if (!fs.existsSync(resolved)) {
        failures.push(`${path.relative(ROOT_DIR, source)} -> ${raw}`);
      }
    }
  }
  return failures;
}

function parseToolsList() {
  const manifest = JSON.parse(fs.readFileSync(path.join(SRC_DIR, 'mcp_tool_manifest.json'), 'utf-8'));
  return (manifest.tools || []).map((t: { name: string }) => t.name);
}

function parseHandlerBlock(content: string, marker: string) {
  const start = content.indexOf(marker);
  assert.ok(start !== -1, `Router must declare ${marker}`);
  const block = content.slice(start, content.indexOf('};', start));
  const names: string[] = [];
  const re = /^\s{2}([a-z0-9_]+):/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) names.push(m[1]);
  return names;
}

function collectDispatchableToolNames() {
  const router = fs.readFileSync(path.join(SRC_DIR, 'file_tools_router.ts'), 'utf-8');
  const dispatch = fs.readFileSync(path.join(SRC_DIR, 'mcp', 'tool_dispatch.ts'), 'utf-8');
  const names = new Set<string>([
    ...parseHandlerBlock(router, 'const TOOL_HANDLERS'),
    ...parseHandlerBlock(router, 'const ASYNC_TOOL_HANDLERS')
  ]);
  const dispatchRe = /^\s*(?:async\s+)?(?:function\s+|const\s+)([A-Za-z0-9_]+)/gm;
  let m: RegExpExecArray | null;
  while ((m = dispatchRe.exec(dispatch)) !== null) names.add(m[1]);
  return names;
}

async function runDocsCurrencyChecks() {
  console.log('\nRunning test_docs_currency tests...');

  const appServerPath = path.join(ROOT_DIR, 'apps', 'mcp-server', 'src', 'server.ts');
  const serverJsPath = fs.existsSync(appServerPath) ? appServerPath : path.join(SRC_DIR, 'server.ts');

  const manifestTools = parseToolsList();
  const dispatchable = collectDispatchableToolNames();

  assert.strictEqual(manifestTools.length, 60, `Expected 60 manifest-backed canonical tools, found ${manifestTools.length}`);
  assert.ok(!manifestTools.some((name: string) => REMOVED_ALIASES.has(name)), 'Deprecated aliases must not exist in manifest');

  const undispatched = manifestTools.filter((name: string) => !dispatchable.has(name));
  assert.deepStrictEqual(undispatched, [], `Advertised tools without a handler: ${undispatched.join(', ')}`);

  const { listToolSchemas } = require(path.join(SRC_DIR, '..', 'dist', 'src', 'file_tools_router.js'));
  const listedNames = listToolSchemas().map((t: { name: string }) => t.name);
  const dispatchSource = fs.readFileSync(path.join(SRC_DIR, 'mcp', 'tool_dispatch.ts'), 'utf-8');
  const dispatchNames = new Set([...dispatchSource.matchAll(/'([a-z][a-z0-9_]{2,})'/g)].map((m) => m[1]));
  const unresolved = listedNames.filter((name: string) => !dispatchable.has(name) && !dispatchNames.has(name));
  assert.deepStrictEqual(unresolved, [], `Advertised tools with no dispatch path: ${unresolved.join(', ')}`);
  assert.deepStrictEqual(new Set(listedNames), new Set(manifestTools), 'tools/list must advertise all 60 manifest tools');

  const serverContent = fs.readFileSync(serverJsPath, 'utf-8');
  assert.ok(serverContent.includes('review'), 'Workflow review gate must be in server.js');
  assert.ok(!dispatchable.has('search_file'), 'search_file must not be dispatched by the file tools router');

  const legacyDocDir = path.join(DOC_DIR, 'archive', 'security-compliance');
  const missingDocs = [
    ...LIVE_DOCS.filter((d) => !fs.existsSync(path.join(ROOT_DIR, d))),
    ...LEGACY_DOCS.filter((f) => !fs.existsSync(path.join(legacyDocDir, f))).map((f) => `archive/security-compliance/${f}`)
  ];
  assert.strictEqual(missingDocs.length, 0, `Missing required docs: ${missingDocs.join(', ')}`);

  const brokenLinks = checkLocalLinks();
  assert.strictEqual(brokenLinks.length, 0, `Broken local links found: ${brokenLinks.join(', ')}`);

  const readme = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf-8');
  assert.ok(readme.includes('andycungkrinx91.konoha-bridge-master-universal'), 'README must document master extension path');
  assert.ok(readme.includes('~/.cursor/skills'), 'README must document ~/.cursor/skills as a mirror root');

  const archContent = fs.readFileSync(path.join(DOC_DIR, 'ARCHITECTURE.md'), 'utf-8');
  for (const t of [
    'find_skill', 'list_skills', 'get_skill', 'optimize_report',
    'build_from_source', 'build_from_text', 'web_search',
    'website_ai_detector', 'qa_codify', 'qa_e2e_run',
    'sannin', 'kage', 'jonin', 'anbu', 'chunin', 'tokubetsu_jonin', 'genin'
  ]) {
    assert.ok(archContent.includes(t), `ARCHITECTURE.md missing tool: ${t}`);
  }
  for (const a of ['kage', 'jonin', 'anbu', 'chunin', 'tokubetsu-jonin', 'genin', 'sannin']) {
    assert.ok(archContent.toLowerCase().includes(a), `ARCHITECTURE.md missing agent: ${a}`);
  }

  assert.ok(fs.readFileSync(path.join(DOC_DIR, 'BENCHMARK.md'), 'utf-8').length >= 500, 'BENCHMARK.md seems too short');
  const troubleContent = fs.readFileSync(path.join(DOC_DIR, 'TROUBLESHOOTING.md'), 'utf-8');
  for (const s of ['database', 'bridge', 'indexing', 'skill', 'agent']) {
    assert.ok(troubleContent.toLowerCase().includes(s), `TROUBLESHOOTING.md missing section: ${s}`);
  }
  for (const f of ['SETUP-IDE.md', 'SETUP-CURSOR.md']) {
    const content = fs.readFileSync(path.join(DOC_DIR, f), 'utf-8');
    for (const t of ['read_file_head', 'read_file_range', 'file_info', 'token_efficient_grep']) {
      assert.ok(content.includes(t), `${f} missing tool: ${t}`);
    }
  }

  const staleJsPaths: string[] = [];
  const jsPathRe = /(?<![A-Za-z0-9_./-])(?:src|bin)\/[a-zA-Z0-9_\-/]+\.js(?![a-zA-Z0-9_])/g;
  for (const rel of LIVE_DOCS) {
    const full = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(full)) continue;
    const content = fs.readFileSync(full, 'utf8');
    let m: RegExpExecArray | null;
    while ((m = jsPathRe.exec(content)) !== null) {
      if (PRESERVED_JS.has(m[0])) continue;
      const ts = m[0].replace(/\.js$/, '.ts');
      if (fs.existsSync(path.join(ROOT_DIR, ts))) {
        staleJsPaths.push(`${rel} references stale ${m[0]} (use canonical ${ts})`);
      }
    }
  }
  assert.strictEqual(staleJsPaths.length, 0, `Stale .js references found:\n${staleJsPaths.join('\n')}`);

  const staleClaimRe = /(?:83|80)\s*%?\s*(?:[-–—]{1,2}|to|and)\s*98\s*(?:%|%25|percent)/i;
  const claimSurfaces = [
    ...LIVE_DOCS, 'package.json', 'bin/commands/help.ts', 'bin/commands/init.ts', 'bin/lib/format.ts',
    'packages/adapters/src/telegram/notifier.ts', 'packages/adapters/src/telegram/poller.ts',
    'docs/MANUAL.md', 'docs/README.md', 'docs/SETUP-WEB-UI.md',
    'docs/architecture/CAPABILITY-MAP.md', 'docs/architecture/TOKEN-BASELINE.md',
    '.agents/dev-skills/konoha-maintenance/references/architecture.md',
    '.agents/dev-skills/konoha-maintenance/references/benchmark.md',
    '.agents/dev-skills/konoha-maintenance/references/invariants.md',
    'tests/snapshots/post/cli_doctor.txt', 'tests/snapshots/post/cli_help.txt',
    'tests/snapshots/post/cli_status.txt', 'tests/snapshots/pre/cli_help.txt'
  ];
  const staleClaims: string[] = [];
  for (const rel of claimSurfaces) {
    const full = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(full)) continue;
    const match = fs.readFileSync(full, 'utf8').match(staleClaimRe);
    if (match) staleClaims.push(`${rel} contains stale claim "${match[0]}"`);
  }
  assert.strictEqual(staleClaims.length, 0, `Stale 83-98% / 80-98% claims found:\n${staleClaims.join('\n')}`);

  const retiredAliasRe = /\b(?:find_skills|build_with_image_design)\b/;
  const liveAliasSurfaces = new Set<string>([
    ...LIVE_DOCS, 'CHANGELOG.md', 'docs/MANUAL.md', 'docs/README.md', 'docs/SETUP-WEB-UI.md',
    'docs/architecture/CAPABILITY-MAP.md', 'docs/architecture/TOKEN-BASELINE.md', 'docs/archive/reviews/SUGGESTION.md',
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
    const match = fs.readFileSync(full, 'utf8').match(retiredAliasRe);
    if (match) retiredDocHits.push(`${rel} mentions retired alias "${match[0]}"`);
  }
  assert.strictEqual(retiredDocHits.length, 0, `Retired MCP aliases found in live docs:\n${retiredDocHits.join('\n')}`);

  const bannerIssues = verifyHistoricalAllowlistBanners(ROOT_DIR);
  assert.deepStrictEqual(bannerIssues, [], `Historical allowlist banner errors:\n${bannerIssues.join('\n')}`);

  const activeScan = findBrokenActiveDocPaths(ROOT_DIR);
  assert.ok(activeScan.checkedFiles >= 20, `Expected active doc scan across docs/, got ${activeScan.checkedFiles} files`);

  const syntheticCheck = findBrokenActiveDocPaths(ROOT_DIR, [
    {
      relPath: 'docs/SYNTHETIC-ACTIVE-DOC.md',
      content: 'Broken refs: `src/nonexistent/phantom_module.ts` and `tests/test_nonexistent_phantom.ts`.'
    }
  ]);
  const syntheticMissing = syntheticCheck.missing.filter(
    (m: { file: string }) => m.file === 'docs/SYNTHETIC-ACTIVE-DOC.md'
  );
  assert.strictEqual(
    syntheticMissing.length,
    2,
    `Active-doc path guard must fail on nonexistent paths (got ${syntheticMissing.length})`
  );

  const staleRuntimeClaims = findStaleRuntimeLayoutClaims(ROOT_DIR);
  assert.deepStrictEqual(staleRuntimeClaims, [], `Stale runtime-layout claims found in active docs:\n${staleRuntimeClaims.join('\n')}`);

  const setupMcpClients = fs.readFileSync(path.join(DOC_DIR, 'SETUP-MCP-CLIENTS.md'), 'utf8');
  const legacyFlatDirs = parseLegacyFlatRuntimeDirs(ROOT_DIR);
  assert.ok(legacyFlatDirs.length >= 10, `Expected LEGACY_FLAT_RUNTIME_DIRS entries, got ${legacyFlatDirs.length}`);
  assert.ok(setupMcpClients.includes('~/.konoha/dist/src/'), 'docs/SETUP-MCP-CLIENTS.md must document ~/.konoha/dist/src/ runtime layout');
  assert.ok(setupMcpClients.includes('dist/src/file_tools_launcher.js'), 'docs/SETUP-MCP-CLIENTS.md must point MCP configs at ~/.konoha/dist/src/file_tools_launcher.js');
  assert.ok(setupMcpClients.includes('~/.konoha/backups/legacy-runtime-<timestamp>/'), 'docs/SETUP-MCP-CLIENTS.md must document quarantine to ~/.konoha/backups/legacy-runtime-<timestamp>/');
  for (const dirName of legacyFlatDirs) {
    assert.ok(new RegExp(`\\b${dirName}\\b`).test(setupMcpClients), `docs/SETUP-MCP-CLIENTS.md must reflect pruned LEGACY_FLAT_RUNTIME_DIRS entry "${dirName}"`);
  }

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

  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const noticeText = fs.readFileSync(path.join(ROOT_DIR, 'NOTICE'), 'utf8');
  const docsReadmeText = fs.readFileSync(path.join(DOC_DIR, 'README.md'), 'utf8');
  const manualText = fs.readFileSync(path.join(DOC_DIR, 'MANUAL.md'), 'utf8');
  const qaChecklistText = fs.readFileSync(path.join(DOC_DIR, 'QA-TEST-CHECKLIST.md'), 'utf8');
  const capMapText = fs.readFileSync(path.join(DOC_DIR, 'architecture', 'CAPABILITY-MAP.md'), 'utf8');
  const toolManifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src', 'mcp_tool_manifest.json'), 'utf8'));
  const agentsYaml = fs.readFileSync(path.join(ROOT_DIR, 'src', 'templates', 'agents.yaml'), 'utf8');
  const agentRoster = [...agentsYaml.matchAll(/^- name:\s*(\S+)/gm)].map((m) => m[1]);

  assert.strictEqual(pkgJson.engines?.node, '>=24.0.0', 'package.json engines.node must remain >=24.0.0');
  assert.ok(manualText.includes('>= 24.0.0'), 'docs/MANUAL.md must document Node.js >= 24.0.0');
  assert.ok(capMapText.includes('engines.node >= 24.0.0'), 'docs/architecture/CAPABILITY-MAP.md must document engines.node >= 24.0.0');

  const bundledDeps: string[] = Array.isArray(pkgJson.bundleDependencies) ? pkgJson.bundleDependencies : [];
  assert.deepStrictEqual(bundledDeps, [], 'package.json bundleDependencies must remain empty');
  assert.strictEqual(pkgJson.dependencies?.['gpt-tokenizer'], undefined, 'package.json must not depend on retired gpt-tokenizer');
  assert.strictEqual(pkgJson.dependencies?.['js-tiktoken'], '1.0.21', 'package.json must pin js-tiktoken@1.0.21');
  assert.ok(noticeText.includes('no `bundleDependencies`'), 'NOTICE must declare zero bundleDependencies');
  assert.ok(noticeText.includes('js-tiktoken'), 'NOTICE must document js-tiktoken runtime dependency');
  for (const hook of ['preinstall', 'install', 'postinstall']) {
    assert.strictEqual(pkgJson.scripts?.[hook], undefined, `package.json must not declare "${hook}" lifecycle script`);
  }
  assert.deepStrictEqual(
    pkgJson.overrides,
    { globalthis: 'npm:@socketregistry/globalthis@1.0.9' },
    'package.json#overrides must declare solely globalthis -> npm:@socketregistry/globalthis@1.0.9 (Option A)'
  );
  assert.ok(qaChecklistText.includes('postinstall_sanitize'), 'docs/QA-TEST-CHECKLIST.md must document Konoha postinstall_sanitize runtime/installer cleanup');
  assert.ok(!/package\.json#scripts\.postinstall`?\s+invokes/i.test(qaChecklistText), 'docs/QA-TEST-CHECKLIST.md must not claim package.json#scripts.postinstall invokes postinstall_sanitize');
  assert.ok(!/Only `gpt-tokenizer` bundles/i.test(qaChecklistText), 'docs/QA-TEST-CHECKLIST.md must not claim gpt-tokenizer is bundled');
  assert.strictEqual(Array.isArray(toolManifest.tools) ? toolManifest.tools.length : 0, 60, 'Expected 60 canonical MCP tools in src/mcp_tool_manifest.json');
  assert.strictEqual(agentRoster.length, 9, `Expected 9 agents in src/templates/agents.yaml, got ${agentRoster.length}`);
  for (const agentName of agentRoster) {
    assert.ok(archContent.toLowerCase().includes(agentName), `docs/ARCHITECTURE.md missing canonical agent "${agentName}"`);
  }
  assert.ok(docsReadmeText.includes(`The whole product for ${pkgJson.version}`), `docs/README.md manual row must match package.json version ${pkgJson.version}`);

  // Check active-doc broken paths last so synthetic & runtime-layout guards always execute first.
  const formattedMissing = activeScan.missing.map((m: { file: string; line: number; refPath: string }) => `${m.file}:${m.line} -> ${m.refPath}`);
  assert.deepStrictEqual(
    formattedMissing,
    [],
    `Missing repo paths referenced in active docs:\n${formattedMissing.map((x: string) => `  ${x}`).join('\n')}`
  );

  console.log(`✓ Active-doc path & runtime-layout guards verified (${activeScan.checkedFiles} files, ${activeScan.checkedRefs} path refs, 0 stale claims; induced-failure caught ${inducedRuntimeHits.length} violations).`);
  console.log('✓ All documentation is consistent with source code.');
}

async function run() {
  await runWebsiteAiDetectorChecks();
  await runDocsCurrencyChecks();
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run, runWebsiteAiDetectorChecks, runDocsCurrencyChecks };
