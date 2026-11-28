#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  console.log('Running test_core_ts_batch13.js...');

  const modules = [
    'code_intel/graph_resolver',
    'code_intel/provenance',
    'code_intel/store',
    'memory_brain_graph',
    'memory_brain_lifecycle',
    'memory_brain_maintenance',
    'migrate',
    'migrate_references',
    'persona_memory_items'
  ];

  for (const modRel of modules) {
    assert.ok(fs.existsSync(path.join(ROOT, 'src', `${modRel}.ts`)), `missing src/${modRel}.ts`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'src', `${modRel}.js`)), false, `unexpected shim src/${modRel}.js`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'dist', `${modRel}.js`)), false, `unexpected flat dist/${modRel}.js`);
    const compiledPath = path.join(ROOT, 'dist', 'src', `${modRel}.js`);
    assert.ok(fs.existsSync(compiledPath), `missing ${compiledPath}`);
    const loaded = require(compiledPath);
    assert.ok(Object.keys(loaded).length > 0, `empty exports for dist/src/${modRel}.js`);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-b13-'));
  const prevHome = process.env.HOME;
  const prevDbPath = process.env.KONOHA_DB_PATH;
  const prevSemantic = process.env.KONOHA_SEMANTIC_SEARCH;

  const db = require('../dist/src/db');
  const origDbPath = db.DB_PATH;

  try {
    const testDbDir = path.join(tmpRoot, '.konoha');
    fs.mkdirSync(testDbDir, { recursive: true });
    const testDbPath = path.join(testDbDir, 'konoha.db');
    process.env.HOME = tmpRoot;
    process.env.KONOHA_DB_PATH = testDbPath;
    process.env.KONOHA_SEMANTIC_SEARCH = '0';
    db.DB_PATH = testDbPath;

    // Code intelligence provenance, store, and cross-file graph resolver
    const provenance = require('../dist/src/code_intel/provenance');
    assert.strictEqual(provenance.classifyEngineProvenance('tree-sitter-wasm').provenance, 'parser');
    assert.strictEqual(provenance.classifyEngineProvenance('lexer').verified, false);
    assert.strictEqual(provenance.resolveRefProvenance('lexer', null).resolved, false);
    assert.strictEqual(
      provenance.classifySemanticStatus({ enabled: false, semanticFailed: true, failureReason: 'offline' }).semanticStatus,
      'disabled'
    );

    const store = require('../dist/src/code_intel/store');
    const graphResolver = require('../dist/src/code_intel/graph_resolver');
    const codeRepo = path.join(tmpRoot, 'sample-repo');
    fs.mkdirSync(path.join(codeRepo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(codeRepo, 'lib', 'util.js'), 'exports.helper = () => 1;\n');
    fs.writeFileSync(path.join(codeRepo, 'index.js'), 'const { helper } = require("./lib/util");\n');

    const codeDbPath = path.join(tmpRoot, 'code_intel.db');
    db.DB_PATH = codeDbPath;
    const ciConn = store.openConnection();
    try {
      const rootHash = store.ensureRoot(ciConn, codeRepo);
      const utilId = store.writeFile(
        ciConn,
        rootHash,
        {
          relPath: 'lib/util.js',
          language: 'javascript',
          byteSize: 28,
          lineCount: 1,
          contentHash: store.contentHash('exports.helper = () => 1;\n')
        },
        {
          parseEngine: 'tree-sitter-wasm',
          symbols: [{ name: 'helper', kind: 'function', startLine: 1, endLine: 1, language: 'javascript' }],
          refs: [],
          imports: []
        },
        [{ startLine: 1, endLine: 1, body: 'exports.helper = () => 1;', symbolName: 'helper' }]
      );
      const idxId = store.writeFile(
        ciConn,
        rootHash,
        {
          relPath: 'index.js',
          language: 'javascript',
          byteSize: 42,
          lineCount: 1,
          contentHash: store.contentHash('require("./lib/util")')
        },
        {
          parseEngine: 'tree-sitter-wasm',
          symbols: [],
          refs: [{ targetName: 'helper', kind: 'call', line: 1 }],
          imports: [{ specifier: './lib/util', edgeKind: 'imports' }]
        },
        [{ startLine: 1, endLine: 1, body: 'const { helper } = require("./lib/util");' }]
      );
      assert.ok(utilId > 0 && idxId > 0);
      const resolvedCount = graphResolver.resolveEdgesForRoot(ciConn, rootHash, codeRepo);
      assert.strictEqual(resolvedCount, 1, 'relative require edge should resolve to lib/util.js');
      const neighbors = store.getFileGraphNeighbors(ciConn, utilId);
      assert.ok(neighbors.incoming.some((d) => d.rel_path === 'index.js'));
      assert.ok(neighbors.inboundRefs.some((d) => d.rel_path === 'index.js'));
      assert.strictEqual(graphResolver.resolveEdgesForRoot(ciConn, 'missing-root', codeRepo), 0);
      assert.throws(
        () => store.writeChunkEmbeddingsById(ciConn, rootHash, ' ', [{ chunkId: 1, vector: [1, 0] }]),
        /embedding_model is required/
      );
    } finally {
      store.closeConnection(ciConn);
    }

    // Memory items, lifecycle, knowledge graph, and maintenance
    const memDbPath = path.join(tmpRoot, 'memory.db');
    const items = require('../dist/src/persona_memory_items');
    const lifecycle = require('../dist/src/memory_brain_lifecycle');
    const graph = require('../dist/src/memory_brain_graph');
    const maintenance = require('../dist/src/memory_brain_maintenance');

    const mem1 = items.saveMemory('anbu', 'Always validate API input schemas.', 'Input Guard', 'rule', 'security', 2, codeRepo, null, 'sess-1', memDbPath);
    const mem2 = items.saveMemory({
      agentName: 'anbu',
      content: 'always validate api input schemas.',
      title: 'Input Guard Dup',
      projectPath: codeRepo,
      sessionId: 'sess-1',
      verified: false,
      dbPath: memDbPath
    });
    assert.ok(mem1 && mem2 && mem1 !== mem2);
    assert.strictEqual(items.memoryContentExists('Always validate API input schemas.', 'anbu', null, null, memDbPath), true);
    assert.strictEqual(items.memoryContentExists('   ', 'anbu', null, null, memDbPath), false);

    assert.throws(
      () => lifecycle.correctMemory({ id: 'nonexistent-id', newContent: 'Updated', dbPath: memDbPath }),
      /not found/i
    );
    const verified = lifecycle.verifyMemory({ id: mem1, actor: 'kage', evidenceRef: 'audit#1', dbPath: memDbPath });
    assert.strictEqual(verified.verification_status, 'confirmed');
    const link = graph.linkMemories({
      sourceId: mem1,
      targetId: mem2,
      relationType: 'supports',
      evidenceRef: 'review#1',
      dbPath: memDbPath
    });
    assert.strictEqual(link.relation_type, 'supports');
    const trav = graph.traverseKnowledgeGraph({ memoryId: mem1, depth: 1, projectPath: codeRepo, dbPath: memDbPath });
    assert.ok(trav.nodes.length >= 2 && trav.edges.length >= 1);

    const dryMaint = maintenance.runMemoryMaintenance({ projectPath: codeRepo, dryRun: true, dbPath: memDbPath });
    assert.ok(dryMaint.proposed.some((p) => p.action === 'deduplicate' && p.memory_id === mem2));
    const appliedMaint = maintenance.runMemoryMaintenance({ projectPath: codeRepo, dryRun: false, dbPath: memDbPath });
    assert.ok(appliedMaint.applied >= 1);
    const revertedMaint = maintenance.revertMaintenanceRun({ runId: appliedMaint.run_id, dbPath: memDbPath });
    assert.strictEqual(revertedMaint.ok, true);

    // Migrate references, migrate API, and CLI shim entrypoint
    const migrateRefs = require('../dist/src/migrate_references');
    const migrate = require('../dist/src/migrate');
    const skillsDir = path.join(tmpRoot, 'skills');
    const skillFolder = path.join(skillsDir, 'genin-skill');
    fs.mkdirSync(path.join(skillFolder, 'references'), { recursive: true });
    fs.writeFileSync(
      path.join(skillFolder, 'SKILL.md'),
      '---\nname: genin-skill\ndescription: Code exploration skill\n---\n# Genin Skill\nExplore cleanly.\n'
    );
    fs.writeFileSync(
      path.join(skillFolder, 'references', 'guide.md'),
      '# Reference Guide\nUse bounded reads.\n'
    );

    const migDbPath = path.join(tmpRoot, 'mig.db');
    const migRes = await migrate.runMigration({
      skillsDir,
      dbPath: migDbPath,
      clean: true,
      skipEmbeddings: true,
      requireSkill: ['genin-skill']
    });
    assert.strictEqual(migRes.ok, true);
    assert.ok(migRes.indexed >= 2, 'must index SKILL.md and reference');

    const failMig = await migrate.runMigration({
      skillsDir,
      dbPath: migDbPath,
      skipEmbeddings: true,
      requireSkill: ['nonexistent-skill']
    });
    assert.strictEqual(failMig.ok, false, 'missing required skill must fail closed');

    const conn = migrate.setupDb(migDbPath);
    try {
      const refCount = migrateRefs._migrateReferences(conn, skillFolder, 'genin-skill', false, () => {});
      assert.strictEqual(refCount, 1);
    } finally {
      conn.close();
    }

    const cliHelp = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'src', 'migrate.js'), '--help'], {
      cwd: ROOT,
      env: { ...process.env, HOME: tmpRoot, KONOHA_DB_PATH: migDbPath },
      encoding: 'utf8'
    });
    assert.strictEqual(cliHelp.status, 0, cliHelp.stderr);
    assert.ok(cliHelp.stdout.includes('Usage: migrate.js'));

    // Requiring bin/commands/migrate.js directly must not trigger src/migrate.ts CLI entrypoint
    const cmdMigrate = require('../dist/bin/commands/migrate');
    assert.strictEqual(typeof cmdMigrate.cmdMigrate, 'function');

    console.log('✓ All test_core_ts_batch13 checks passed cleanly!');
  } finally {
    db.DB_PATH = origDbPath;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevDbPath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbPath;
    if (prevSemantic === undefined) delete process.env.KONOHA_SEMANTIC_SEARCH;
    else process.env.KONOHA_SEMANTIC_SEARCH = prevSemantic;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
