'use strict';

/**
 * Merged Cluster 7 suite: doctor 3D toolchain isolation, 8-client coverage,
 * vector embedding health diagnostics, and grammar auto-repair.
 */

const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function runGrammarRepairChild(): void {
  const { repairFileToolsSubsystem } = require('../dist/bin/commands/doctor_runtime');
  const { SKILLS_DB_DIR } = require('../dist/bin/lib/paths');

  interface GrammarRepairRecord {
    component: string;
    status: string;
    details: unknown;
  }
  const records: GrammarRepairRecord[] = [];
  let repairs = 0;
  let errors = 0;
  const context = {
    record: (component: string, status: string, details: unknown) => records.push({ component, status, details }),
    incrementRepairs: () => { repairs += 1; },
    markError: () => { errors += 1; }
  };

  repairFileToolsSubsystem(context);

  const grammarsDir = path.join(SKILLS_DB_DIR, 'assets', 'grammars');
  assert.strictEqual(errors, 0, `Expected 0 errors from repairFileToolsSubsystem, got ${errors}`);
  assert.ok(repairs >= 1, `Expected repairs >= 1 when restoring missing grammars, got ${repairs}`);
  assert.ok(fs.existsSync(path.join(grammarsDir, 'grammars.lock.json')), 'grammars.lock.json must be restored');
  assert.ok(fs.existsSync(path.join(grammarsDir, 'tree-sitter-javascript.wasm')), 'tree-sitter-javascript.wasm must be restored');
  const grammarRecord = records.find((r) => r.component.includes('assets/grammars'));
  assert.ok(grammarRecord && grammarRecord.status === 'REPAIRED',
    `Expected REPAIRED status, got ${grammarRecord ? grammarRecord.status : 'missing'}`);

  const secondRecords: GrammarRepairRecord[] = [];
  let secondRepairs = 0;
  repairFileToolsSubsystem({
    record: (component: string, status: string, details: unknown) => secondRecords.push({ component, status, details }),
    incrementRepairs: () => { secondRepairs += 1; },
    markError: () => { errors += 1; }
  });
  const secondGrammarRecord = secondRecords.find((r) => r.component.includes('assets/grammars'));
  assert.strictEqual(secondRepairs, 0, `Expected 0 repairs on healthy second run, got ${secondRepairs}`);
  assert.ok(secondGrammarRecord && secondGrammarRecord.status === 'HEALTHY', 'Second run must report HEALTHY');

  fs.unlinkSync(path.join(grammarsDir, 'tree-sitter-python.wasm'));
  const thirdRecords: GrammarRepairRecord[] = [];
  let thirdRepairs = 0;
  repairFileToolsSubsystem({
    record: (component: string, status: string, details: unknown) => thirdRecords.push({ component, status, details }),
    incrementRepairs: () => { thirdRepairs += 1; },
    markError: () => { errors += 1; }
  });
  const thirdGrammarRecord = thirdRecords.find((r) => r.component.includes('assets/grammars'));
  assert.ok(fs.existsSync(path.join(grammarsDir, 'tree-sitter-python.wasm')), 'Deleted wasm must be restored');
  assert.ok(thirdGrammarRecord && thirdGrammarRecord.status === 'REPAIRED', 'Partial deletion must report REPAIRED');
  assert.ok(thirdRepairs >= 1, 'Partial deletion must increment repairs');
}

if (process.argv.includes('--child')) {
  runGrammarRepairChild();
  process.exit(0);
}

if (process.argv.includes('--embed-health')) {
  runEmbeddingHealthChild();
  process.exit(0);
}

if (process.argv.includes('--repair-deps-child')) {
  runDependencyRepairChild();
  process.exit(0);
}

require('./helpers/isolate_db.ts');

