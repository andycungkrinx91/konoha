'use strict';

/**
 * Merged Cluster 3 suite: lexer/parser accuracy, incremental indexing & Git ref
 * resolution, DB/lab isolation & query hardening, and INDEX_TIMEOUT resilience.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-code-intel-indexing-'));
process.env.HOME = tmpRoot;
process.env.USERPROFILE = tmpRoot;
process.env.KONOHA_HOME = path.join(tmpRoot, '.konoha');
process.env.KONOHA_DB_PATH = path.join(tmpRoot, 'indexing.db');
process.env.KONOHA_LAB_DB_ROOT = path.join(tmpRoot, 'lab-root');

require('./helpers/isolate_db.ts');
const db = require('../dist/src/db');
const authz = require('@konoha/domain');
const labDb = require('../dist/src/workflow/akatsuki/lab_db');
require('../dist/src/file_tools_router').setWorkspaceRoot(tmpRoot);
const store = require('../dist/src/code_intel/store');
const { detectLanguage, parseFile, buildChunks, tokenize } = require('../dist/src/code_intel/parser');
const { indexRepository, indexRepositoryAsync } = require('../dist/src/code_intel/indexer');
const { isExcludedFile } = require('../dist/src/code_intel/config');
const { walk } = require('../dist/src/code_intel/walker');
const { toFtsQuery, search } = require('../dist/src/code_intel/query');
const autoIndex = require('../dist/src/code_intel/auto_index');
const tools = require('../dist/src/code_intel/tools');

const LIMITS = { CHUNK_MAX_LINES: 40, CHUNK_MAX_CHARS: 2000, CHUNK_OVERLAP_LINES: 8 };

function symbolNames(symbols: Array<{ name: string; kind: string }>, kind?: string): string[] {
  return symbols.filter((s) => !kind || s.kind === kind).map((s) => s.name);
}

function tablesIn(conn: { prepare: (sql: string) => { all: () => Array<{ name: string }> } }): string[] {
  return conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
}

function makeSampleRepo(dir: string): void {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'src', 'alpha.ts'),
    'export function computeAlpha(x: number): number { return x * 2; }\n'
  );
  fs.writeFileSync(
    path.join(dir, 'src', 'beta.ts'),
    'import { computeAlpha } from "./alpha";\nexport function runBeta(): number { return computeAlpha(21); }\n'
  );
}

function runParserTests(): void {
  console.log('\n=== 1. Parser Symbols, Spans, Refs & Chunking ===');
  assert.strictEqual(detectLanguage('a/b.ts'), 'typescript');
  assert.strictEqual(detectLanguage('a/b.py'), 'python');
  assert.strictEqual(detectLanguage('Makefile'), null);
  assert.strictEqual(detectLanguage('a.min.js'), 'javascript', 'detectLanguage keys off the final extension only');

  const js = `
import fs from 'fs';

const helper = (x) => x * 2;

class Store {
  constructor(db) { this.db = db; }
  load(id) {
    return helper(this.db.get(id));
  }
  static create() { return new Store(null); }
}

function topLevel(a, b) { return helper(a) + b; }
export default function main() { return topLevel(1, 2); }
`;
  const parsed = parseFile(js, 'javascript');
  assert.deepStrictEqual(symbolNames(parsed.symbols).sort(),
    ['Store', 'constructor', 'create', 'helper', 'load', 'main', 'topLevel'].sort());

  const storeSym = parsed.symbols.find((s: { name: string }) => s.name === 'Store');
  assert.strictEqual(storeSym.kind, 'class');
  assert.strictEqual(storeSym.startLine, 6);
  assert.strictEqual(storeSym.endLine, 12, 'Class span must reach the closing brace, not stop at the opening one');

  const loadSym = parsed.symbols.find((s: { name: string }) => s.name === 'load');
  assert.strictEqual(loadSym.kind, 'method', 'A method inside a class must not be reported as a function');
  assert.strictEqual(loadSym.parentName, 'Store');
  assert.strictEqual(loadSym.endLine, 10, 'Method span must cover its body');

  const helperSym = parsed.symbols.find((s: { name: string }) => s.name === 'helper');
  assert.strictEqual(helperSym.kind, 'function');
  assert.strictEqual(helperSym.endLine, 4, 'Arrow-function span must cover the expression body');

  assert.ok(!parsed.refs.some((r: { targetName: string; line: number }) => r.targetName === 'Store' && r.line === 6),
    'The class declaration line must not be indexed as a reference');
  assert.ok(parsed.refs.some((r: { targetName: string; kind: string }) => r.targetName === 'Store' && r.kind === 'call'),
    '`new Store(null)` must be indexed as a call');
  const helperCalls = parsed.refs.filter((r: { targetName: string; kind: string }) => r.targetName === 'helper' && r.kind === 'call');
  assert.ok(helperCalls.length >= 2, 'Both helper(...) call sites must be recorded');

  const leaky = `
// ghostInComment should not appear
/* ghostInBlockComment too */
const s = "ghostInString";
const t = 'ghostInSingle';
function real() { return 1; }
`;
  const leakParsed = parseFile(leaky, 'javascript');
  for (const ghost of ['ghostInComment', 'ghostInBlockComment', 'ghostInString', 'ghostInSingle']) {
    assert.ok(!leakParsed.refs.some((r: { targetName: string }) => r.targetName === ghost),
      `${ghost} must not be indexed: string and comment contents are not code`);
  }
  assert.ok(symbolNames(leakParsed.symbols).includes('real'));

  const regexSrc = `
