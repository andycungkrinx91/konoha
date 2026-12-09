'use strict';

/**
 * Merged Cluster 6 suite: cyber pack opt-in lifecycle (consent/checksum/backup/purge),
 * default clean-install boundary checks, and upgrade residue purging.
 */

const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const Database = require('node:sqlite').DatabaseSync;
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..');
const PACK_ASSET_DIR = 'anthropic-cybersecurity-skills-assets';
const PACK_ROW_WHERE = 'file_path LIKE ? OR file_path LIKE ?';
const PACK_ROW_ARGS = [`%${PACK_ASSET_DIR}%`, '%cyber-pack%skills%'];

async function runCyberPackOptInChild(): Promise<void> {
  const db = require('../dist/src/db');
  const cyberPack = require('@konoha/domain').cyberPack;
  const migrate = require('../dist/src/migrate');
  const version = require('../package.json').version;
  const archivePath = path.join(REPO_ROOT, 'dist', `akatsuki-cyber-pack-${version}.tar.zst`);
  const manifestPath = path.join(REPO_ROOT, 'dist', 'manifest.json');

  if (!fs.existsSync(archivePath) || !fs.existsSync(manifestPath)) {
    console.log(`  ⏭ opt-in lifecycle skipped: no local archive at ${archivePath}`);
    return;
  }

  const conn = db.getConnection();
  const countCyber = (skillName: string | null = null): number => {
    const filter = skillName ? 'AND skill_name = ?' : '';
    const args = skillName ? [...PACK_ROW_ARGS, skillName] : PACK_ROW_ARGS;
    return conn.prepare(`SELECT COUNT(*) n FROM skills WHERE (${PACK_ROW_WHERE}) ${filter}`).get(...args).n;
  };

  try {
    db.setupSchema(conn);
    await assert.rejects(
      () => cyberPack.install({ archivePath, manifestPath, conn }),
      (err: { code?: string }) => err.code === 'CYBER_PACK_CONFIRM_REQUIRED'
    );
    assert.strictEqual(cyberPack.getState(conn), 'absent');

    const badManifest = path.join(String(process.env.HOME), 'bad-manifest.json');
    const real = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    fs.writeFileSync(badManifest, JSON.stringify({ ...real, sha256: '0'.repeat(64) }));
    await assert.rejects(() => cyberPack.install({ confirm: true, archivePath, manifestPath: badManifest, conn }), /checksum mismatch/i);
    assert.strictEqual(cyberPack.getState(conn), 'absent');

    const installed = await cyberPack.install({ confirm: true, archivePath, manifestPath, conn });
    assert.strictEqual(installed.state, 'opted-in');
    const consent = JSON.parse(fs.readFileSync(cyberPack.getConsentPath(), 'utf8'));
    assert.strictEqual(consent.sha256, installed.sha256);
    assert.ok(consent.notice.includes('authorised testing'));
    const migrationRow = conn.prepare('SELECT checksum_sha256 FROM schema_migrations WHERE migration_id = ?').get(cyberPack.MIGRATION_ID);
    assert.strictEqual(migrationRow?.checksum_sha256, installed.sha256);

    migrate.migrateSingleSkill('akatsuki-skill', 'src/templates/skills');
    assert.strictEqual(countCyber('akatsuki-skill'), 817);
    assert.strictEqual(countCyber('anbu-skill'), 0);
    assert.strictEqual(cyberPack.status(conn).rows, 817);

    const backupDir = path.join(String(process.env.KONOHA_HOME), 'backups');
    const beforeBackups = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).length : 0;
    const removed = cyberPack.remove({ conn });
    assert.ok(removed.backupPath && fs.existsSync(removed.backupPath));
    assert.ok(fs.readdirSync(backupDir).length > beforeBackups);
    assert.ok(removed.removedRows >= 817 && countCyber() === 0);
    assert.strictEqual(cyberPack.getState(conn), 'removed');
    assert.ok(!fs.existsSync(cyberPack.getPackDir()));
    assert.strictEqual(cyberPack.remove({ conn }).removedRows, 0);

    const insert = conn.prepare('INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, file_path, byte_size, line_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const legacyPath = `${cyberPack.getPackDir()}/skills/legacy-probe/SKILL.md`;
    insert.run('legacy-probe-anbu', 'legacy-probe-anbu', 'reference', null, '# Legacy', legacyPath, 8, 1);
    conn.prepare('UPDATE skills SET skill_name = ?, file_path = ? WHERE name = ?').run('anbu-skill', legacyPath, 'legacy-probe-anbu');
    const reinstalled = await cyberPack.install({ confirm: true, archivePath, manifestPath, version, conn, log: () => {} });
    assert.strictEqual(reinstalled.purgedRows, 1);
    assert.strictEqual(countCyber('anbu-skill'), 0);
    const backup = new Database(reinstalled.purgeBackupPath, { readOnly: true });
    assert.strictEqual(backup.prepare('SELECT COUNT(*) n FROM skills WHERE name = ?').get('legacy-probe-anbu').n, 1);
    backup.close();

    const realBackup = db.backupDatabase;
    const probePath = `${cyberPack.getPackDir()}/skills/legacy-probe2/SKILL.md`;
    insert.run('legacy-probe2-anbu', 'legacy-probe2-anbu', 'reference', null, '# Legacy 2', probePath, 10, 1);
    conn.prepare('UPDATE skills SET skill_name = ?, file_path = ? WHERE name = ?').run('anbu-skill', probePath, 'legacy-probe2-anbu');
    db.backupDatabase = () => { throw new Error('simulated backup failure'); };
    let aborted = false;
    try {
      await cyberPack.install({ confirm: true, archivePath, manifestPath, version, conn, log: () => {} });
    } catch (err) {
      aborted = /simulated backup failure/.test(err instanceof Error ? err.message : String(err));
    } finally {
      db.backupDatabase = realBackup;
    }
    assert.ok(aborted && countCyber('anbu-skill') === 1);
    conn.prepare('DELETE FROM skills WHERE name IN (?, ?)').run('legacy-probe-anbu', 'legacy-probe2-anbu');
    console.log('  ✓ cyber pack consent, checksum, lifecycle, backup, and legacy purge verified');
  } finally {
    conn.close();
  }
}