function runEmbeddingHealthChild(): void {
  const dbPath = String(process.env.KONOHA_DB_PATH || '');
  assert.ok(dbPath, 'KONOHA_DB_PATH must be set for embedding health check');
  const Database = require('@konoha/kernel').SqliteDatabase;
  const { checkEmbeddingHealth } = require('../dist/bin/commands/doctor_services');
  const { measureEmbeddingCoverage } = require('../dist/bin/commands/init_migration');

  const conn = new Database(dbPath);
  try {
    conn.exec(`
      CREATE TABLE IF NOT EXISTS skills (name TEXT PRIMARY KEY, content TEXT, type TEXT);
      CREATE TABLE IF NOT EXISTS skill_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        skill_name TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_text TEXT,
        embedding BLOB
      );
    `);
    const insSkill = conn.prepare("INSERT INTO skills (name, content, type) VALUES (?, ?, 'skill')");
    for (const name of ['a', 'b']) insSkill.run(name, `body for ${name}`);
    const insChunk = conn.prepare('INSERT INTO skill_chunks (skill_name, chunk_index, chunk_text, embedding) VALUES (?, ?, ?, ?)');
    insChunk.run('a', 0, 'chunk for a', Buffer.alloc(16));
    insChunk.run('b', 0, 'chunk for b', null);

    const nextRow = () => {
      const rows: Array<{ name: string; status: string; detail: string }> = [];
      checkEmbeddingHealth({ record: (name: string, status: string, detail: string) => rows.push({ name, status, detail }) });
      assert.strictEqual(rows.length, 1, 'exactly one embedding row is recorded');
      return rows[0];
    };

    const partial = nextRow();
    assert.strictEqual(partial.name, 'Vector Embeddings (semantic search)');
    assert.strictEqual(partial.status, 'WARNING');
    assert.ok(/1\/2 skills unembedded/.test(partial.detail) && partial.detail.includes('konoha migrate --rebuild-embeddings'));

    const coverage = measureEmbeddingCoverage(dbPath);
    assert.strictEqual(coverage.canonicalPending, 1, `expected 1 pending skill, got ${JSON.stringify(coverage)}`);

    conn.prepare('UPDATE skill_chunks SET embedding = ? WHERE skill_name = ?').run(Buffer.alloc(16), 'b');
    const healthy = nextRow();
    assert.strictEqual(healthy.status, 'HEALTHY');
    assert.ok(healthy.detail.includes('2 skills covered'));

    conn.exec('DELETE FROM skills; DELETE FROM skill_chunks;');
    assert.strictEqual(nextRow().status, 'INFO');

    process.env.KONOHA_SEMANTIC_SEARCH = '0';
    const disabled = nextRow();
    assert.strictEqual(disabled.status, 'WARNING');
    assert.ok(disabled.detail.includes('KONOHA_SEMANTIC_SEARCH') && disabled.detail.includes('Fix:'));
    delete process.env.KONOHA_SEMANTIC_SEARCH;
  } finally {
    conn.close();
  }
}

