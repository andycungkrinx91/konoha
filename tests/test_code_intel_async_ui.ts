'use strict';

/**
 * Merged Cluster 3 suite: Svelte SFC & CLI/Web code-status UI checks, plus
 * async MCP Genin/Sannin WASM indexing, provenance/confidence, unresolved refs,
 * and git snapshot staleness verification.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { isolateHome } = require('./helpers/isolate_home.ts');
const { rmSyncWithRetry, tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const home = isolateHome();
fs.mkdirSync(home.konohaDir, { recursive: true });
process.env.KONOHA_HOME = home.konohaDir;

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');

const db = require('../dist/src/db');
const router = require('../dist/src/file_tools_router');
const store = require('../dist/src/code_intel/store');
const capabilities = require('../dist/src/code_intel/capabilities');
const walker = require('../dist/src/code_intel/walker');
const parserWasm = require('../dist/src/code_intel/parser_wasm');
const indexer = require('../dist/src/code_intel/indexer');
const queryEngine = require('../dist/src/code_intel/query');
const tools = require('../dist/src/code_intel/tools');
const { retrieveUnifiedContextAsync } = require('../dist/src/code_intel/genin_retrieval');
const { runMcpAgentAsync } = require('../dist/src/mcp/memory_subagent_runner');
const { buildDelegationEnvelopeAsync } = require('../dist/src/mcp/sannin_router');
const { defaultManager: lspManager } = require('../dist/src/code_intel/lsp_manager');
const { getLabDbPath } = require('../dist/src/workflow/akatsuki/lab_db');
const { startWebServer } = require('../dist/src/web_server');

interface CodeCliHttpResponse {
  status: number | undefined;
  headers: Record<string, unknown>;
  data: Record<string, unknown>;
}

function httpRequest(options: Record<string, unknown>, body: unknown = null): Promise<CodeCliHttpResponse> {
  return new Promise<CodeCliHttpResponse>((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(data);
        } catch (_) {
          parsed = data;
        }
        resolve({ status: res.statusCode, headers: res.headers, data: parsed as Record<string, unknown> });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function writeRepo(repoDir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

function initGitRepo(root: string): void {
  execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: root, stdio: 'ignore' });
}

async function runSvelteAndStatusCli(): Promise<void> {
  console.log('\n=== 1. Svelte SFC Parsing & CLI/Web Code Status ===');
  const conn = db.getConnection(null, false);
  db.setupSchema(conn);
  const fkIndexes = conn
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_fk_code_%'")
    .all()
    .map((r: { name: string }) => r.name)
    .sort();
  assert.deepStrictEqual(fkIndexes, [
    'idx_fk_code_chunks_sym',
    'idx_fk_code_edges_dst_file',
    'idx_fk_code_edges_dst_sym',
    'idx_fk_code_edges_src_file',
    'idx_fk_code_edges_src_sym',
    'idx_fk_code_refs_target_sym'
  ]);
  let srv: { token: string; instance?: { stop(): Promise<void> } } | null = null;

  try {
    const sampleRepo = path.join(home.dir, 'sample-svelte-repo');
    writeRepo(sampleRepo, {
      'src/components/Widget.svelte': [
        '<script lang="ts">',
        "  export let title: string = 'Konoha';",
        '  export function formatMetric(value: number): string {',
        '    return `${title}:${value}`;',
        '  }',
        '</script>',
        '<div class="card">{formatMetric(42)}</div>',
        ''
      ].join('\n'),
      'src/components/Broken.svelte': [
        '<script>',
        '  export function brokenHandler( {',
        '    return 1;',
        '</script>',
        '<main>Broken fallback check</main>',
        ''
      ].join('\n'),
      'src/index.ts': 'export function bootService(port: number): number {\n  return port;\n}\n',
      'node_modules/pkg/ignored.ts': 'export const ignored = 1;\n',
      '.svelte-kit/generated/client/nodes/0.js': 'export const generated = 1;\n',
      'dist/bundle.js': 'export const bundled = 1;\n',
      'test-results/trace.js': 'export const trace = 1;\n',
      'playwright-report/report.js': 'export const report = 1;\n',
      '.vite/deps/chunk.js': 'export const viteDep = 1;\n',
      '.parcel-cache/cached.js': 'export const parcelCache = 1;\n',
      '.git/hooks/pre-commit.js': 'export const hook = 1;\n'
    });
    const realRepo = fs.realpathSync(sampleRepo);

    assert.strictEqual(capabilities.SUPPORTED_LANGUAGES.length, 16, 'SUPPORTED_LANGUAGES must remain 16');
    assert.strictEqual(capabilities.detectLanguageByPath('CodeIntel.svelte'), 'svelte');
    assert.strictEqual(capabilities.isIndexableLanguage('svelte'), true);
    assert.strictEqual(capabilities.isIndexableLanguage('typescript'), true);

    const walked = walker.walk(sampleRepo);
    const relPaths = walked.files.map((f: { relPath: string }) => f.relPath).sort();
    assert.deepStrictEqual(relPaths, [
      'src/components/Broken.svelte',
      'src/components/Widget.svelte',
      'src/index.ts'
    ]);

    const widgetSource = fs.readFileSync(path.join(sampleRepo, 'src/components/Widget.svelte'), 'utf8');
    const widgetParsed = await parserWasm.parseFileAsync(widgetSource, 'svelte', 'src/components/Widget.svelte');
    const metricSym = widgetParsed.symbols.find((s: { name: string }) => s.name === 'formatMetric');
    assert.ok(metricSym, 'Svelte <script lang="ts"> symbol formatMetric must be parsed');
    assert.ok(metricSym.startLine >= 3, `Expected formatMetric startLine >= 3, got ${metricSym.startLine}`);

    const brokenSource = fs.readFileSync(path.join(sampleRepo, 'src/components/Broken.svelte'), 'utf8');
    const brokenParsed = await parserWasm.parseFileAsync(brokenSource, 'svelte', 'src/components/Broken.svelte');
    assert.ok(brokenParsed && Array.isArray(brokenParsed.symbols), 'Malformed Svelte must return a structured result');

    const firstIndex = await indexer.indexRepositoryAsync({ rootPath: sampleRepo, conn, timeoutMs: 30000, embed: false });
    assert.strictEqual(firstIndex.status, 'fresh');
    assert.strictEqual(firstIndex.errors, 0);
    assert.strictEqual(firstIndex.files, 3);
    assert.strictEqual(firstIndex.indexed, 3);

    const secondIndex = await indexer.indexRepositoryAsync({ rootPath: sampleRepo, conn, timeoutMs: 30000, embed: false });
    assert.strictEqual(secondIndex.status, 'fresh');
    assert.strictEqual(secondIndex.errors, 0);
    assert.strictEqual(secondIndex.indexed, 0);
    assert.strictEqual(secondIndex.skippedUnchanged, 3);

    const cliEnv = { ...home.env(), KONOHA_WORKSPACE: sampleRepo };
    const cliStatus = spawnSync(process.execPath, [CLI_PATH, 'code', 'status', '--root', sampleRepo, '--json'], {
      cwd: sampleRepo,
      env: cliEnv,
      encoding: 'utf8',
      timeout: 30000
    });
    assert.strictEqual(cliStatus.status, 0, `CLI code status failed: ${cliStatus.stdout}\n${cliStatus.stderr}`);
    const statusJson = JSON.parse(cliStatus.stdout);
    assert.strictEqual(statusJson.failed_files, 0);
    assert.strictEqual(statusJson.failed_roots, 0);
    assert.strictEqual(statusJson.fresh_roots, 1);
    assert.strictEqual(statusJson.roots[0].root, realRepo);
    assert.strictEqual(statusJson.roots[0].status, 'fresh');

    const cliIndex = spawnSync(process.execPath, [CLI_PATH, 'code', 'index', sampleRepo, '--force', '--json'], {
      cwd: sampleRepo,
      env: cliEnv,
      encoding: 'utf8',
      timeout: 30000
    });
    assert.strictEqual(cliIndex.status, 0, `CLI code index failed: ${cliIndex.stdout}\n${cliIndex.stderr}`);
    const indexJson = JSON.parse(cliIndex.stdout);
    assert.strictEqual(indexJson.status, 'fresh');
    assert.strictEqual(indexJson.errors, 0);
    assert.strictEqual(indexJson.files, 3);

    const port = await getFreePort();
    const activeSrv = await startWebServer({ port, host: '127.0.0.1' });
    srv = activeSrv;
    const headers = { 'X-Konoha-Web-Token': activeSrv.token, 'Content-Type': 'application/json' };

    const apiStatus = await httpRequest({ hostname: '127.0.0.1', port, path: '/api/v1/code/status', method: 'GET', headers });
    assert.strictEqual(apiStatus.status, 200);
    assert.strictEqual(apiStatus.data.failed_files, 0);
    assert.strictEqual(apiStatus.data.failed_roots, 0);
    assert.strictEqual(apiStatus.data.fresh_roots, 1);

    const aliasStatus = await httpRequest({ hostname: '127.0.0.1', port, path: '/api/v1/code-intel/status', method: 'GET', headers });
    assert.strictEqual(aliasStatus.status, 200);
    assert.strictEqual(aliasStatus.data.failed_files, 0);
    assert.strictEqual(aliasStatus.data.total_files, 3);

    const apiIndex = await httpRequest(
      { hostname: '127.0.0.1', port, path: '/api/v1/code/index', method: 'POST', headers },
      { root: sampleRepo, force: false, embed: false }
    );
    assert.strictEqual(apiIndex.status, 200);
    assert.strictEqual(apiIndex.data.status, 'fresh');
    assert.strictEqual(apiIndex.data.errors, 0);

    if (process.platform !== 'win32') {
      const symlinkHome = path.join(path.dirname(home.dir), `konoha_sym_home_${process.pid}`);
      fs.symlinkSync(home.dir, symlinkHome);
      const prevHome = process.env.HOME;
      process.env.HOME = symlinkHome;
      try {
        const symIndex = await httpRequest(
          { hostname: '127.0.0.1', port, path: '/api/v1/code/index', method: 'POST', headers },
          { root: sampleRepo, force: false, embed: false }
        );
        assert.strictEqual(symIndex.status, 200, `symlinked HOME must not fail with 400: ${JSON.stringify(symIndex.data)}`);
      } finally {
        process.env.HOME = prevHome;
        rmSyncWithRetry(symlinkHome, { recursive: true, force: true, maxRetries: 10 });
      }
    }
    console.log('  ✓ Svelte SFC parsing, CLI status/index, and Web status endpoints passed');
  } finally {
    if (srv && srv.instance) {
      await srv.instance.stop();
    }
    store.closeConnection();
    if (conn && conn.open) conn.close();
  }
}

async function runAsyncAndProvenance(): Promise<void> {
  console.log('\n=== 2. Async MCP Code-Intel & Provenance ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-ci-async-prov-'));
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  const prevKonohaHome = process.env.KONOHA_HOME;
  const prevDbPath = db.DB_PATH;
  const prevSemantic = process.env.KONOHA_SEMANTIC_SEARCH;
  const prevWs = typeof router.getWorkspaceRoot === 'function' ? router.getWorkspaceRoot() : null;

  process.env.HOME = tmpRoot;
  process.env.USERPROFILE = tmpRoot;
  process.env.KONOHA_HOME = path.join(tmpRoot, '.konoha');
  process.env.KONOHA_SEMANTIC_SEARCH = '0';
  db.DB_PATH = path.join(tmpRoot, 'konoha.db');

  let activeConn: ReturnType<typeof db.getConnection> | null = null;
  try {
    const conn = db.getConnection();
    activeConn = conn;
    db.setupSchema(conn);

    const repo = path.join(tmpRoot, 'repo_async');
    writeRepo(repo, {
      'src/auth_token.js': [
        'function verifyAuthToken(rawToken) {',
        '  return Boolean(rawToken && rawToken.startsWith("kn_"));',
        '}',
        'module.exports = { verifyAuthToken };',
        ''
      ].join('\n'),
      'src/session_service.js': [
        "const { verifyAuthToken } = require('./auth_token');",
        'function validateSession(tok) {',
        '  if (!verifyAuthToken(tok)) return missingExternalGuard(tok);',
        '  return true;',
        '}',
        'module.exports = { validateSession };',
        ''
      ].join('\n'),
      'src/legacy_worker.rb': [
        'class LegacyWorker',
        '  def run_legacy_audit(item)',
        '    item.to_s',
        '  end',
        'end',
        ''
      ].join('\n')
    });
    initGitRepo(repo);
    router.setWorkspaceRoot(repo);

    const geninDispatch = await router.dispatchToolAsync('genin', {
      task: 'Inspect verifyAuthToken token verification and session validation flow',
      project_path: repo
    });
    assert.strictEqual(Boolean(geninDispatch.isError), false, `genin async dispatch failed: ${geninDispatch.text}`);
    const geninOut = JSON.parse(geninDispatch.text);
    assert.strictEqual(geninOut.agent, 'genin');
    assert.ok(
      geninOut.instructions && (geninOut.instructions.includes('Unified Codebase Retrieval') || geninOut.instructions.includes('src/auth_token.js')),
      `MCP dispatchToolAsync(genin) must inject code-intel retrieval context, got: ${String(geninOut.instructions || '').slice(0, 500)}`
    );

    const fileRec = store.getFileRecord(conn, store.computeRootHash(repo), 'src/auth_token.js');
    assert.ok(fileRec, 'dispatchToolAsync(genin) must persist indexed file record');
    assert.strictEqual(JSON.parse(fileRec.metrics_json || '{}').engine, 'tree-sitter-wasm',
      'Async Genin MCP path must index JS via Tree-sitter WASM AST, not sync lexer');

    const fallbackAsync = await retrieveUnifiedContextAsync({
      projectPath: repo,
      query: 'Please investigate how verifyAuthToken validates tokens across modules',
      sync: false,
      maxChars: 1200,
      maxHits: 4
    });
    assert.strictEqual(fallbackAsync.mode, 'async');
    assert.ok(fallbackAsync.hits.length >= 1, 'retrieveUnifiedContextAsync must resolve multi-word NL query via candidate-term fallback');

    const directAsyncAgent = JSON.parse(await runMcpAgentAsync('genin', {
      task: 'Check validateSession caller flow',
      projectPath: repo,
      client: 'claude'
    }));
    assert.ok(directAsyncAgent.instructions.includes('Unified Codebase Retrieval'));

    const envAsync = await buildDelegationEnvelopeAsync({
      agentName: 'genin',
      projectPath: repo,
      prompt: 'Trace verifyAuthToken',
      routedSkills: ['genin-skill']
    });
    assert.ok(envAsync.code_intel && envAsync.code_intel.mode === 'async',
      'buildDelegationEnvelopeAsync must return async code_intel block');

    const sanninAsync = await router.dispatchToolAsync('sannin', {
      prompt: 'Explore verifyAuthToken dependencies cleanly',
      project_path: repo
    });
    assert.strictEqual(Boolean(sanninAsync.isError), false, `sannin async dispatch failed: ${sanninAsync.text}`);

    const blockedGenin = await router.dispatchToolAsync('genin', { task: 'Inspect files', project_path: repo });
    const blockedRemove = await router.dispatchToolAsync('code_remove', { root: repo, agent: 'genin' });
    assert.strictEqual(blockedRemove.isError, true, 'Genin must still be blocked from code_remove');
    assert.throws(() => db.getConnection(getLabDbPath()), /Use lab_db\.openLabDb|LAB_DB_ISOLATION_VIOLATION/);
    assert.ok(blockedGenin && !blockedGenin.isError);

    const astSearch = await tools.code_search_async({ root: repo, query: 'verifyAuthToken', semantic: false, rerank: false });
    assert.ok(astSearch.hits.length >= 1);
    assert.strictEqual(astSearch.hits[0].provenance, 'parser');
    assert.strictEqual(astSearch.hits[0].parse_engine, 'tree-sitter-wasm');
    assert.strictEqual(astSearch.hits[0].confidence, 1);
    assert.ok(astSearch.hits[0].content_hash && astSearch.hits[0].content_hash.length === 64);
    assert.ok(astSearch.snapshot && astSearch.snapshot.snapshot_consistent === true && astSearch.snapshot.stale_head === false);

    const lexSearch = tools.code_search({ root: repo, query: 'run_legacy_audit' });
    assert.ok(lexSearch.hits.length >= 1);
    assert.strictEqual(lexSearch.hits[0].provenance, 'heuristic', 'Lexical-fallback language (.rb) must be tagged heuristic');
    assert.strictEqual(lexSearch.hits[0].parse_engine, 'lexer');
    assert.strictEqual(lexSearch.hits[0].confidence, 0.6);

    const symRes = tools.code_symbol({ root: repo, name: 'verifyAuthToken' });
    assert.strictEqual(symRes.symbols[0].provenance, 'parser');
    assert.ok(symRes.snapshot && symRes.snapshot.head_sha);

    const ctxRes = tools.code_context({ root: repo, file: 'src/auth_token.js' });
    assert.strictEqual(ctxRes.provenance, 'parser');
    assert.ok(ctxRes.content_hash && ctxRes.snapshot && ctxRes.snapshot.snapshot_consistent);

    const rootHash = store.computeRootHash(repo);
    const unresolvedRows = conn.prepare(
      "SELECT * FROM code_refs WHERE root_hash = ? AND target_name = 'missingExternalGuard'"
    ).all(rootHash);
    assert.ok(unresolvedRows.length >= 1, 'Expected unresolved ref row for missingExternalGuard');
    assert.strictEqual(unresolvedRows[0].target_symbol_id, null);
    assert.strictEqual(unresolvedRows[0].provenance, 'unresolved');
    assert.ok(unresolvedRows[0].confidence < 0.5);

    const resolvedImp = tools.code_impact({ root: repo, name: 'verifyAuthToken' });
    assert.ok(resolvedImp.dependents.length >= 1);
    const resolvedDep = resolvedImp.dependents.find((d: { path: string }) => d.path === 'src/session_service.js');
    assert.ok(resolvedDep && resolvedDep.resolved === true && resolvedDep.provenance === 'parser');

    const unresolvedImp = tools.code_impact({ root: repo, name: 'missingExternalGuard' });
    assert.ok(unresolvedImp.dependents.length >= 1);
    assert.strictEqual(unresolvedImp.dependents[0].resolved, false);
    assert.strictEqual(unresolvedImp.dependents[0].provenance, 'unresolved');

    const impactWithLsp = await queryEngine.impact({ rootPath: repo, name: 'verifyAuthToken', conn });
    assert.ok(impactWithLsp.snapshot && impactWithLsp.nodes.length >= 1);
    const relRes = tools.code_related({ root: repo, file: 'src/session_service.js' });
    assert.ok(relRes.related.length >= 1 && relRes.related[0].provenance && relRes.related[0].confidence > 0);
    assert.ok(relRes.snapshot && relRes.snapshot.snapshot_consistent === true);

    fs.appendFileSync(path.join(repo, 'src/auth_token.js'), '// trailing commit\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'advance head'], { cwd: repo, stdio: 'ignore' });
    const statusAfterCommit = tools.code_status({ root: repo });
    assert.strictEqual(statusAfterCommit.roots.length, 1);
    assert.strictEqual(statusAfterCommit.roots[0].stale_head, true, 'code_status must detect stale_head after git commit');
    assert.strictEqual(statusAfterCommit.roots[0].snapshot_consistent, false);
    console.log('  ✓ Async code-intel integration, provenance, unresolved refs, and snapshot freshness passed');
  } finally {
    await lspManager.shutdownAll();
    store.closeConnection();
    if (activeConn && activeConn.open) activeConn.close();
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    if (prevSemantic === undefined) delete process.env.KONOHA_SEMANTIC_SEARCH;
    else process.env.KONOHA_SEMANTIC_SEARCH = prevSemantic;
    db.DB_PATH = prevDbPath;
    if (prevWs) router.setWorkspaceRoot(prevWs);
    tryRmSyncWithRetry(tmpRoot, {
      label: 'test_code_intel_async_ui',
      maxRetries: 10,
      retryDelayMs: 100,
      ignoreRetryablePlatforms: ['win32']
    });
  }
}

async function run(): Promise<void> {
  console.log('Running test_code_intel_async_ui merged suite...');
  try {
    await runSvelteAndStatusCli();
    await runAsyncAndProvenance();
    console.log('\nAll test_code_intel_async_ui assertions passed cleanly!');
  } finally {
    home.cleanup();
  }
}

run()
  .then(() => {
    process.exit(process.exitCode ?? 0);
  })
  .catch((err) => {
    console.error('test_code_intel_async_ui failed:', err);
    process.exit(1);
  });
