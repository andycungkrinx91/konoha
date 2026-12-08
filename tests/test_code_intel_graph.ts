/**
 * Test Suite: reverse-impact graph traversal.
 *
 * `code_impact` answers "what breaks if I change this?" by walking
 * `code_refs` backwards. The traversal is the only place in the engine with
 * unbounded shape (real code has cycles), so the caps and the termination
 * rules get their own test: depth, node count, cycles, and the choice of
 * enclosing symbol when references nest.
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const os = require('os');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-code-intel-graph-'));
process.env.HOME = tmpRoot;
process.env.USERPROFILE = tmpRoot;
process.env.KONOHA_HOME = path.join(tmpRoot, '.konoha');
process.env.KONOHA_DB_PATH = path.join(tmpRoot, 'graph.db');

const db = require('../dist/src/db');
const store = require('../dist/src/code_intel/store');
const tools = require('../dist/src/code_intel/tools');
require('../dist/src/file_tools_router').setWorkspaceRoot(tmpRoot);
const { IMPACT_MAX_DEPTH, IMPACT_MAX_NODES } = require('../dist/src/code_intel/config');
const capabilities = require('../dist/src/code_intel/capabilities');
const { detectLanguage } = require('../dist/src/code_intel/parser');
const { parseFileAsync, getParserVersion } = require('../dist/src/code_intel/parser_wasm');
const { buildChunks } = require('../dist/src/code_intel/chunker');
const { CHUNK_MAX_LINES, CHUNK_MAX_CHARS, CHUNK_OVERLAP_LINES } = require('../dist/src/code_intel/config');
const { walk } = require('../dist/src/code_intel/walker');

const _setupConn = db.getConnection();
try {
  db.setupSchema(_setupConn);
} finally {
  _setupConn.close();
}

const REPO = path.join(tmpRoot, 'repo');

const FILES = {
  // Two functions that call each other: the traversal must terminate.
  'cycle.js': [
    'function ping(n) {',
    '  return pong(n);',
    '}',
    '',
    'function pong(n) {',
    '  return ping(n);',
    '}',
    ''
  ].join('\n'),
  // A chain a -> b -> c -> d built from distinct files.
  'chain.js': [
    'function alpha() {',
    '  return beta();',
    '}',
    '',
    'function beta() {',
    '  return gamma();',
    '}',
    ''
  ].join('\n'),
  'deep.js': [
    'function gamma() {',
    '  return delta();',
    '}',
    ''
  ].join('\n'),
  'leaf.js': [
    'function delta() {',
    '  return 1;',
    '}',
    ''
  ].join('\n'),
  // Nested symbols: the reference sits inside `inner`, so `inner` is the
  // enclosing symbol, not the outer function.
  'nested.js': [
    'function outer() {',
    '  function inner() {',
    '    return delta();',
    '  }',
    '  return inner();',
    '}',
    ''
  ].join('\n'),
  // Many callers, to exercise the node cap.
  'fan.js': Array.from({ length: 30 }, (_, i) => `function caller${i}() {\n  return delta();\n}\n`).join('\n')
};

function buildRepo() {
  fs.mkdirSync(REPO, { recursive: true });
  for (const [rel, body] of Object.entries(FILES)) {
    fs.writeFileSync(path.join(REPO, rel), body, 'utf8');
  }
}

function run() {
  console.log('Running test_code_intel_graph tests...');
  buildRepo();
  const indexed = tools.code_index({ root: REPO });
  assert.strictEqual(indexed.status, 'fresh', `index failed: ${JSON.stringify(indexed).slice(0, 200)}`);

  // --- cycle termination -------------------------------------------------
  const ping = tools.code_impact({ root: REPO, name: 'ping', max_depth: IMPACT_MAX_DEPTH });
  assert.ok(!ping.error, `code_impact failed: ${ping.error}`);
  assert.ok(ping.dependents.length > 0, 'ping is called by pong, so the cycle must be walked at least once');
  assert.ok(ping.dependents.length < 50, `Cycle must not explode: ${ping.dependents.length} nodes`);
  const pingNames = ping.dependents.map((d) => d.enclosing);
  assert.ok(pingNames.includes('function pong'), 'pong calls ping');
  // A node is never revisited: at most one entry per (path, line).
  const keys = ping.dependents.map((d) => `${d.path}:${d.line}`);
  assert.strictEqual(new Set(keys).size, keys.length, 'Traversal must not emit duplicate reference sites');

  // --- transitive depth --------------------------------------------------
  const depth1 = tools.code_impact({ root: REPO, name: 'delta', max_depth: 1 });
  assert.ok(depth1.dependents.every((d) => d.depth === 1), 'max_depth=1 must yield direct callers only');

  const depth2 = tools.code_impact({ root: REPO, name: 'delta', max_depth: 2 });
  assert.ok(depth2.dependents.some((d) => d.depth === 2), 'gamma and the callers of the nested inner must appear at depth 2');

  const full = tools.code_impact({ root: REPO, name: 'delta' });
  assert.ok(full.max_depth <= IMPACT_MAX_DEPTH, 'Traversal depth is capped by config');
  assert.ok(full.dependents.some((d) => d.depth === 3), 'The chain delta <- gamma <- beta <- alpha reaches depth 3');
  assert.ok(!full.dependents.some((d) => d.depth > IMPACT_MAX_DEPTH));

  // --- enclosing symbol selection ---------------------------------------
  const nested = full.dependents.filter((d) => d.path === 'nested.js' && d.depth === 1);
  assert.strictEqual(nested.length, 1);
  assert.strictEqual(nested[0].enclosing, 'function inner', 'The innermost enclosing symbol owns the reference');
  assert.strictEqual(nested[0].line, 3);
  // One level up, the same file contributes again: inner is now the callee.
  assert.ok(full.dependents.some((d) => d.path === 'nested.js' && d.depth === 2 && d.enclosing === 'function outer'),
    'outer calls inner, so it becomes a depth-2 dependent');

  // --- node cap ----------------------------------------------------------
  const capped = tools.code_impact({ root: REPO, name: 'delta', max_nodes: 5 });
  assert.strictEqual(capped.dependents.length, 5, 'max_nodes must bound the result');
  assert.strictEqual(capped.truncated, true, 'A capped result must say it was capped');

  const wide = tools.code_impact({ root: REPO, name: 'delta', max_nodes: 1000 });
  assert.ok(wide.dependents.length <= IMPACT_MAX_NODES, 'The configured ceiling still applies');

  // --- ordering ----------------------------------------------------------
  const ordered = tools.code_impact({ root: REPO, name: 'delta', max_depth: 3 });
  for (let i = 1; i < ordered.dependents.length; i++) {
    assert.ok(ordered.dependents[i - 1].depth <= ordered.dependents[i].depth, 'Results are ordered by depth');
  }

  // --- unknown symbol ----------------------------------------------------
  const ghost = tools.code_impact({ root: REPO, name: 'neverDeclaredAnywhere' });
  assert.deepStrictEqual(ghost.dependents, []);
  assert.strictEqual(ghost.truncated, false);

  // --- unscoped root still works ----------------------------------------
  const unscoped = tools.code_impact({ name: 'delta', max_depth: 1 });
  assert.ok(unscoped.dependents.length >= 1, 'Omitting root searches every indexed root');

  // --- an unindexed root is an error, not an empty answer ---------------
  const unknownRoot = tools.code_impact({ root: path.join(tmpRoot, 'never-indexed'), name: 'delta' });
  assert.ok(unknownRoot.error, 'A root that was never indexed must be reported as such');

  console.log('✓ Code-intelligence impact graph: cycles, depth, caps, enclosing symbols verified.');
}

async function runAsyncCrossFileEdges() {
  const { indexRepositoryAsync } = require('../dist/src/code_intel/indexer');
  const query = require('../dist/src/code_intel/query');
  const tsRepo = path.join(tmpRoot, 'ts_edges_repo');
  fs.mkdirSync(path.join(tsRepo, 'src', 'auth'), { recursive: true });
  fs.writeFileSync(
    path.join(tsRepo, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(tsRepo, 'src', 'auth', 'jwt.ts'),
    'export interface Auditable { audit(): void; }\nexport function verifyToken(t: string) { return t.length > 0; }\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(tsRepo, 'src', 'base.ts'),
    'export class BaseService { init() { return true; } }\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(tsRepo, 'src', 'session.ts'),
    [
      "import { verifyToken, Auditable } from '@/auth/jwt';",
      "import { BaseService } from './base';",
      "export * from '@/auth/jwt';",
      'export class SessionService extends BaseService implements Auditable {',
      '  audit() { return verifyToken("abc"); }',
      '}',
      ''
    ].join('\n'),
    'utf8'
  );

  const conn = db.getConnection();
  try {
    const idx = await indexRepositoryAsync({ rootPath: tsRepo, conn });
    assert.strictEqual(idx.status, 'fresh');
    assert.ok(idx.edges >= 4, `Expected cross-file imports/reexports/extends/implements edges, got ${idx.edges}`);
    assert.ok(idx.edgesResolved >= 4, `Expected edgesResolved >= 4, got ${idx.edgesResolved}`);

    const edges = conn.prepare(`
    SELECT e.edge_kind, e.specifier, fsrc.rel_path AS src_path, ftgt.rel_path AS tgt_path, stgt.name AS tgt_sym
    FROM code_edges e
    JOIN code_files fsrc ON fsrc.id = e.source_file_id
    LEFT JOIN code_files ftgt ON ftgt.id = e.target_file_id
    LEFT JOIN code_symbols stgt ON stgt.id = e.target_symbol_id
    WHERE e.root_hash = ?
  `).all(idx.rootHash);

    assert.ok(
      edges.some((e) => e.edge_kind === 'imports' && e.src_path === 'src/session.ts' && e.tgt_path === 'src/auth/jwt.ts'),
      'tsconfig @/* alias import must resolve to src/auth/jwt.ts'
    );
    assert.ok(
      edges.some((e) => e.edge_kind === 'reexports' && e.src_path === 'src/session.ts' && e.tgt_path === 'src/auth/jwt.ts'),
      'reexport must resolve target_file_id cleanly'
    );
    assert.ok(
      edges.some((e) => e.edge_kind === 'extends' && e.src_path === 'src/session.ts' && e.tgt_sym === 'BaseService'),
      'extends clause must resolve target_symbol_id BaseService'
    );
    assert.ok(
      edges.some((e) => e.edge_kind === 'implements' && e.src_path === 'src/session.ts' && e.tgt_sym === 'Auditable'),
      'implements clause must resolve target_symbol_id Auditable'
    );

    const baseImpact = query.impact({ rootPath: tsRepo, name: 'BaseService', conn });
    assert.ok(
      baseImpact.nodes.some((n) => n.relPath === 'src/session.ts' && n.kind === 'extends'),
      'query.impact must traverse resolved extends code_edges'
    );
    console.log('✓ Cross-file AST code_edges (aliases, reexports, extends, implements) & impact traversal verified.');
  } finally {
    if (conn && conn.open) conn.close();
  }
}

const GRAMMAR_SAMPLES = [
  {
    lang: 'javascript',
    rel: 'mod.js',
    code: "import fs from 'node:fs';\nexport * from './reexp';\nclass JsService { run() { return fs.existsSync('.'); } }\nconst helper = () => 1;\n",
    expectedSymbols: ['JsService', 'run', 'helper'],
    expectedImportSpec: 'node:fs'
  },
  {
    lang: 'typescript',
    rel: 'svc.ts',
    code: "import type { Req } from './types';\ninterface Token { id: string; }\nexport class SessionSvc extends BaseSvc implements Disposable { getId(): string { return 'a'; } }\n",
    expectedSymbols: ['Token', 'SessionSvc', 'getId'],
    expectedImportSpec: './types'
  },
  {
    lang: 'tsx',
    rel: 'Card.tsx',
    code: "import React from 'react';\nexport function ProfileCard() { return <div><span>ok</span></div>; }\n",
    expectedSymbols: ['ProfileCard'],
    expectedImportSpec: 'react'
  },
  {
    lang: 'python',
    rel: 'cache.py',
    code: "from pkg.core import helpers\nclass Cache:\n    def get(self, key):\n        return helpers(key)\n",
    expectedSymbols: ['Cache', 'get'],
    expectedImportSpec: 'pkg.core'
  },
  {
    lang: 'go',
    rel: 'srv.go',
    code: 'package app\nimport "github.com/acme/repo/internal/auth"\ntype Server struct{}\nfunc (s *Server) Start() error { return nil }\n',
    expectedSymbols: ['Server', 'Start'],
    expectedImportSpec: 'github.com/acme/repo/internal/auth'
  },
  {
    lang: 'rust',
    rel: 'lib.rs',
    code: 'use crate::core::engine;\npub trait Runnable { fn run(&self); }\npub struct Engine {}\nimpl Runnable for Engine { fn run(&self) {} }\n',
    expectedSymbols: ['Runnable', 'Engine'],
    expectedImportSpec: 'crate::core::engine'
  },
  {
    lang: 'c',
    rel: 'buf.c',
    code: '#include "header.h"\nstruct Buffer { int len; };\nint compute_sum(int a, int b) { return a + b; }\n',
    expectedSymbols: ['Buffer', 'compute_sum'],
    expectedImportSpec: 'header.h'
  },
  {
    lang: 'cpp',
    rel: 'runner.cpp',
    code: '#include <vector>\nnamespace engine {\nclass Runner { public: void step(); };\nvoid Runner::step() {}\n}\n',
    expectedSymbols: ['engine', 'Runner', 'step'],
    expectedImportSpec: 'vector'
  },
  {
    lang: 'shell',
    rel: 'deploy.sh',
    code: 'source ./env.sh\nfunction deploy_app() {\n  echo "ok"\n}\n',
    expectedSymbols: ['deploy_app'],
    expectedImportSpec: './env.sh'
  },
  {
    lang: 'sql',
    rel: 'schema.sql',
    code: 'CREATE TABLE users (id INTEGER PRIMARY KEY);\nCREATE VIEW active_users AS SELECT id FROM users;\n',
    expectedSymbols: ['users', 'active_users'],
    expectedImportSpec: null
  }
];

async function testAll10WasmGrammars() {
  const parserVer = getParserVersion();
  assert.ok(parserVer.startsWith('ts-wasm-v1-'), `Unexpected parser version: ${parserVer}`);
  assert.strictEqual(GRAMMAR_SAMPLES.length, 10, 'Expected 10 active WASM grammar samples');

  for (const sample of GRAMMAR_SAMPLES) {
    const parsed = await parseFileAsync(sample.code, sample.lang, sample.rel);
    assert.strictEqual(parsed.parseEngine, 'tree-sitter-wasm', `${sample.lang} must use WASM engine`);
    const names = parsed.symbols.map((s) => s.name);
    for (const expected of sample.expectedSymbols) {
      assert.ok(names.includes(expected), `${sample.lang} missing symbol '${expected}' (got ${names.join(', ')})`);
    }
    if (sample.expectedImportSpec) {
      const specs = (parsed.imports || []).map((i) => i.specifier);
      assert.ok(
        specs.includes(sample.expectedImportSpec),
        `${sample.lang} missing import '${sample.expectedImportSpec}' (got ${specs.join(', ')})`
      );
    }
  }
  console.log('✓ All 10 MIT Tree-sitter WASM grammars parsed symbols and imports accurately');
}

async function testCapabilitiesAndExclusions() {
  assert.strictEqual(capabilities.SUPPORTED_LANGUAGES.length, 16, 'Must define exact 16 supported programming languages');
  assert.deepStrictEqual(capabilities.getExcludedLanguages(), ['java', 'csharp', 'lua']);
  for (const excluded of ['java', 'csharp', 'lua']) {
    assert.strictEqual(capabilities.isLanguageSupported(excluded), false, `${excluded} must not be supported`);
    assert.strictEqual(capabilities.getCapability(excluded), null, `${excluded} capability must be null`);
  }
  assert.strictEqual(detectLanguage('AuthController.java'), null, '.java must not be detected');
  assert.strictEqual(detectLanguage('Program.cs'), null, '.cs must not be detected');
  assert.strictEqual(detectLanguage('init.lua'), null, '.lua must not be detected');

  const excludedParsed = await parseFileAsync('public class Foo {}', 'java', 'Foo.java');
  assert.strictEqual(excludedParsed.parseEngine, 'unsupported');
  assert.deepStrictEqual(excludedParsed.symbols, []);
  const csParsed = await parseFileAsync('public class Bar {}', 'csharp', 'Bar.cs');
  assert.strictEqual(csParsed.parseEngine, 'unsupported');
  const luaParsed = await parseFileAsync('local function hi() end', 'lua', 'hi.lua');
  assert.strictEqual(luaParsed.parseEngine, 'unsupported');

  const fallbackSamples = [
    { lang: 'php', rel: 'index.php', code: 'class Greeter { function hello() { return 1; } }\n', expect: 'Greeter' },
    { lang: 'ruby', rel: 'app.rb', code: 'class Worker\n  def run\n    1\n  end\nend\n', expect: 'Worker' },
    { lang: 'kotlin', rel: 'main.kt', code: 'class Router { }\nfun boot() { }\n', expect: 'boot' },
    { lang: 'swift', rel: 'app.swift', code: 'struct Config { }\nfunc start() { }\n', expect: 'start' },
    { lang: 'dart', rel: 'main.dart', code: 'class AppWidget { }\n', expect: 'AppWidget' },
    { lang: 'elixir', rel: 'mix.ex', code: 'defmodule Core.Server do\n  def start_link, do: :ok\nend\n', expect: 'Server' },
    { lang: 'zig', rel: 'main.zig', code: 'pub fn initEngine() void {}\n', expect: 'initEngine' }
  ];
  for (const s of fallbackSamples) {
    assert.strictEqual(detectLanguage(s.rel), s.lang);
    assert.strictEqual(capabilities.isLanguageSupported(s.lang), true);
    const res = await parseFileAsync(s.code, s.lang, s.rel);
    assert.strictEqual(res.parseEngine, 'lexer', `${s.lang} should route via lexer fallback`);
    assert.ok(res.symbols.some((sym) => sym.name === s.expect), `${s.lang} fallback must extract ${s.expect}`);
  }
  console.log('✓ 16-language capability matrix, fallback parsers, and Java/C#/Lua exclusions verified');
}

async function testStructuredDocsAndConfigs() {
  const md = [
    '# System Architecture',
    'Overview paragraph.',
    '```markdown',
    '# FakeHeadingInsideFence',
    '```',
    '## Indexing Engine',
    'Tree-sitter pipeline.',
    '~~~',
    '## AnotherFakeHeading',
    '~~~',
    '### Chunk Boundaries',
    'Scope details.'
  ].join('\n');
  const mdParsed = await parseFileAsync(md, 'markdown', 'docs/ARCH.md');
  assert.strictEqual(mdParsed.parseEngine, 'structured-markdown');
  const mdNames = mdParsed.symbols.map((s) => s.name);
  assert.deepStrictEqual(mdNames, ['System Architecture', 'Indexing Engine', 'Chunk Boundaries']);
  const chunkSec = mdParsed.symbols.find((s) => s.name === 'Chunk Boundaries');
  assert.strictEqual(chunkSec.parentName, 'Indexing Engine');

  const jsonParsed = await parseFileAsync('{\n  "name": "konoha",\n  "scripts": {}\n}\n', 'json', 'package.json');
  assert.strictEqual(jsonParsed.parseEngine, 'structured-config');
  assert.deepStrictEqual(jsonParsed.symbols.map((s) => s.name), ['name', 'scripts']);

  const yamlParsed = await parseFileAsync('service: api\nports:\n  - 8080\n', 'yaml', 'app.yml');
  assert.deepStrictEqual(yamlParsed.symbols.map((s) => s.name), ['service', 'ports']);

  const tomlParsed = await parseFileAsync('[package]\nname = "demo"\n[dependencies]\nfoo = "1"\n', 'toml', 'Cargo.toml');
  assert.deepStrictEqual(tomlParsed.symbols.map((s) => s.name), ['package', 'dependencies']);

  console.log('✓ Structured Markdown (fence-safe) and JSON/YAML/TOML extractors verified');
}

async function testScopeAwareChunking() {
  const methodBlocks = Array.from({ length: 12 }, (_, idx) => (
    `  method${idx}() {\n    const a = ${idx};\n    const b = a + 1;\n    return b;\n  }\n`
  )).join('\n');
  const src = [
    '/** Docstring attached cleanly to BigService. */',
    'class BigService {',
    methodBlocks,
    '}',
    ''
  ].join('\n');

  const parsed = await parseFileAsync(src, 'javascript', 'big.js');
  const limits = { CHUNK_MAX_LINES, CHUNK_MAX_CHARS, CHUNK_OVERLAP_LINES };
  const chunks = buildChunks(src, parsed.symbols, limits);
  assert.ok(chunks.length >= 2, 'Oversized class should split along child methods cleanly');
  assert.ok(chunks[0].body.includes('/** Docstring attached cleanly'), 'Leading docstring must stay with class header');
  for (const ch of chunks) {
    assert.ok(ch.contentHash && ch.contentHash.length === 24, 'Each chunk must carry normalized contentHash');
  }
  console.log('✓ Scope-aware chunking preserved leading docstrings and split oversized class');
}