async function runBoundaryChild(): Promise<void> {
  const db = require('../dist/src/db');
  const cyberPack = require('@konoha/domain').cyberPack;
  const migrate = require('../dist/src/migrate');
  const skillsModule = require('../dist/src/mcp/skills');
  const version = require('../package.json').version;
  const archivePath = path.join(REPO_ROOT, 'dist', `akatsuki-cyber-pack-${version}.tar.zst`);
  const manifestPath = path.join(REPO_ROOT, 'dist', 'manifest.json');

  const conn = db.getConnection();
  const countCyber = (skillName: string | null = null): number => {
    const filter = skillName ? 'AND skill_name = ?' : '';
    const args = skillName ? [...PACK_ROW_ARGS, skillName] : PACK_ROW_ARGS;
    return conn.prepare(`SELECT COUNT(*) n FROM skills WHERE (${PACK_ROW_WHERE}) ${filter}`).get(...args).n;
  };

  try {
    db.setupSchema(conn);
    assert.strictEqual(cyberPack.getState(conn), 'absent');
    assert.strictEqual(countCyber('akatsuki-skill'), 0);
    assert.strictEqual(countCyber('anbu-skill'), 0);
    assert.ok(!fs.existsSync(path.join(REPO_ROOT, 'src', 'templates', 'skills', 'akatsuki-skill', 'references', PACK_ASSET_DIR)));

    const anbuCount = migrate.migrateSingleSkill('anbu-skill', 'src/templates/skills');
    assert.ok(anbuCount > 0 && !skillsModule.getSkill('anbu-skill', 'anbu').includes('"error"'));

    if (fs.existsSync(archivePath) && fs.existsSync(manifestPath)) {
      await cyberPack.install({ confirm: true, archivePath, manifestPath, conn });
      assert.strictEqual(cyberPack.getState(conn), 'opted-in');
      const count = migrate.migrateSingleSkill('akatsuki-skill', 'src/templates/skills');
      assert.ok(count >= 817 && countCyber('akatsuki-skill') === 817 && countCyber('anbu-skill') === 0);
      const findDpapi = JSON.parse(skillsModule.findSkill('dpapi', 5, 'akatsuki'));
      assert.ok(findDpapi.found > 0 && findDpapi.results.some((r: { name: string }) => r.name === 'akatsuki-skill/abusing-dpapi-for-credential-access'));
      assert.ok(JSON.parse(skillsModule.findSkill('T1555', 5, 'akatsuki')).found > 0);
      assert.ok(skillsModule.getSkill('akatsuki-skill/abusing-dpapi-for-credential-access', 'akatsuki').includes('T1555.004'));
      assert.ok(skillsModule.getSkill('akatsuki-skill/abusing-dpapi-for-credential-access', '@kage').includes('SKILL_AUTHORIZATION_DENIED'));
      const rem = cyberPack.remove({ conn });
      assert.ok(rem.removedRows >= 817 && countCyber() === 0 && cyberPack.getState(conn) === 'removed');
    } else {
      console.log(`  ⏭ archive absent (${archivePath}); opt-in indexing checks skipped`);
    }

    assert.strictEqual(skillsModule.findInMirror('../../etc/passwd'), null);
    assert.strictEqual(skillsModule.findInMirror('/etc/shadow'), null);
    assert.strictEqual(skillsModule.findInMirror('C:\\Windows\\cmd.exe'), null);
    const trav = skillsModule.getSkill('../../etc/passwd');
    assert.ok(trav.includes('"error"') || trav.includes('not found'));
    console.log('  ✓ default clean install, anbu isolation, and traversal checks passed');
  } finally {
    conn.close();
  }
}