const re = /[a-z]+\\/ghostInRegex/g;
function afterRegex() { return re; }
`;
  const regexParsed = parseFile(regexSrc, 'javascript');
  assert.ok(!regexParsed.refs.some((r: { targetName: string }) => r.targetName === 'ghostInRegex'),
    'Regex literal bodies must be skipped');
  assert.ok(symbolNames(regexParsed.symbols).includes('afterRegex'),
    'A regex literal must not consume the following declaration');

  const broken = 'function broken() { if (x) { return 1; }';
  const brokenParsed = parseFile(broken, 'javascript');
  assert.ok(symbolNames(brokenParsed.symbols).includes('broken'), 'An unbalanced file must still yield its symbols');

  const py = `
import os

class Widget:
    def render(self):
        return os.name

    def resize(self, n):
        if n:
            return n
        return 0

def main():
    w = Widget()
    return w.render()
`;
  const pyParsed = parseFile(py, 'python');
  assert.deepStrictEqual(symbolNames(pyParsed.symbols).sort(), ['Widget', 'main', 'render', 'resize']);
  assert.strictEqual(pyParsed.symbols.find((s: { name: string }) => s.name === 'render').startLine, 5);
  assert.strictEqual(pyParsed.symbols.find((s: { name: string }) => s.name === 'render').endLine, 6,
    'Indent-based span must stop at the dedent');
  assert.strictEqual(pyParsed.symbols.find((s: { name: string }) => s.name === 'resize').endLine, 11,
    'Indent-based span must include nested blocks');
  assert.ok(pyParsed.refs.some((r: { targetName: string; kind: string }) => r.targetName === 'Widget' && r.kind === 'call'));

  assert.deepStrictEqual(parseFile('SELECT 1;', 'sql'), { symbols: [], refs: [] });
  assert.deepStrictEqual(parseFile('x', 'cobol'), { symbols: [], refs: [] });

  const longSrc = Array.from({ length: 200 }, (_, i) => `line${i + 1}()`).join('\n');
  const chunks = buildChunks(longSrc, [], LIMITS);
  assert.ok(chunks.length > 1, 'A 200-line file must split into multiple chunks');
  for (const c of chunks) {
    assert.ok(c.endLine - c.startLine + 1 <= LIMITS.CHUNK_MAX_LINES, 'Chunk must respect the line cap');
    assert.ok(c.body.length <= LIMITS.CHUNK_MAX_CHARS, 'Chunk must respect the character cap');
  }
  assert.ok(chunks.some((c: { startLine: number }) => c.startLine > 1), 'Chunks must advance rather than restart at line 1');

  const nested = buildChunks(js, parsed.symbols, LIMITS);
  const coveringLoad = nested.filter((c: { startLine: number; endLine: number }) => c.startLine <= 9 && c.endLine >= 9);
  assert.strictEqual(coveringLoad.length, 1, 'A method must be covered by exactly one chunk, not one per symbol');

  const multiline = 'const a = `line1\nline2\nline3`;\nconst b = 1;\n';
  const tokens = tokenize(multiline, 'javascript');
  assert.strictEqual(tokens.find((t: { v: string }) => t.v === 'b').line, 4,
    'Newlines inside template literals must advance the line counter');
  console.log('  ✓ Parser symbols, spans, refs, chunking, and line accounting verified.');
}

function testGitWorktreeAndPackedRefs(): void {
  const packedRepo = path.join(tmpRoot, 'git_packed');
  fs.mkdirSync(path.join(packedRepo, '.git'), { recursive: true });
  fs.writeFileSync(path.join(packedRepo, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
  const fakeSha = '1234567890abcdef1234567890abcdef12345678';
  fs.writeFileSync(
    path.join(packedRepo, '.git', 'packed-refs'),
    `# pack-refs with: peeled\n${fakeSha} refs/heads/main\n`,
    'utf8'
  );
  assert.strictEqual(store.resolveGitHeadSha(packedRepo), fakeSha, 'Should resolve SHA from packed-refs');

  const mainGit = path.join(tmpRoot, 'main_git', '.git');
  const wtGitDir = path.join(mainGit, 'worktrees', 'wt1');
  const wtWorktree = path.join(tmpRoot, 'wt1_dir');
  fs.mkdirSync(path.join(mainGit, 'refs', 'heads'), { recursive: true });
  fs.mkdirSync(wtGitDir, { recursive: true });
  fs.mkdirSync(wtWorktree, { recursive: true });
  const wtSha = 'abcdef1234567890abcdef1234567890abcdef12';
  fs.writeFileSync(path.join(mainGit, 'refs', 'heads', 'feature'), `${wtSha}\n`, 'utf8');
  fs.writeFileSync(path.join(wtGitDir, 'HEAD'), 'ref: refs/heads/feature\n', 'utf8');
  fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n', 'utf8');
  fs.writeFileSync(path.join(wtWorktree, '.git'), `gitdir: ${wtGitDir}\n`, 'utf8');

  assert.strictEqual(store.resolveGitHeadSha(wtWorktree), wtSha, 'Should follow worktree gitdir + commondir');
  console.log('  ✓ Git packed-refs and worktree gitdir/commondir resolution verified');
}

