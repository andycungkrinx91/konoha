/**
 * Regression suite for GitHub Issue #65:
 * Repository isolation in Code Intelligence search, symbol lookup, impact analysis,
 * and async LSP root anchoring when multiple repositories share colliding relative
 * paths and symbol names.
 */

'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isolateHome } = require('./helpers/isolate_home.ts');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const home = isolateHome('konoha-code-intel-isolation-');
fs.mkdirSync(home.konohaDir, { recursive: true });
process.env.KONOHA_HOME = home.konohaDir;
process.env.KONOHA_DB_PATH = path.join(home.dir, 'isolation.db');
process.env.KONOHA_SEMANTIC_SEARCH = '0';

const db = require('../dist/src/db');
const router = require('../dist/src/file_tools_router');
const store = require('../dist/src/code_intel/store');
const query = require('../dist/src/code_intel/query');
const tools = require('../dist/src/code_intel/tools');
const { indexRepository } = require('../dist/src/code_intel/indexer');
const { defaultManager } = require('../dist/src/code_intel/lsp_manager');

router.setWorkspaceRoot(home.dir);

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, 'utf8');
  }
}

function writeRootAwareMockLsp(scriptPath: string, logPath: string): void {
  const script = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const logFile = ${JSON.stringify(logPath)};
const rootDir = process.cwd();
const rootTag = path.basename(rootDir);
let buf = Buffer.alloc(0);

function logEvent(evt) {
  fs.appendFileSync(logFile, JSON.stringify({ ...evt, rootDir, rootTag }) + '\\n', 'utf8');
}

function send(msg) {
  const json = JSON.stringify(msg);
  const len = Buffer.byteLength(json, 'utf8');
  process.stdout.write('Content-Length: ' + len + '\\r\\n\\r\\n' + json);
}

function handle(msg) {
  logEvent({ method: msg.method || 'reply', id: msg.id ?? null, uri: msg.params && msg.params.textDocument ? msg.params.textDocument.uri : null });
  if (msg.method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        capabilities: {
          definitionProvider: true,
          referencesProvider: true,
          hoverProvider: true,
          callHierarchyProvider: true
        }
      }
    });
  }
  if (msg.method === 'textDocument/hover') {
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { contents: { kind: 'markdown', value: 'hover-root:' + rootTag } }
    });
  }
  if (msg.method === 'textDocument/definition') {
    const uri = pathToFileURL(path.join(rootDir, 'src', 'index.ts')).href;
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{ uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } } }]
    });
  }
  if (msg.method === 'textDocument/references') {
    const extraUri = pathToFileURL(path.join(rootDir, 'src', 'lsp_extra.ts')).href;
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{ uri: extraUri, range: { start: { line: 1, character: 2 }, end: { line: 1, character: 8 } } }]
    });
  }
  if (msg.method === 'textDocument/prepareCallHierarchy') {
    const uri = msg.params.textDocument.uri;
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{ name: 'handle', kind: 12, uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } }, selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } } }]
    });
  }
  if (msg.method === 'callHierarchy/incomingCalls') {
    const callerUri = pathToFileURL(path.join(rootDir, 'src', 'caller.ts')).href;
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{
        from: {
          name: 'samePathCaller',
          kind: 12,
          uri: callerUri,
          range: { start: { line: 1, character: 0 }, end: { line: 3, character: 1 } },
          selectionRange: { start: { line: 1, character: 16 }, end: { line: 1, character: 30 } }
        },
        fromRanges: []
      }]
    });
  }
  if (msg.method === 'shutdown') {
    return send({ jsonrpc: '2.0', id: msg.id, result: null });
  }
  if (msg.method === 'exit') {
    process.exit(0);
  }
}