function testDoctor3dIsolation(): void {
  console.log('\n=== 1. Doctor 3D Toolchain Isolation ===');
  const { check3DToolchain, record3DChecks } = require('../dist/src/doctor_3d');
  const storageManager = require('../dist/src/mcp/three_asset/storage_manager');

  interface DoctorRow {
    component: string;
    status: string;
    details: unknown;
  }
  const rows: DoctorRow[] = [];
  check3DToolchain((component: string, status: string, details: unknown) => {
    rows.push({ component, status, details });
  }, false);

  assert.strictEqual(rows.length, 5, 'Must emit exactly 5 3D toolchain rows');
  const names = rows.map((r) => r.component);
  for (const expected of [
    '3D Deterministic Generator',
    '3D Blender Refinement',
    '3D DCC-MCP Bridge',
    '3D Output Directory',
    '3D GPU Acceleration'
  ]) {
    assert.ok(names.includes(expected), `Missing row ${expected}`);
  }
  for (const r of rows) {
    assert.notStrictEqual(r.status, 'FAILED', `Row ${r.component} must not be marked FAILED for optional tools`);
  }

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_doc3d_'));
  const fakeOutputDir = path.join(tmpHome, 'nonexistent_3d_dir');
  const origGetOutputRoot = storageManager.getOutputRoot;
  storageManager.getOutputRoot = () => fakeOutputDir;
  try {
    const warnRows: DoctorRow[] = [];
    check3DToolchain((c: string, s: string, d: unknown) => {
      if (c === '3D Output Directory') warnRows.push({ component: c, status: s, details: d });
    }, false);
    assert.strictEqual(warnRows.length, 1);
    assert.strictEqual(warnRows[0].status, 'WARNING');
    assert.strictEqual(fs.existsSync(fakeOutputDir), false);

    const repairRows: DoctorRow[] = [];
    check3DToolchain((c: string, s: string, d: unknown) => {
      if (c === '3D Output Directory') repairRows.push({ component: c, status: s, details: d });
    }, true);
    assert.strictEqual(repairRows.length, 1);
    assert.strictEqual(repairRows[0].status, 'REPAIRED');
    assert.strictEqual(fs.existsSync(fakeOutputDir), true);

    const healthyRows: DoctorRow[] = [];
    check3DToolchain((c: string, s: string, d: unknown) => {
      if (c === '3D Output Directory') healthyRows.push({ component: c, status: s, details: d });
    }, false);
    assert.strictEqual(healthyRows.length, 1);
    assert.strictEqual(healthyRows[0].status, 'HEALTHY');
  } finally {
    storageManager.getOutputRoot = origGetOutputRoot;
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }

  const compatRows: DoctorRow[] = [];
  record3DChecks((c: string, s: string, d: unknown) => compatRows.push({ component: c, status: s, details: d }));
  assert.strictEqual(compatRows.length, 5, 'record3DChecks must emit 5 rows');

  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = ((...args: Parameters<typeof realFetch>) => {
    fetchCalls += 1;
    return realFetch(...args);
  }) as typeof globalThis.fetch;
  try {
    record3DChecks(() => {});
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.strictEqual(fetchCalls, 0, 'check3DToolchain must not start any network request');
  console.log('  ✓ 3D toolchain diagnostics, auto-repair, and zero-network check passed');
}

function testDoctorClientCoverage(): void {
  console.log('\n=== 2. Doctor Client & 3D Parity Coverage ===');
  const doctor = require('../dist/src/doctor');
  const { SUPPORTED_CLIENTS } = require('../dist/src/agent_manager');
  const doctor3d = require('../dist/src/doctor_3d');

  const report = doctor.getDiagnostics();
  const rows = Array.isArray(report) ? report : (report.checks || report.results || []);
  const components = rows.map((r: { component?: string; name?: string }) => r.component || r.name || '');

  const CLIENT_ROW_HINTS: Record<string, string> = {
    antigravity: 'Antigravity',
    cursor: 'Cursor',
    claude: 'Claude Code',
    opencode: 'OpenCode',
    commandcode: 'Command Code',
    codex: 'Codex',
    pi: 'Pi ',
    omp: 'OMP'
  };

  const readSource = (relPath: string): string => {
    const tsPath = path.join(ROOT, relPath.replace(/\.js$/, '.ts'));
    return fs.readFileSync(fs.existsSync(tsPath) ? tsPath : path.join(ROOT, relPath), 'utf8');
  };
  const tuiSrc = readSource(path.join('bin', 'commands', 'doctor_clients.js'));
  const webSrc = readSource(path.join('src', 'doctor.js'));

  const missing = Object.keys(CLIENT_ROW_HINTS).filter(
    (client) => !components.some((c: string) => c.includes(CLIENT_ROW_HINTS[client]))
  );
  assert.deepStrictEqual(missing, [], `clients missing from doctor: ${missing.join(', ')}`);
  assert.deepStrictEqual(Object.keys(CLIENT_ROW_HINTS).sort(), [...SUPPORTED_CLIENTS].sort());

  for (const needle of ['3D Deterministic Generator', '3D Blender Refinement', '3D Output Directory']) {
    assert.ok(components.includes(needle), `missing doctor row: ${needle}`);
  }

  const status = doctor3d.get3DStatus();
  assert.strictEqual(typeof status.blender.installed, 'boolean');
  assert.strictEqual(typeof status.dcc_mcp.installed, 'boolean');
  assert.ok('version' in status.blender);

  const row = rows.find((r: { component?: string }) => (r.component || '') === '3D Blender Refinement');
  assert.ok(row, 'row missing');
  if (!status.blender.installed || !status.dcc_mcp.installed) {
    assert.strictEqual(row.status, 'NOT INSTALLED');
  } else {
    assert.strictEqual(row.status, 'HEALTHY');
  }

  const candidates = [
    path.join(ROOT, 'apps', 'web', 'src', 'lib', 'features', 'doctor', 'Doctor.svelte'),
    path.join(ROOT, 'apps', 'web', 'src', 'components', 'Doctor.svelte')
  ];
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  assert.ok(file, `Doctor.svelte not found in any known location: ${candidates.join(', ')}`);
  assert.ok(!/7 coding IDEs/.test(fs.readFileSync(file, 'utf8')), 'Doctor.svelte still contains stale client count');

  const missingTui = Object.keys(CLIENT_ROW_HINTS).filter((client) => !tuiSrc.includes(CLIENT_ROW_HINTS[client]));
  assert.deepStrictEqual(missingTui, [], `clients missing from TUI doctor: ${missingTui.join(', ')}`);
  assert.ok(tuiSrc.includes('record3DChecks') && tuiSrc.includes('check3DReadiness'), 'TUI doctor must call 3D checks');
  assert.ok(webSrc.includes('doctor_3d') && tuiSrc.includes('doctor_3d'), 'web and TUI doctor must share src/doctor_3d.js');
  console.log('  ✓ 8-client and shared 3D doctor coverage verified');
}

function testDoctorEmbeddingHealth(): void {
  console.log('\n=== 3. Doctor Embedding Health Diagnostics ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-doctor-embed-'));
  const dbPath = path.join(tmpDir, 'konoha.db');
  try {
    execFileSync(process.execPath, [__filename, '--embed-health'], {
      cwd: ROOT,
      env: { ...process.env, HOME: tmpDir, USERPROFILE: tmpDir, KONOHA_DB_PATH: dbPath },
      stdio: 'inherit'
    });
    console.log('  ✓ embedding health WARNING/HEALTHY/INFO/disabled states verified');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

function testDoctorGrammarRepair(): void {
  console.log('\n=== 4. Doctor Grammar Asset Auto-Repair ===');
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-doctor-grammar-'));
  try {
    const grammarsDir = path.join(tmpHome, '.konoha', 'assets', 'grammars');
    assert.strictEqual(fs.existsSync(grammarsDir), false, 'Precondition: grammarsDir absent in fresh temp home');
    execFileSync(process.execPath, [__filename, '--child'], {
      cwd: ROOT,
      env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome },
      stdio: 'inherit'
    });
    console.log('  ✓ Grammar asset restoration and idempotent health verified');
  } finally {
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }
}

function runDependencyRepairChild(): void {
  const konohaHome = String(process.env.KONOHA_HOME || '');
  assert.ok(konohaHome, 'KONOHA_HOME must be set for dependency repair child');
  const { checkAndRepairRuntimeFiles } = require(path.join(konohaHome, 'dist', 'bin', 'commands', 'doctor_runtime.js'));
  const { SKILLS_DB_DIR } = require(path.join(konohaHome, 'dist', 'bin', 'lib', 'paths.js'));
  const records: Array<{ component: string; status: string; details: string }> = [];
  let repairs = 0;
  let errors = 0;
  checkAndRepairRuntimeFiles({
    record: (component: string, status: string, details: string) => records.push({ component, status, details }),
    incrementRepairs: () => { repairs += 1; },
    markError: () => { errors += 1; }
  });
  const depRow = records.find((r) => r.component === 'Runtime Dependencies (node_modules)');
  const srvRow = records.find((r) => r.component === 'konoha server MCP smoke test');
  assert.ok(depRow && depRow.status === 'REPAIRED', `Expected REPAIRED Runtime Dependencies, got ${JSON.stringify(depRow)}`);
  assert.ok(srvRow && srvRow.status === 'HEALTHY', `Expected HEALTHY server smoke test after repair, got ${JSON.stringify(srvRow)}`);
  assert.strictEqual(errors, 0, `Expected 0 errors after repair, got ${errors} (${JSON.stringify(records)})`);
  assert.ok(repairs >= 1, 'Expected repairs >= 1');
  const resolved = require.resolve('langsmith/run_trees', {
    paths: [path.join(SKILLS_DB_DIR, 'node_modules', '@langchain', 'core')]
  });
  const realNm = fs.realpathSync(path.join(SKILLS_DB_DIR, 'node_modules'));
  assert.ok(fs.realpathSync(resolved).startsWith(realNm + path.sep), `Expected langsmith inside mirror node_modules, got ${resolved}`);
}

function testDoctorDependencyRepairAndServerSmoke(): void {
  console.log('\n=== 5. Doctor Runtime Dependency Repair & Server Smoke ===');
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-doctor-deps-'));
  try {
    const konohaDir = path.join(tmpHome, '.konoha');
    fs.mkdirSync(konohaDir, { recursive: true });
    for (const rel of ['dist', 'packages', 'apps', 'package.json', 'migrations', 'patches', 'assets']) {
      fs.cpSync(path.join(ROOT, rel), path.join(konohaDir, rel), { recursive: true, dereference: true });
    }
    fs.copyFileSync(path.join(ROOT, 'src', 'mcp_tool_manifest.json'), path.join(konohaDir, 'dist', 'src', 'mcp_tool_manifest.json'));
    fs.copyFileSync(path.join(ROOT, 'src', 'file_tools_launcher.sh'), path.join(konohaDir, 'dist', 'src', 'file_tools_launcher.sh'));
    fs.writeFileSync(path.join(konohaDir, '.package_root'), `${ROOT}\n`, 'utf8');

    const nm = path.join(konohaDir, 'node_modules');
    const scope = path.join(nm, '@konoha');
    fs.mkdirSync(scope, { recursive: true });
    for (const entry of fs.readdirSync(path.join(ROOT, 'node_modules'))) {
      if (entry === '@konoha' || entry === '.pnpm' || entry === 'langsmith' || entry === '@langchain') continue;
      const srcEntry = path.join(ROOT, 'node_modules', entry);
      if (entry.startsWith('@') && fs.statSync(srcEntry).isDirectory()) {
        const destScope = path.join(nm, entry);
        fs.mkdirSync(destScope, { recursive: true });
        for (const subPkg of fs.readdirSync(srcEntry)) {
          fs.symlinkSync(path.join(srcEntry, subPkg), path.join(destScope, subPkg), process.platform === 'win32' ? 'junction' : 'dir');
        }
      } else {
        fs.symlinkSync(srcEntry, path.join(nm, entry), process.platform === 'win32' ? 'junction' : 'dir');
      }
    }
    for (const pkgName of fs.readdirSync(path.join(konohaDir, 'packages'))) {
      fs.symlinkSync(path.join(konohaDir, 'packages', pkgName), path.join(scope, pkgName), process.platform === 'win32' ? 'junction' : 'dir');
    }
    for (const appName of fs.readdirSync(path.join(konohaDir, 'apps'))) {
      fs.symlinkSync(path.join(konohaDir, 'apps', appName), path.join(scope, appName), process.platform === 'win32' ? 'junction' : 'dir');
    }
    fs.mkdirSync(path.join(nm, '@langchain'), { recursive: true });
    const coreReal = fs.realpathSync(path.join(ROOT, 'node_modules', '@langchain', 'core'));
    fs.cpSync(coreReal, path.join(nm, '@langchain', 'core'), { recursive: true, dereference: true });
    for (const lcPkg of fs.readdirSync(path.join(ROOT, 'node_modules', '@langchain'))) {
      if (lcPkg === 'core') continue;
      fs.symlinkSync(path.join(ROOT, 'node_modules', '@langchain', lcPkg), path.join(nm, '@langchain', lcPkg), process.platform === 'win32' ? 'junction' : 'dir');
    }

    const childEnv = { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome, KONOHA_HOME: konohaDir };
    delete (childEnv as Record<string, string | undefined>).NODE_PATH;
    execFileSync(process.execPath, [__filename, '--repair-deps-child'], {
      cwd: ROOT,
      env: childEnv,
      stdio: 'inherit'
    });
    console.log('  ✓ Doctor detected missing langsmith/run_trees, repaired @langchain/core from .package_root, and verified server.js MCP smoke');
  } finally {
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }
}

function run(): void {
  console.log('Running test_doctor_surface merged suite...');
  testDoctor3dIsolation();
  testDoctorClientCoverage();
  testDoctorEmbeddingHealth();
  testDoctorGrammarRepair();
  testDoctorDependencyRepairAndServerSmoke();
  console.log('\nAll test_doctor_surface assertions passed cleanly!');
}

run();