async function runIncrementalTests(conn: ReturnType<typeof db.getConnection>): Promise<void> {
  console.log('\n=== 3. Incremental Indexing & Git Ref Resolution ===');
  testGitWorktreeAndPackedRefs();

  const repo = path.join(tmpRoot, 'inc_repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const targetFile = path.join(repo, 'src', 'calc.js');
  const extraFile = path.join(repo, 'src', 'extra.js');
  fs.writeFileSync(targetFile, 'export function calc() { return 1111; }\n', 'utf8');
  fs.writeFileSync(extraFile, 'export const EXTRA = 42;\n', 'utf8');

  const first = await indexRepositoryAsync({ rootPath: repo, conn });
  assert.strictEqual(first.verifyMode, 'strict', 'Default mode must be verify: strict');
  assert.strictEqual(first.files, 2);
  assert.strictEqual(first.indexed, 2);

  const noopRun = await indexRepositoryAsync({ rootPath: repo, conn });
  assert.strictEqual(noopRun.indexed, 0);
  assert.strictEqual(noopRun.skippedUnchanged, 2);

  const origStat = fs.statSync(targetFile);
  fs.writeFileSync(targetFile, 'export function calc() { return 2222; }\n', 'utf8');
  fs.utimesSync(targetFile, origStat.atime, origStat.mtime);

  const strictRun = await indexRepositoryAsync({ rootPath: repo, conn });
  assert.strictEqual(strictRun.verifyMode, 'strict');
  assert.strictEqual(strictRun.indexed, 1, 'Strict SHA-256 must detect same-size edit with restored mtime');
  assert.strictEqual(strictRun.skippedUnchanged, 1);
  const chunkRow = conn.prepare(
    "SELECT body FROM code_chunks WHERE root_hash = ? AND rel_path = 'src/calc.js'"
  ).get(first.rootHash);
  assert.ok(chunkRow.body.includes('2222'), 'Updated body must be stored after same-size restored-mtime edit');

  conn.prepare("UPDATE code_files SET parser_version = 'old-parser-v0' WHERE root_hash = ? AND rel_path = 'src/extra.js'")
    .run(first.rootHash);
  const bumpRun = await indexRepositoryAsync({ rootPath: repo, conn });
  assert.strictEqual(bumpRun.indexed, 1, 'Stale parser_version must force re-parse of affected file');

  const forceRun = await indexRepositoryAsync({ rootPath: repo, conn, force: true });
  assert.strictEqual(forceRun.indexed, 2);
  assert.strictEqual(forceRun.skippedUnchanged, 0);

  const fastRun = await indexRepositoryAsync({ rootPath: repo, conn, verify: 'fast_stat' });
  assert.strictEqual(fastRun.verifyMode, 'fast_stat');
  assert.strictEqual(fastRun.indexed, 0);
  assert.strictEqual(fastRun.skippedUnchanged, 2);

  fs.unlinkSync(extraFile);
  const pruneRun = await indexRepositoryAsync({ rootPath: repo, conn });
  assert.strictEqual(pruneRun.removed, 1);
  assert.strictEqual(pruneRun.files, 1);
  console.log('  ✓ Incremental verify=strict, restored-mtime edit, parser bump, force, fast_stat, and pruning verified');
}

function runIsolationTests(mainConn: ReturnType<typeof db.getConnection>): void {
  console.log('\n=== 2. DB/Lab Isolation & Query Hardening ===');
  const mainTables = tablesIn(mainConn);
  for (const name of ['code_index_roots', 'code_files', 'code_symbols', 'code_refs', 'code_chunks']) {
    assert.ok(mainTables.includes(name), `${name} must exist in the main DB`);
  }

  const labPath = labDb.getLabDbPath();
  const labConn = labDb.openLabDb();
  try {
    const leaked = tablesIn(labConn).filter((n) => n.startsWith('code_'));
    assert.deepStrictEqual(leaked, [], `The lab DB must never carry code-intelligence tables, found: ${leaked.join(', ')}`);
    assert.ok(tablesIn(labConn).includes('lab_runs'), 'Sanity: the lab schema did build');
  } finally {
    if (typeof labConn.close === 'function') labConn.close();
  }

  assert.ok(authz.isLabDbPath(labPath), 'The lab DB path must be recognised as a lab path');
  assert.throws(
    () => db.getConnection(labPath),
    (err: { code?: string }) => err.code === authz.LAB_DB_ISOLATION_VIOLATION,
    'Opening the lab DB through the main connector must throw LAB_DB_ISOLATION_VIOLATION'
  );
  assert.strictEqual(authz.isLabDbPath(process.env.KONOHA_DB_PATH), false, 'The main DB path is not a lab path');

  const repo = path.join(tmpRoot, 'iso_repo');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'a.js'), 'function alpha() { return 1; }\n', 'utf8');
  const indexed = tools.code_index({ root: repo });
  assert.strictEqual(indexed.status, 'fresh');

  const labRecheck = labDb.openLabDb();
  try {
    assert.deepStrictEqual(
      tablesIn(labRecheck).filter((n) => n.startsWith('code_')),
      [],
      'Indexing must not create code tables in the lab DB'
    );
  } finally {
    if (typeof labRecheck.close === 'function') labRecheck.close();
  }

  const codeIntelDir = path.join(ROOT, 'src', 'code_intel');
  const domainCodeIntelDir = path.join(ROOT, 'packages', 'domain', 'src', 'code_intel');
  for (const dir of [codeIntelDir, domainCodeIntelDir]) {
    for (const file of fs.readdirSync(dir).filter((f: string) => f.endsWith('.js') || f.endsWith('.ts'))) {
      const body = fs.readFileSync(path.join(dir, file), 'utf8');
      assert.ok(!/new\s+DatabaseSync\s*\(/.test(body), `${file} must not open its own SQLite handle; go through src/db.js`);
      assert.ok(!/generateDeterministicVector/.test(body), `${file} must not reach for hash-derived vectors`);
      if (file === 'lsp_client.ts' && dir === domainCodeIntelDir) {
        assert.ok(/shell:\s*false/.test(body), 'lsp_client.ts must pass shell: false when spawning an LSP binary');
        assert.ok(!/shell:\s*true/.test(body), 'lsp_client.ts must never enable a shell');
        assert.ok(!/\b(exec|execSync|execFile|spawnSync)\b/.test(body), 'lsp_client.ts must only spawn stdio JSON-RPC clients');
      } else if (file === 'lsp_client.js') {
        assert.ok(body.includes('Compiled-output shim'), 'lsp_client.js must remain a thin compiled-output shim');
        assert.ok(!/child_process/.test(body), 'lsp_client.js shim must not import child_process');
      } else {
        assert.ok(!/child_process/.test(body), `${file} must not spawn a process; nothing in the analyzed repo may run`);
      }
    }
  }
  const toolsBody = fs.readFileSync(path.join(ROOT, 'packages', 'domain', 'dist', 'code_intel', 'tools.js'), 'utf8');
  assert.ok(!/lsp_command/.test(toolsBody), 'MCP tool handlers must not accept arbitrary lsp_command overrides');

  fs.writeFileSync(path.join(repo, '.env'), 'SECRET_TOKEN=abc123\n', 'utf8');
  fs.writeFileSync(path.join(repo, '.env.local'), 'OTHER=def\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'id_rsa'), 'PRIVATE\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'server.pem'), 'CERT\n', 'utf8');
  for (const name of ['.env', '.env.local', '.npmrc', '.netrc', 'id_rsa', 'id_ed25519', 'server.pem', 'a.key', 'store.p12']) {
    assert.strictEqual(isExcludedFile(name), true, `${name} must never be indexed`);
  }
  assert.strictEqual(isExcludedFile('index.js'), false, 'Ordinary source must not be excluded');
  const walked = walk(repo);
  assert.deepStrictEqual(walked.files.map((f: { relPath: string }) => f.relPath), ['a.js'],
    'The walk must yield only real source, never a credential file');

  assert.strictEqual(toFtsQuery(''), null);
  assert.strictEqual(toFtsQuery('   '), null);
  assert.strictEqual(toFtsQuery('!!! ???'), null, 'Pure punctuation must yield no query, not a MATCH syntax error');
  assert.strictEqual(toFtsQuery('a'), null, 'Single characters are dropped: they match everything and rank nothing');
  assert.strictEqual(toFtsQuery('findUser'), '"finduser"*');
  assert.strictEqual(toFtsQuery('find user'), '"find"* AND "user"*', 'Terms are ANDed, never ORed');

  const hostile = [
    'foo" OR "bar',
    'a* NEAR(b c)',
    'body:secret',
    'name : value',
    ')((',
    'x^2 AND y',
    '-alpha -beta',
    "'; DROP TABLE code_chunks; --"
  ];
  for (const input of hostile) {
    const out = toFtsQuery(input);
    if (out === null) continue;
    assert.ok(!/[()^:]|NEAR|OR|AND AND/.test(out.replace(/"\w+"\*/g, '')), `Unsafe FTS query from ${JSON.stringify(input)}: ${out}`);
    assert.strictEqual((out.match(/"/g) || []).length % 2, 0, `Unbalanced quotes from ${JSON.stringify(input)}: ${out}`);
  }
  for (const input of hostile) {
    const result = search({ query: input, conn: mainConn, rootPath: repo });
    assert.ok(Array.isArray(result.hits), `search must return hits for ${JSON.stringify(input)}`);
  }
  assert.ok(tablesIn(mainConn).includes('code_chunks'), 'Injection attempts must not drop tables');

  const rootHash = store.computeRootHash(repo);
  assert.throws(
    () => store.attachEmbeddings(mainConn, rootHash, 1, '', [[0.1, 0.2]]),
    /hash-derived vectors are not semantic embeddings/,
    'Embeddings must be refused without a real model label'
  );
  assert.throws(() => store.attachEmbeddings(mainConn, rootHash, 1, null, [[0.1]]), /embedding_model is required/);
  const embedded = mainConn.prepare('SELECT COUNT(*) AS n FROM code_chunks WHERE embedding IS NOT NULL').get();
  assert.strictEqual(embedded.n, 0, 'Nothing may be written to the embedding column');

  const capped = toFtsQuery(Array.from({ length: 30 }, (_, i) => `term${i}`).join(' '));
  assert.strictEqual(capped.split(' AND ').length, 12, 'Term count is capped');
  console.log('  ✓ Code-intelligence isolation and query hardening verified.');
}

async function runTimeoutResilienceTests(): Promise<void> {
  console.log('\n=== 4. INDEX_TIMEOUT Resilience & Rollback ===');
  const timeoutBase = path.join(tmpRoot, 'timeout_base');
  fs.mkdirSync(timeoutBase, { recursive: true });
  const conn = store.openConnection();

  try {
    const repo1 = path.join(timeoutBase, 'repo-commit-deadline');
    makeSampleRepo(repo1);
    const timeoutController = new AbortController();
    const res1 = await indexRepositoryAsync({
      rootPath: repo1,
      conn,
      embed: false,
      timeoutMs: 5000,
      signal: timeoutController.signal,
      beforeCommitFile: () => {
        if (!timeoutController.signal.aborted) {
          timeoutController.abort(new Error('INDEX_TIMEOUT: elapsed deadline reached during code indexing'));
        }
      }
    });
    assert.strictEqual(res1.status, 'fresh', 'prepared commit must succeed despite timeout abort');
    assert.strictEqual(Number(res1.files), 2, 'all 2 parsed files must be committed');
    const row1 = store.getRoot(conn, repo1);
    assert.strictEqual(row1?.status, 'fresh');
    assert.strictEqual(Number(row1?.file_count), 2);
    console.log('  PASS prepared commit transaction ignores INDEX_TIMEOUT and commits parsed AST/FTS5 ops');

    const explicitController = new AbortController();
    let explicitErr: (Error & { code?: string }) | null = null;
    try {
      indexRepository({
        rootPath: repo1,
        conn,
        force: true,
        embed: false,
        signal: explicitController.signal,
        beforeCommitFile: () => {
          explicitController.abort(new Error('user_cancelled'));
        }
      });
    } catch (err) {
      explicitErr = err as Error & { code?: string };
    }
    assert.ok(explicitErr && explicitErr.code === 'ABORT_ERR', 'explicit cancel must throw ABORT_ERR');
    const failedRow = store.getRoot(conn, repo1);
    assert.strictEqual(failedRow?.status, 'failed');
    assert.ok(
      String(failedRow?.error || '').includes('0 files committed in latest pass (rolled back; 2 previously indexed files preserved)'),
      `expected accurate rollback message, got: ${String(failedRow?.error || '')}`
    );
    console.log('  PASS explicit AbortSignal rolls back cleanly with accurate preserved-files error message');

    const prevReadOnly = process.env.KONOHA_READONLY;
    process.env.KONOHA_READONLY = '1';
    try {
      const roPreserved = autoIndex.ensureRootIndexed(conn, repo1);
      assert.ok(roPreserved && Number(roPreserved.file_count) === 2, 'read-only query must use preserved committed root even when latest pass failed');
    } finally {
      if (prevReadOnly === undefined) delete process.env.KONOHA_READONLY;
      else process.env.KONOHA_READONLY = prevReadOnly;
    }
    const ensured = autoIndex.ensureRootIndexed(conn, repo1);
    assert.ok(ensured && Number(ensured.file_count) === 2, 'ensureRootIndexed must recover failed root via fast lexical retry');
    assert.strictEqual(ensured.status, 'fresh', 'successful retry must clear failed status to fresh');
    assert.strictEqual(
      autoIndex.isUsableRoot({ status: 'failed', indexed_at: null, file_count: 0 }),
      false,
      'never-committed failed root must not be usable'
    );
    console.log('  PASS autoIndex preserves previously committed roots on failure/read-only and clears failed status on retry');

    const repo2 = path.join(timeoutBase, 'repo-timeout-embed-default');
    makeSampleRepo(repo2);
    const prevAllowed = process.env.KONOHA_ALLOWED_ROOTS;
    process.env.KONOHA_ALLOWED_ROOTS = timeoutBase;
    try {
      const idxRes = await tools.code_index_async({ root: repo2, timeout_ms: 30000 });
      assert.strictEqual(idxRes.status, 'fresh');
      assert.strictEqual(Number(idxRes.files), 2);
      assert.strictEqual(idxRes.semantic_skipped, 'disabled_by_option', 'timeout-bounded code_index must default embed to false');
    } finally {
      if (prevAllowed === undefined) delete process.env.KONOHA_ALLOWED_ROOTS;
      else process.env.KONOHA_ALLOWED_ROOTS = prevAllowed;
    }
    console.log('  PASS timeout-bounded code_index defaults embed=false and commits AST/FTS5 cleanly');

    const repo3 = path.join(timeoutBase, 'repo-fresh-fail');
    makeSampleRepo(repo3);
    const ac3 = new AbortController();
    ac3.abort();
    assert.throws(
      () => indexRepository({ rootPath: repo3, conn, embed: false, signal: ac3.signal }),
      (e: Error & { code?: string }) => Boolean(e && e.code === 'ABORT_ERR')
    );
    const row3 = store.getRoot(conn, repo3);
    assert.ok(String(row3?.error || '').includes('0 files committed (rolled back):'));
    store.markRootStatus(conn, String(row3?.root_hash || ''), 'failed', String(row3?.error || ''));
    console.log('  PASS never-committed failed root records "0 files committed (rolled back)"');

    const svelteSrc = fs.readFileSync(
      path.join(ROOT, 'apps', 'web', 'src', 'lib', 'features', 'code', 'CodeIntel.svelte'),
      'utf8'
    );
    assert.ok(!svelteSrc.includes('files affected)'), 'CodeIntel.svelte must not claim "files affected" on rolled-back passes');
    assert.ok(svelteSrc.includes('previously indexed files preserved; latest pass rolled back'));
    console.log('  PASS CodeIntel.svelte displays accurate rollback/preserved-files messaging');

    // H12: AST + FTS5 commits first, slabs of 8 commit incrementally, EmbedBudgetExceededError caught cleanly
    const h12Repo = path.join(timeoutBase, 'repo-h12-embed-budget');
    fs.mkdirSync(h12Repo, { recursive: true });
    for (let i = 0; i < 12; i += 1) {
      fs.writeFileSync(path.join(h12Repo, `mod_${i}.js`), `export function h12Fn_${i}(x) { return x + ${i}; }\n`, 'utf8');
    }
    const kernel = require('@konoha/kernel');
    await kernel.resetPipelinesForTest();
    kernel._EMBED_CACHE.clear();
    const prevSemH12 = process.env.KONOHA_SEMANTIC_SEARCH;
    const prevAllowedH12 = process.env.KONOHA_ALLOWED_ROOTS;
    process.env.KONOHA_SEMANTIC_SEARCH = '1';
    process.env.KONOHA_ALLOWED_ROOTS = timeoutBase;
    const seenDeadlines: number[] = [];
    const slowH12Session = {
      tokenizer: (batchInputs: string[]) => ({ _len: batchInputs.length }),
      model: Object.assign(
        () => new Promise((resolve) => setTimeout(() => {
          const data = new Float32Array(384).fill(0.2);
          resolve({ last_hidden_state: { slice: () => ({ data, dims: [1, 384], normalize: () => ({ data, dims: [1, 384] }) }) } });
        }, 60)),
        { dispose: async () => {} }
      ),
      repo: kernel.EMBED_MODEL_REPO,
      cacheDir: null,
      resolvedCacheDir: null,
      cacheLayout: 'test',
      offline: true
    };
    kernel.vectorPipeline.setEmbedPipelineForTest(slowH12Session);
    const origEmbedBatch = kernel.vectorPipeline.embedBatch;
    kernel.vectorPipeline.embedBatch = async (texts: readonly unknown[], opts: { deadlineMs?: number } = {}) => {
      if (typeof opts.deadlineMs === 'number') seenDeadlines.push(opts.deadlineMs);
      return origEmbedBatch(texts, opts);
    };
    try {
      // timeoutMs: 3150 => COMMIT_HEADROOM_MS=2500 => 650ms embed budget (~8 chunks = 1 slab of 8)
      const h12Res = await tools.code_index_async({ root: h12Repo, embed: true, timeout_ms: 3150 });
      assert.strictEqual(h12Res.status, 'fresh', 'H12: AST + FTS5 must commit cleanly even when embed budget expires');
      assert.strictEqual(Number(h12Res.files), 12, 'H12: all 12 AST files must be committed');
      assert.ok(seenDeadlines.length >= 1 && seenDeadlines[0] > 0, 'H12: deadlineMs must propagate through host_bridges to embedBatch');
      assert.ok(Number(h12Res.embedded_chunks) >= 1 && Number(h12Res.embedded_chunks) < 12, `H12: partial slab embeddings should persist (${h12Res.embedded_chunks}/12)`);
      assert.ok(String(h12Res.semantic_skipped || '').includes('budget'), `H12: semantic_skipped must note budget: ${h12Res.semantic_skipped}`);
      const h12Hits = tools.code_search({ root: h12Repo, query: 'h12Fn_11' });
      assert.strictEqual(h12Hits.total, 1, 'H12: FTS5 must remain searchable for chunks whose embeddings were truncated');
      console.log(`  PASS H12 AST+FTS5 committed first with bounded embed slab (${h12Res.embedded_chunks}/12 chunks)`);
    } finally {
      kernel.vectorPipeline.embedBatch = origEmbedBatch;
      await kernel.resetPipelinesForTest();
      if (prevSemH12 === undefined) delete process.env.KONOHA_SEMANTIC_SEARCH;
      else process.env.KONOHA_SEMANTIC_SEARCH = prevSemH12;
      if (prevAllowedH12 === undefined) delete process.env.KONOHA_ALLOWED_ROOTS;
      else process.env.KONOHA_ALLOWED_ROOTS = prevAllowedH12;
    }
  } finally {
    if (conn && conn.open) conn.close();
  }
}

async function run(): Promise<void> {
  console.log('Running test_code_intel_indexing merged suite...');
  const conn = db.getConnection();
  try {
    db.setupSchema(conn);
    runParserTests();
    runIsolationTests(conn);
    await runIncrementalTests(conn);
    await runTimeoutResilienceTests();
    console.log('\nAll test_code_intel_indexing assertions passed cleanly!');
  } finally {
    if (conn && conn.open) conn.close();
    store.closeConnection();
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelayMs: 100 });
  }
}

run().catch((err) => {
  console.error('test_code_intel_indexing failed:', err);
  process.exit(1);
});