function testGitignoreAndContentKind() {
  const repo = path.join(tmpRoot, 'walker_repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.gitignore'), '*.log\ndist/\n!dist/keep.js\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'src', 'app.js'), 'function a() {}\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'tests', 'app.test.js'), 'test("x", () => {});\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'docs', 'GUIDE.md'), '# Guide\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'config.yaml'), 'mode: prod\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'debug.log'), 'ignored\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'dist', 'bundle.js'), 'ignored\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'dist', 'keep.js'), 'export const ok = 1;\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'src', 'Legacy.java'), 'class Legacy {}\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'src', 'Program.cs'), 'class Program {}\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'src', 'init.lua'), 'return {}\n', 'utf8');

  const walked = walk(repo);
  const byRel = new Map<string, { relPath: string; contentKind: string }>(
    walked.files.map((f: { relPath: string; contentKind: string }) => [f.relPath, f])
  );
  assert.ok(byRel.has('src/app.js'));
  assert.strictEqual(byRel.get('src/app.js')?.contentKind, 'code');
  assert.strictEqual(byRel.get('tests/app.test.js')?.contentKind, 'test');
  assert.strictEqual(byRel.get('docs/GUIDE.md')?.contentKind, 'docs');
  assert.strictEqual(byRel.get('config.yaml')?.contentKind, 'config');
  assert.strictEqual(byRel.has('dist/bundle.js'), false, 'dist/ must exclude bundle.js');
  assert.strictEqual(byRel.has('src/Legacy.java'), false, 'walker must exclude .java');
  assert.strictEqual(byRel.has('src/Program.cs'), false, 'walker must exclude .cs');
  assert.strictEqual(byRel.has('src/init.lua'), false, 'walker must exclude .lua');
  console.log('✓ .gitignore filtering and content_kind classification verified');
}

(async () => {
  try {
    run();
    await runAsyncCrossFileEdges();
    await testAll10WasmGrammars();
    await testCapabilitiesAndExclusions();
    await testStructuredDocsAndConfigs();
    await testScopeAwareChunking();
    testGitignoreAndContentKind();
  } finally {
    store.closeConnection();
    rmSyncWithRetry(tmpRoot, { maxRetries: 10, retryDelayMs: 100 });
  }
})();