process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length > 0) {
    const idx = buf.indexOf(Buffer.from('\\r\\n\\r\\n', 'ascii'));
    if (idx === -1) break;
    const hdr = buf.subarray(0, idx).toString('ascii');
    const m = hdr.match(/content-length:\\s*(\\d+)/i);
    if (!m) { buf = buf.subarray(idx + 4); continue; }
    const len = Number(m[1]);
    const end = idx + 4 + len;
    if (buf.length < end) break;
    const raw = buf.subarray(idx + 4, end).toString('utf8');
    buf = buf.subarray(end);
    handle(JSON.parse(raw));
  }
});
`;
  fs.writeFileSync(scriptPath, script, 'utf8');
}

async function run(): Promise<void> {
  console.log('Running test_code_intel_isolation tests...');
  const conn = db.getConnection();
  try {
    db.setupSchema(conn);

    const repoA = path.join(home.dir, 'repo_alpha');
    const repoB = path.join(home.dir, 'repo_beta');

    writeFiles(repoA, {
      'src/index.ts': [
        '// Alpha padding 1',
        '// Alpha padding 2',
        'export function handle(input: string): string {',
        '  return input.trim();',
        '}',
        ''
      ].join('\n'),
      'src/caller.ts': [
        "import { handle } from './index';",
        'export function samePathCaller(v: string): string {',
        '  return handle(v);',
        '}',
        ''
      ].join('\n'),
      'src/alpha_chain.ts': [
        "import { handle } from './index';",
        'export function sharedHelper(v: string): string {',
        '  return handle(v);',
        '}',
        'export function alphaEntry(v: string): string {',
        '  return sharedHelper(v);',
        '}',
        ''
      ].join('\n'),
      'src/base.ts': 'export class SharedBase { run() { return 1; } }\n',
      'src/child.ts': "import { SharedBase } from './base';\nexport class SharedChild extends SharedBase {}\n"
    });

    writeFiles(repoB, {
      'src/index.ts': [
        'export function handle(count: number): number {',
        '  return count * 2;',
        '}',
        ''
      ].join('\n'),
      'src/caller.ts': [
        "import { handle } from './index';",
        'export function samePathCaller(n: number): number {',
        '  return handle(n);',
        '}',
        ''
      ].join('\n'),
      'src/beta_chain.ts': [
        'export function sharedHelper(n: number): number {',
        '  return n + 1;',
        '}',
        'export function betaTrapCaller(n: number): number {',
        '  return sharedHelper(n);',
        '}',
        ''
      ].join('\n'),
      'src/base.ts': 'export class SharedChild { run() { return 2; } }\n',
      'src/consumer.ts': "import { SharedChild } from './base';\nexport class BetaSub extends SharedChild {}\n"
    });

    const realA = fs.realpathSync(repoA);
    const realB = fs.realpathSync(repoB);
    const idxA = indexRepository({ rootPath: repoA, conn });
    const idxB = indexRepository({ rootPath: repoB, conn });
    assert.strictEqual(idxA.status, 'fresh');
    assert.strictEqual(idxB.status, 'fresh');
    const hashA = String(idxA.rootHash);
    const hashB = String(idxB.rootHash);
    assert.notStrictEqual(hashA, hashB);

    // --- 1. Unscoped & explicit-root search repository identity ------------
    const unscopedSync = tools.code_search({ query: 'handle', limit: 20 });
    assert.ok(!unscopedSync.error);
    const syncHitsA = unscopedSync.hits.filter((h: { root_hash?: string; path?: string }) => h.root_hash === hashA && h.path === 'src/index.ts');
    const syncHitsB = unscopedSync.hits.filter((h: { root_hash?: string; path?: string }) => h.root_hash === hashB && h.path === 'src/index.ts');
    assert.ok(syncHitsA.length >= 1, 'Unscoped sync search must return repoA hit with hashA');
    assert.ok(syncHitsB.length >= 1, 'Unscoped sync search must return repoB hit with hashB');
    assert.strictEqual(syncHitsA[0].root, realA);
    assert.strictEqual(syncHitsB[0].root, realB);

    const unscopedAsync = await tools.code_search_async({ query: 'handle', semantic: false, rerank: false, limit: 20 });
    assert.ok(!unscopedAsync.error);
    assert.ok(unscopedAsync.hits.some((h: { root_hash?: string; root?: string; path?: string }) => h.root_hash === hashA && h.root === realA && h.path === 'src/index.ts'));
    assert.ok(unscopedAsync.hits.some((h: { root_hash?: string; root?: string; path?: string }) => h.root_hash === hashB && h.root === realB && h.path === 'src/index.ts'));

    // Also verify degraded LIKE fallback carries repository identity.
    const realFtsAvailable = store.ftsAvailable;
    store.ftsAvailable = () => false;
    try {
      const degradedSearch = query.search({ query: 'handle', conn, limit: 20 });
      assert.strictEqual(degradedSearch.degraded, true);
      assert.ok(degradedSearch.hits.some((h: { rootHash?: string; rootPath?: string; relPath?: string }) => h.rootHash === hashA && h.rootPath === realA && h.relPath === 'src/index.ts'));
      assert.ok(degradedSearch.hits.some((h: { rootHash?: string; rootPath?: string; relPath?: string }) => h.rootHash === hashB && h.rootPath === realB && h.relPath === 'src/index.ts'));
    } finally {
      store.ftsAvailable = realFtsAvailable;
    }

    // Explicit-root search stays strictly isolated.
    const scopedSearchA = tools.code_search({ root: repoA, query: 'handle', limit: 20 });
    assert.ok(scopedSearchA.hits.length >= 1);
    assert.ok(scopedSearchA.hits.every((h: { root?: string; root_hash?: string }) => h.root === realA && h.root_hash === hashA));
    assert.strictEqual(tools.code_search({ root: repoA, query: 'betaTrapCaller' }).total, 0);
    assert.strictEqual(tools.code_search({ root: repoB, query: 'alphaEntry' }).total, 0);

    // Vector slab & paged vector candidate search preserves rootHash and rootPath.
    const unitVec = new Float32Array(32);
    unitVec[0] = 1;
    const chunkA = conn.prepare('SELECT id FROM code_chunks WHERE root_hash = ? AND rel_path = ? LIMIT 1').get(hashA, 'src/index.ts');
    const chunkB = conn.prepare('SELECT id FROM code_chunks WHERE root_hash = ? AND rel_path = ? LIMIT 1').get(hashB, 'src/index.ts');
    store.writeChunkEmbeddingsById(conn, hashA, 'unit-iso-model', [{ chunkId: chunkA.id, vector: unitVec }]);
    store.writeChunkEmbeddingsById(conn, hashB, 'unit-iso-model', [{ chunkId: chunkB.id, vector: unitVec }]);
    const vecHits = store.searchVectorCandidates(conn, null, unitVec, { model: 'unit-iso-model', limit: 10 });
    assert.ok(vecHits.some((v: { rootHash?: string; rootPath?: string; relPath?: string }) => v.rootHash === hashA && v.rootPath === realA && v.relPath === 'src/index.ts'));
    assert.ok(vecHits.some((v: { rootHash?: string; rootPath?: string; relPath?: string }) => v.rootHash === hashB && v.rootPath === realB && v.relPath === 'src/index.ts'));

    // --- 2. Unscoped symbol lookup ambiguity across same rel_path --------
    const unscopedSym = tools.code_symbol({ name: 'handle' });
    assert.strictEqual(unscopedSym.ambiguous, true, 'Same rel_path definitions in different repos must be ambiguous');
    assert.strictEqual(unscopedSym.candidate_count, 2);
    assert.ok(unscopedSym.symbols.some((s: { root?: string; root_hash?: string; path?: string }) => s.root === realA && s.root_hash === hashA && s.path === 'src/index.ts'));
    assert.ok(unscopedSym.symbols.some((s: { root?: string; root_hash?: string; path?: string }) => s.root === realB && s.root_hash === hashB && s.path === 'src/index.ts'));
    assert.ok(unscopedSym.impact_summary && Array.isArray(unscopedSym.impact_summary.sample_callers));
    assert.ok(unscopedSym.impact_summary.sample_callers.every((c: { root?: string; root_hash?: string }) => Boolean(c.root) && Boolean(c.root_hash)));

    const scopedSymA = tools.code_symbol({ root: repoA, name: 'handle' });
    assert.strictEqual(scopedSymA.ambiguous, false);
    assert.strictEqual(scopedSymA.symbols.length, 1);
    assert.strictEqual(scopedSymA.symbols[0].root, realA);
    assert.strictEqual(scopedSymA.symbols[0].root_hash, hashA);

    // --- 3. Impact traversal isolation across roots -----------------------
    const unscopedImpact = tools.code_impact({ name: 'handle', max_depth: 3 });
    assert.ok(!unscopedImpact.error);
    assert.ok(unscopedImpact.dependents.some((d: { root_hash?: string; path?: string; enclosing?: string }) => d.root_hash === hashA && d.path === 'src/alpha_chain.ts' && d.enclosing === 'function sharedHelper'));
    assert.ok(unscopedImpact.dependents.some((d: { root_hash?: string; path?: string; enclosing?: string }) => d.root_hash === hashA && d.path === 'src/alpha_chain.ts' && d.enclosing === 'function alphaEntry'));
    // Same rel_path + line (`src/caller.ts:3`) in both roots must both appear with distinct root identity.
    assert.ok(unscopedImpact.dependents.some((d: { root_hash?: string; root?: string; path?: string; line?: number }) => d.root_hash === hashA && d.root === realA && d.path === 'src/caller.ts' && d.line === 3));
    assert.ok(unscopedImpact.dependents.some((d: { root_hash?: string; root?: string; path?: string; line?: number }) => d.root_hash === hashB && d.root === realB && d.path === 'src/caller.ts' && d.line === 3));
    // `betaTrapCaller` calls `repoB`'s `sharedHelper` which never calls `handle`: must never leak!
    assert.strictEqual(
      unscopedImpact.dependents.some((d: { enclosing?: string }) => d.enclosing === 'function betaTrapCaller'),
      false,
      'Impact traversal must never cross root_hash boundaries via same-named intermediate symbols'
    );

    const edgeImpact = tools.code_impact({ name: 'SharedBase', max_depth: 3 });
    assert.ok(edgeImpact.dependents.some((d: { root_hash?: string; enclosing?: string }) => d.root_hash === hashA && d.enclosing === 'class SharedChild'));
    assert.strictEqual(
      edgeImpact.dependents.some((d: { root_hash?: string; enclosing?: string }) => d.root_hash === hashB || d.enclosing === 'class BetaSub'),
      false,
      'Edge-based impact traversal must never cross root_hash boundaries'
    );

    const scopedImpactA = tools.code_impact({ root: repoA, name: 'handle', max_depth: 3 });
    assert.ok(scopedImpactA.dependents.length >= 2);
    assert.ok(scopedImpactA.dependents.every((d: { root?: string; root_hash?: string }) => d.root === realA && d.root_hash === hashA));

    const scopedImpactB = tools.code_impact({ root: repoB, name: 'handle', max_depth: 3 });
    assert.ok(scopedImpactB.dependents.length >= 1);
    assert.ok(scopedImpactB.dependents.every((d: { root?: string; root_hash?: string; path?: string }) => d.root === realB && d.root_hash === hashB && d.path === 'src/caller.ts'));
    assert.ok(scopedImpactB.dependents.some((d: { line?: number; enclosing?: string }) => d.line === 3 && d.enclosing === 'function samePathCaller'));

    // --- 4. Async LSP enrichment anchors to exact root when rel_path collides
    // Make whichever repo is NOT symList[0] have the newest `updated_at`, which
    // previously caused `_resolveRootByRelPath('src/index.ts')` to pick the wrong repo.
    const expectedFirstSym = query.findSymbol({ name: 'handle', conn }).symbols[0];
    const expectedHash = String(expectedFirstSym.rootHash);
    const expectedRoot = String(expectedFirstSym.rootPath);
    const expectedTag = path.basename(expectedRoot);
    const otherHash = expectedHash === hashA ? hashB : hashA;
    conn.prepare('UPDATE code_index_roots SET updated_at = ? WHERE root_hash = ?').run('9999-12-31T00:00:00.000Z', otherHash);

    const mockScript = path.join(home.dir, 'mock_lsp_isolation.js');
    const lspLog = path.join(home.dir, 'lsp_isolation.jsonl');
    writeRootAwareMockLsp(mockScript, lspLog);
    process.env.KONOHA_LSP_COMMAND_OVERRIDE = `"${process.execPath}" "${mockScript}"`;

    const symLsp = await tools.code_symbol_async({ name: 'handle' });
    assert.ok(symLsp.lsp && symLsp.lsp.lsp_available === true);
    assert.strictEqual(symLsp.lsp.hover, `hover-root:${expectedTag}`, 'code_symbol_async must anchor LSP to symbols[0] exact root');

    const impactLsp = await tools.code_impact_async({ name: 'handle', max_depth: 2 });
    assert.ok(impactLsp.lsp && impactLsp.lsp.lsp_available === true);
    const lspRefDep = impactLsp.dependents.find((d: { kind?: string; root_hash?: string }) => d.kind === 'lsp_reference' && d.root_hash === expectedHash);
    assert.ok(lspRefDep, 'code_impact_async must anchor LSP references to the exact symbol root');
    assert.strictEqual(lspRefDep.root, expectedRoot);
    assert.ok(impactLsp.lsp.incoming_calls.some((c: { name?: string }) => c.name === 'samePathCaller'));

    // Context & related: force `expectedRoot` to be the file with newest `indexed_at`
    // while `otherHash` retains the newest `code_index_roots.updated_at`.
    conn.prepare('UPDATE code_files SET indexed_at = ? WHERE root_hash = ? AND rel_path = ?')
      .run('9999-12-31T00:00:00.000Z', expectedHash, 'src/index.ts');

    const ctxLsp = await tools.code_context_async({ file: 'src/index.ts' });
    assert.strictEqual(ctxLsp.root, expectedRoot);
    assert.strictEqual(ctxLsp.root_hash, expectedHash);
    assert.ok(ctxLsp.lsp && ctxLsp.lsp.lsp_available === true);
    assert.strictEqual(ctxLsp.lsp.hover, `hover-root:${expectedTag}`, 'code_context_async must anchor LSP to selected file root');

    const relLsp = await tools.code_related_async({ file: 'src/index.ts' });
    assert.strictEqual(relLsp.anchor.rootHash, expectedHash);
    assert.strictEqual(relLsp.anchor.rootPath, expectedRoot);
    assert.ok(relLsp.lsp && relLsp.lsp.lsp_available === true);

    const logEvents = fs.readFileSync(lspLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const expectedUri = pathToFileURL(path.join(expectedRoot, 'src', 'index.ts')).href;
    assert.ok(logEvents.some((e: { method?: string; uri?: string; rootTag?: string }) => e.method === 'textDocument/hover' && e.uri === expectedUri && e.rootTag === expectedTag));
    assert.ok(!logEvents.some((e: { rootTag?: string }) => e.rootTag !== expectedTag), 'No LSP request should ever be routed to the colliding other repository');

    console.log('✓ Issue #65 repository isolation verified across search, symbol, impact, and async LSP enrichment.');
  } finally {
    delete process.env.KONOHA_LSP_COMMAND_OVERRIDE;
    await defaultManager.shutdownAll();
    store.closeConnection();
    if (typeof db.closeConnection === 'function') db.closeConnection();
    else if (conn && conn.isOpen) conn.close();
    tryRmSyncWithRetry(home.dir, { label: 'test_code_intel_isolation', maxRetries: 15, retryDelayMs: 100 });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