if (process.argv.includes('--opt-in-child')) {
  runCyberPackOptInChild().catch((err) => { console.error(err); process.exit(1); });
} else if (process.argv.includes('--boundary-child')) {
  runBoundaryChild().catch((err) => { console.error(err); process.exit(1); });
} else {
  const { getGlobalHarnessSkillTargets } = require('@konoha/domain');

  const runSandboxChild = (homeDir: string, flag: string) => {
    const konohaDir = path.join(homeDir, '.konoha');
    fs.mkdirSync(konohaDir, { recursive: true });
    execFileSync(process.execPath, [__filename, flag], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      timeout: 120000,
      env: {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        KONOHA_HOME: konohaDir,
        KONOHA_DB_PATH: path.join(konohaDir, 'konoha.db')
      }
    });
  };

  const runInSandbox = (home: string, script: string): string => {
    const prelude = "const path = require('path'); const fs = require('fs'); const os = require('os');\n";
    return execFileSync(process.execPath, ['-e', prelude + script], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, HOME: home, USERPROFILE: home, KONOHA_DB_PATH: path.join(home, '.konoha', 'konoha.db') }
    });
  };

  const runUpgradeCyberPackPurge = (tmpRoot: string) => {
    console.log('\n=== 3. Upgrade Cyber Pack Residue Purge ===');
    const home = path.join(tmpRoot, 'purge_home');
    fs.mkdirSync(home, { recursive: true });
    let out = runInSandbox(home, "const { purgeLegacyResidue } = require('@konoha/domain').cyberPack; process.stdout.write(JSON.stringify({ result: purgeLegacyResidue(null, {}) }));");
    assert.strictEqual(JSON.parse(out).result, null);

    const residueDirs = getGlobalHarnessSkillTargets(home).slice(0, 3).map((t: { skillsDir: string }) =>
      path.join(t.skillsDir, 'akatsuki-skill', 'references', PACK_ASSET_DIR)
    );
    residueDirs.push(path.join(home, '.konoha', 'skills', 'akatsuki-skill', 'references', PACK_ASSET_DIR));
    for (const dir of residueDirs) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'payload.md'), 'legacy');
    }
    out = runInSandbox(home, "const { purgeLegacyResidue } = require('@konoha/domain').cyberPack; const r = purgeLegacyResidue(null, {}); process.stdout.write(JSON.stringify({ purged: r && r.purged, dirs: r ? r.removedDirs : [] }));");
    assert.strictEqual(JSON.parse(out).purged, true);
    for (const dir of residueDirs) assert.ok(!fs.existsSync(dir), `purge must delete ${dir}`);

    out = runInSandbox(home, `
      const Database = require('@konoha/kernel').SqliteDatabase;
      const { setupSchema } = require('@konoha/kernel').dbSchemaFacade;
      const cp = require('@konoha/domain').cyberPack;
      const dbPath = path.join(process.env.HOME, '.konoha', 'konoha.db');
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const d = new Database(dbPath);
      setupSchema(d);
      d.prepare('INSERT INTO skills (name, skill_name, type, file_path, content) VALUES (?, ?, ?, ?, ?)').run('ordinary-skill', 'ordinary-skill', 'skill', '/workspace/skills/ordinary-skill/SKILL.md', 'keep me');
      d.prepare('INSERT INTO skills (name, skill_name, type, file_path, content) VALUES (?, ?, ?, ?, ?)').run('victim', 'victim', 'skill', '/workspace/skills/akatsuki-skill/references/anthropic-cybersecurity-skills-assets/x.md', 'drop me');
      d.prepare('INSERT INTO skill_chunks (skill_name, chunk_index, chunk_text) VALUES (?, ?, ?)').run('ordinary-skill', 0, 'ordinary chunk');
      d.prepare('INSERT INTO skill_chunks (skill_name, chunk_index, chunk_text) VALUES (?, ?, ?)').run('victim', 0, 'cyber chunk');
      const r = cp.purgeLegacyResidue(d, {});
      const skills = d.prepare('SELECT name FROM skills ORDER BY name').all().map((x) => x.name);
      const chunks = d.prepare('SELECT skill_name FROM skill_chunks ORDER BY skill_name').all().map((x) => x.skill_name);
      d.close();
      process.stdout.write(JSON.stringify({ removedRows: r && r.removedRows, skills, chunks }));
    `);
    const scoped = JSON.parse(out);
    assert.strictEqual(scoped.removedRows, 1);
    assert.deepStrictEqual(scoped.skills, ['ordinary-skill']);
    assert.deepStrictEqual(scoped.chunks, ['ordinary-skill']);

    out = runInSandbox(home, "const cp = require('@konoha/domain').cyberPack; fs.mkdirSync(path.join(cp.getPackDir(), 'skills'), { recursive: true }); fs.writeFileSync(cp.getConsentPath(), JSON.stringify({ accepted: true })); const r = cp.purgeLegacyResidue(null, {}); process.stdout.write(JSON.stringify({ result: r, state: cp.status(null).state, exists: fs.existsSync(cp.getPackDir()) }));");
    const optedIn = JSON.parse(out);
    assert.ok(optedIn.result === null && optedIn.state === 'opted-in' && optedIn.exists);

    const upHome = path.join(tmpRoot, 'purge_up_home');
    const skillsDir = path.join(upHome, 'src-skills');
    fs.mkdirSync(path.join(skillsDir, 'plain-skill'), { recursive: true });
    fs.writeFileSync(path.join(skillsDir, 'plain-skill', 'SKILL.md'), '---\nname: plain-skill\ndescription: d\n---\n\nbody\n');
    const upResidue = path.join(upHome, '.konoha', 'skills', 'akatsuki-skill', 'references', PACK_ASSET_DIR);
    fs.mkdirSync(upResidue, { recursive: true });
    fs.writeFileSync(path.join(upResidue, 'payload.md'), 'legacy');
    out = runInSandbox(upHome, `
      const { runMigration } = require(${JSON.stringify(path.join(REPO_ROOT, 'dist', 'src', 'migrate.js'))});
      runMigration({ skillsDir: ${JSON.stringify(skillsDir)}, skipEmbeddings: true, timeBudgetSeconds: 20 })
        .then((r) => process.stdout.write(JSON.stringify({ ok: r && r.ok })))
        .catch((e) => process.stdout.write(JSON.stringify({ ok: false, err: e.message })));
    `);
    assert.strictEqual(JSON.parse(out).ok, true);
    assert.ok(!fs.existsSync(upResidue), 'runMigration must purge cyber residue');
    console.log('  ✓ cyber-pack upgrade residue purge checks passed');
  };

  console.log('Running test_cyber_pack_surface merged suite...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-cyberpack-surface-'));
  try {
    console.log('\n=== 1. Cyber Pack Opt-In Lifecycle ===');
    runSandboxChild(path.join(tmpRoot, 'optin'), '--opt-in-child');
    console.log('\n=== 2. Anthropic Cybersecurity Pack Opt-In Boundary & Traversal ===');
    runSandboxChild(path.join(tmpRoot, 'boundary'), '--boundary-child');
    runUpgradeCyberPackPurge(tmpRoot);
    console.log('\nAll test_cyber_pack_surface assertions passed cleanly!');
  } finally {
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}
