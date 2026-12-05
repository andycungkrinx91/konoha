#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawnSync } = require('child_process');
const { isolateHome } = require('./helpers/isolate_home.ts');

const home = isolateHome();
fs.mkdirSync(home.konohaDir, { recursive: true });

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');

const db = require('../dist/src/db');
const codeIntelStore = require('../dist/src/code_intel/store');
const capabilities = require('../dist/src/code_intel/capabilities');
const walker = require('../dist/src/code_intel/walker');
const parserWasm = require('../dist/src/code_intel/parser_wasm');
const indexer = require('../dist/src/code_intel/indexer');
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
        try { parsed = JSON.parse(data); } catch (_) { parsed = data; }
        resolve({ status: res.statusCode, headers: res.headers, data: parsed as Record<string, unknown> });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function getFreePort() {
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

function writeSampleRepo(repoDir) {
  const files = {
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
  };

  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

async function run() {
  console.log('Running test_code_intel_svelte_and_status_cli...');
  const conn = db.getConnection(null, false);
  db.setupSchema(conn);
  const fkIndexes = conn
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_fk_code_%'")
    .all()
    .map((r) => r.name)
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
    writeSampleRepo(sampleRepo);
    const realRepo = fs.realpathSync(sampleRepo);

    // Language capability checks preserve 16-language invariant while supporting Svelte SFCs
    assert.strictEqual(capabilities.SUPPORTED_LANGUAGES.length, 16, 'SUPPORTED_LANGUAGES must remain 16');
    assert.strictEqual(capabilities.detectLanguageByPath('CodeIntel.svelte'), 'svelte');
    assert.strictEqual(capabilities.isIndexableLanguage('svelte'), true);
    assert.strictEqual(capabilities.isIndexableLanguage('typescript'), true);

    // Walker includes Svelte and TS source while excluding build/cache/report directories
    const walked = walker.walk(sampleRepo);
    const relPaths = walked.files.map((f) => f.relPath).sort();
    assert.deepStrictEqual(relPaths, [
      'src/components/Broken.svelte',
      'src/components/Widget.svelte',
      'src/index.ts'
    ]);

    // Parser extracts TypeScript symbols from <script lang="ts"> with real line numbers
    const widgetSource = fs.readFileSync(path.join(sampleRepo, 'src/components/Widget.svelte'), 'utf8');
    const widgetParsed = await parserWasm.parseFileAsync(widgetSource, 'svelte', 'src/components/Widget.svelte');
    const metricSym = widgetParsed.symbols.find((s) => s.name === 'formatMetric');
    assert.ok(metricSym, 'Svelte <script lang="ts"> symbol formatMetric must be parsed');
    assert.ok(metricSym.startLine >= 3, `Expected formatMetric startLine >= 3, got ${metricSym.startLine}`);

    // Malformed Svelte scripts must degrade cleanly without throwing
    const brokenSource = fs.readFileSync(path.join(sampleRepo, 'src/components/Broken.svelte'), 'utf8');
    const brokenParsed = await parserWasm.parseFileAsync(brokenSource, 'svelte', 'src/components/Broken.svelte');
    assert.ok(brokenParsed && Array.isArray(brokenParsed.symbols), 'Malformed Svelte must return a structured result');

    // Indexing completes with zero errors and supports fast incremental skips
    const firstIndex = await indexer.indexRepositoryAsync({
      rootPath: sampleRepo,
      conn,
      timeoutMs: 30000,
      embed: false
    });
    assert.strictEqual(firstIndex.status, 'fresh');
    assert.strictEqual(firstIndex.errors, 0);
    assert.strictEqual(firstIndex.files, 3);
    assert.strictEqual(firstIndex.indexed, 3);

    const secondIndex = await indexer.indexRepositoryAsync({
      rootPath: sampleRepo,
      conn,
      timeoutMs: 30000,
      embed: false
    });
    assert.strictEqual(secondIndex.status, 'fresh');
    assert.strictEqual(secondIndex.errors, 0);
    assert.strictEqual(secondIndex.indexed, 0);
    assert.strictEqual(secondIndex.skippedUnchanged, 3);

    // CLI code status and code index report zero failed files and fresh root state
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

    // Web UI code status aliases and re-index endpoint return consistent zero-failure metrics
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

    // Symlinked HOME (e.g. macOS /var -> /private/var) must still allow /api/v1/code/index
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
        fs.rmSync(symlinkHome, { recursive: true, force: true });
      }
    }

    console.log('✓ All test_code_intel_svelte_and_status_cli assertions passed');
  } finally {
    if (srv && srv.instance) {
      await srv.instance.stop();
    }
    try { codeIntelStore.closeConnection(); } catch (_) {}
    try { conn.close(); } catch (_) {}
    home.cleanup();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
