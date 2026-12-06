#!/usr/bin/env node
'use strict';

/**
 * Regression test for:
 * 1. Upgrade/migration client config path healing (Pi mcp-adapter, OpenCode,
 *    Antigravity, Cursor, Claude, Command Code, Codex, OMP) with SHA-256
 *    pre-modification backups in ~/.konoha/backups/configs/.
 * 2. Running `konoha init --yes --no-embed` via synced `~/.konoha/dist/bin/cli.js`
 *    without a repository `src/` tree (mirrors `dist/templates/`).
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function runWithIsolatedHome(
  homeDir: string,
  cwd: string,
  args: string[],
  extraEnv: Record<string, string> = {}
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_CONFIG_HOME: path.join(homeDir, '.config'),
      KONOHA_HOME: path.join(homeDir, '.konoha'),
      KONOHA_SKILLS_DB_DIR: path.join(homeDir, '.konoha'),
      KONOHA_DB_PATH: path.join(homeDir, '.konoha', 'konoha.db'),
      KONOHA_TEST_SANDBOX: '1',
      KONOHA_SEMANTIC_SEARCH: '0',
      KONOHA_SKIP_UV_INSTALL: '1',
      KONOHA_SKIP_RTK_INSTALL: '1',
      NPM_CONFIG_PREFIX: '',
      KONOHA_UPGRADE_SOURCE_ROOT: '',
      KONOHA_PACK_BRIDGE_SOURCE_ROOT: '',
      ...extraEnv
    }
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function normSlashes(value: string): string {
  return value.replace(/\\\\/g, '/').replace(/\\/g, '/');
}

function findFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findFilesRecursive(full));
    else out.push(full);
  }
  return out;
}

function testUpgradeHealsAllClientPathsWithBackups(): void {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-client-mig-'));
  try {
    const konohaDir = path.join(homeDir, '.konoha');
    fs.mkdirSync(path.join(konohaDir, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(konohaDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(konohaDir, 'bin', 'cli.js'), '// legacy cli\n');
    fs.writeFileSync(path.join(konohaDir, 'file_tools_mcp.js'), '// stale flat mcp\n');
    fs.writeFileSync(path.join(konohaDir, 'file_tools_launcher.js'), '// stale flat launcher\n');
    fs.writeFileSync(path.join(konohaDir, 'workflow_reminder.js'), '// stale reminder\n');
    fs.writeFileSync(path.join(konohaDir, 'file_tools_launcher.sh'), '# legacy launcher stub\n');
    fs.mkdirSync(path.join(homeDir, '.agents', 'skills'), { recursive: true });

    const fixtures: Array<{ rel: string; body: string; expected: string[]; preserve: string }> = [
      {
        rel: '.pi/agent/mcp-adapter.json',
        body: JSON.stringify({
          userSetting: 'keep-pi-adapter',
          mcpServers: { konoha: { command: 'node', args: [path.join(konohaDir, 'file_tools_mcp.js')] } }
        }),
        expected: ['/.konoha/dist/src/file_tools_launcher.js'],
        preserve: 'keep-pi-adapter'
      },
      {
        rel: '.pi/agent/mcp.json',
        body: JSON.stringify({
          mcpServers: { konoha: { command: 'node', args: [path.join(konohaDir, 'file_tools_launcher.js')] } }
        }),
        expected: ['/.konoha/dist/src/file_tools_launcher.js'],
        preserve: 'konoha'
      },
      {
        rel: '.opencode/opencode.json',
        body: JSON.stringify({
          userNote: 'preserve-opencode',
          mcp: { konoha: { command: ['node', path.join(konohaDir, 'file_tools_mcp.js')] } }
        }),
        expected: ['/.konoha/dist/src/file_tools_launcher.js'],
        preserve: 'preserve-opencode'
      },
      {
        rel: '.config/opencode/opencode.json',
        body: JSON.stringify({
          mcp: { konoha: { command: ['node', path.join(konohaDir, 'file_tools_launcher.js')] } }
        }),
        expected: ['/.konoha/dist/src/file_tools_launcher.js'],
        preserve: 'mcp'
      },
      {
        rel: '.gemini/config/mcp_config.json',
        body: JSON.stringify({
          mcpServers: { konoha: { command: 'node', args: [path.join(konohaDir, 'file_tools_mcp.js')] } }
        }),
        expected: ['/.konoha/dist/src/file_tools_launcher.js'],
        preserve: 'mcpServers'
      },
      {
        rel: '.gemini/antigravity-cli/settings.json',
        body: JSON.stringify({ cmd: path.join(konohaDir, 'file_tools_launcher.sh') }),
        expected: ['/.konoha/dist/src/file_tools_launcher.sh'],
        preserve: 'cmd'
      },
      {
        rel: '.cursor/settings.json',
        body: JSON.stringify({
          'editor.fontSize': 14,
          cmd: path.join(konohaDir, 'file_tools_launcher.sh'),
          hook: path.join(konohaDir, 'workflow_reminder.js')
        }),
        expected: [
          '/.konoha/dist/src/file_tools_launcher.sh',
          '/.konoha/dist/src/workflow/sannin-orchestrator/workflow_reminder.js'
        ],
        preserve: 'editor.fontSize'
      },
      {
        rel: '.claude.json',
        body: JSON.stringify({
          mcpServers: { konoha: { command: 'node', args: [path.join(konohaDir, 'file_tools_mcp.js')] } }
        }),
        expected: ['/.konoha/dist/src/file_tools_launcher.js'],
        preserve: 'konoha'
      },
      {
        rel: '.commandcode/settings.json',
        body: JSON.stringify({
          hooks: [{ command: `node "${path.join(konohaDir, 'workflow_reminder.js')}"` }]
        }),
        expected: ['/.konoha/dist/src/workflow/sannin-orchestrator/workflow_reminder.js'],
        preserve: 'hooks'
      },
      {
        rel: '.codex/config.toml',
        body: `model = "gpt-5"\n[mcp_servers.konoha]\nargs = ["${path.join(konohaDir, 'file_tools_launcher.js')}"]\n`,
        expected: ['/.konoha/dist/src/file_tools_launcher.js'],
        preserve: 'model = "gpt-5"'
      },
      {
        rel: '.omp/agent/mcp.json',
        body: JSON.stringify({
          mcpServers: { konoha: { command: 'node', args: [path.join(konohaDir, 'file_tools_mcp.js')] } }
        }),
        expected: ['/.konoha/dist/src/file_tools_launcher.js'],
        preserve: 'mcpServers'
      }
    ];

    for (const fx of fixtures) {
      const target = path.join(homeDir, fx.rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, fx.body, 'utf8');
    }

    const script = `
      (async () => {
        const { runForcedRuntimeSync } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js'))});
        const { migrateLegacyClientConfigPaths } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'commands', 'doctor_clients.js'))});
        const syncResult = await runForcedRuntimeSync(${JSON.stringify(ROOT)}, undefined, { migrateClientPaths: true, skipEmbeddings: true });
        const secondPass = migrateLegacyClientConfigPaths();
        const dirProbe = ${JSON.stringify(path.join(homeDir, 'unreadable-dir-config'))};
        require('node:fs').mkdirSync(dirProbe, { recursive: true });
        const errProbe = migrateLegacyClientConfigPaths([dirProbe]);
        process.stdout.write('\\n__OUT__' + JSON.stringify({ syncResult, secondPass, errProbe }) + '\\n');
      })().catch((err) => { console.error(err); process.exit(1); });
    `;

    const res = runWithIsolatedHome(homeDir, ROOT, ['-e', script]);
    assert.strictEqual(res.status, 0, `runForcedRuntimeSync subprocess failed:\n${res.stderr}\n${res.stdout}`);
    const markerLine = res.stdout.split(/\r?\n/).find((l) => l.startsWith('__OUT__'));
    if (!markerLine) throw new Error(`missing __OUT__ line:\n${res.stdout}`);
    const parsed = JSON.parse(markerLine.slice('__OUT__'.length)) as {
      syncResult: { ok: boolean; migratedConfigs?: string[]; migrationErrors?: string[] };
      secondPass: { migrated: string[]; errors: string[] };
      errProbe: { errors: string[] };
    };

    assert.strictEqual(parsed.syncResult.ok, true, `expected syncResult.ok=true: ${JSON.stringify(parsed.syncResult)}`);
    assert.deepStrictEqual(parsed.syncResult.migrationErrors || [], []);
    assert.deepStrictEqual(parsed.secondPass.migrated, [], 'second pass must be idempotent');
    assert.ok(parsed.errProbe.errors.length === 1, 'unreadable directory target must report error without crashing');

    for (const fx of fixtures) {
      const target = path.join(homeDir, fx.rel);
      const updated = fs.readFileSync(target, 'utf8');
      const normalized = normSlashes(updated);
      assert.ok(normalized.includes(fx.preserve), `must preserve ${fx.preserve} in ${fx.rel}`);
      for (const expectedSub of fx.expected) {
        assert.ok(normalized.includes(expectedSub), `expected ${expectedSub} in ${fx.rel}, got:\n${normalized}`);
      }
      assert.ok(parsed.syncResult.migratedConfigs?.includes(target), `${fx.rel} must appear in migratedConfigs`);
    }

    const piBackups = findFilesRecursive(path.join(konohaDir, 'backups', 'configs', 'pi', 'global'));
    const opencodeBackups = findFilesRecursive(path.join(konohaDir, 'backups', 'configs', 'opencode', 'global'));
    assert.ok(piBackups.length >= 2, 'Pi pre-modification backups must be stored under backups/configs/pi/global/');
    assert.ok(opencodeBackups.length >= 2, 'OpenCode pre-modification backups must be stored under backups/configs/opencode/global/');
    const adapterBak = piBackups.find((p) => p.includes('mcp-adapter'));
    assert.ok(adapterBak, 'Pi mcp-adapter.json backup must exist');
    assert.ok(fs.readFileSync(adapterBak, 'utf8').includes('file_tools_mcp.js'), 'Backup must retain pre-migration path');

    assert.ok(
      fs.existsSync(path.join(konohaDir, 'dist', 'templates', 'skills', 'genin-skill', 'SKILL.md')),
      'dist/templates/skills/genin-skill/SKILL.md must be mirrored during upgrade sync'
    );
    assert.ok(
      fs.existsSync(path.join(konohaDir, 'packages', 'motion', 'dist', 'index.js')),
      'packages/motion dist mirror must be synced'
    );
  } finally {
    rmSyncWithRetry(homeDir, { recursive: true, force: true });
  }
  console.log('  ok   (1) upgrade config healing + SHA-256 backups + runtime mirrors verified');
}

function testInitYesFromSyncedKonohaRuntimeWithoutRepo(): void {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-synced-init-'));
  try {
    const konohaDir = path.join(homeDir, '.konoha');
    const syncScript = `
      const { installCliRuntime } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_install.js'))});
      const { installFileTools } = require(${JSON.stringify(path.join(ROOT, 'dist', 'src', 'deploy_installer.js'))});
      installFileTools(true);
      installCliRuntime({ sourceRoot: ${JSON.stringify(ROOT)}, throwOnError: true });
    `;
    const seedRes = runWithIsolatedHome(homeDir, ROOT, ['-e', syncScript]);
    assert.strictEqual(seedRes.status, 0, `seed synced ~/.konoha failed:\n${seedRes.stderr}\n${seedRes.stdout}`);

    // Remove source marker and src/ mirror so the spawned synced CLI must rely purely on ~/.konoha/dist/templates
    rmSyncWithRetry(path.join(konohaDir, '.package_root'), { recursive: false, force: true });
    assert.strictEqual(fs.existsSync(path.join(konohaDir, 'src')), false, '~/.konoha/src must stay absent');
    assert.ok(
      fs.existsSync(path.join(konohaDir, 'dist', 'templates', 'skills', 'genin-skill', 'SKILL.md')),
      'synced runtime must ship dist/templates/skills/genin-skill/SKILL.md'
    );

    const piAdapter = path.join(homeDir, '.pi', 'agent', 'mcp-adapter.json');
    fs.mkdirSync(path.dirname(piAdapter), { recursive: true });
    fs.writeFileSync(
      piAdapter,
      JSON.stringify({ mcpServers: { konoha: { command: 'node', args: [path.join(konohaDir, 'file_tools_mcp.js')] } } }),
      'utf8'
    );

    const syncedCli = path.join(konohaDir, 'dist', 'bin', 'cli.js');
    const initRes = runWithIsolatedHome(homeDir, homeDir, [syncedCli, 'init', '--yes', '--no-embed']);
    assert.strictEqual(
      initRes.status,
      0,
      `synced cli init --yes failed (exit ${initRes.status}):\nSTDERR:\n${initRes.stderr}\nSTDOUT:\n${initRes.stdout}`
    );
    const combinedOutput = `${initRes.stdout}\n${initRes.stderr}`;
    assert.ok(!combinedOutput.includes('Packaged canonical skill missing'), `unexpected missing skill error:\n${combinedOutput}`);
    assert.ok(!combinedOutput.includes('Agent template not found'), `unexpected missing agents.yaml error:\n${combinedOutput}`);

    assert.ok(
      fs.existsSync(path.join(homeDir, '.agents', 'skills', 'genin-skill', 'SKILL.md')),
      'init must seed ~/.agents/skills/genin-skill/SKILL.md'
    );
    assert.ok(fs.existsSync(path.join(konohaDir, 'konoha.db')), 'init must create konoha.db');
    const { DatabaseSync } = require('node:sqlite') as {
      DatabaseSync: new (p: string) => {
        prepare: (sql: string) => { get: (...a: unknown[]) => { name?: string } | undefined };
        close: () => void;
      };
    };
    const db = new DatabaseSync(path.join(konohaDir, 'konoha.db'));
    const geninRow = db.prepare('SELECT name FROM skills WHERE name = ?').get('genin-skill');
    db.close();
    assert.strictEqual(geninRow?.name, 'genin-skill', 'konoha.db must index genin-skill');

    const adapterAfter = normSlashes(fs.readFileSync(piAdapter, 'utf8'));
    assert.ok(
      adapterAfter.includes('/.konoha/dist/src/file_tools_launcher.js'),
      `synced init must heal Pi mcp-adapter.json, got:\n${adapterAfter}`
    );
    assert.ok(
      findFilesRecursive(path.join(konohaDir, 'backups', 'configs', 'pi', 'global')).length >= 1,
      'init client-path migration must preserve backup before rewrite'
    );

    const verRes = runWithIsolatedHome(homeDir, homeDir, [syncedCli, '--version']);
    assert.strictEqual(verRes.status, 0, `synced cli --version failed:\n${verRes.stderr}`);
  } finally {
    rmSyncWithRetry(homeDir, { recursive: true, force: true });
  }
  console.log('  ok   (2) synced ~/.konoha/dist/bin/cli.js init --yes --no-embed verified without repo tree');
}

function main(): void {
  console.log('Running test_upgrade_client_migration_and_synced_init...');
  testUpgradeHealsAllClientPathsWithBackups();
  testInitYesFromSyncedKonohaRuntimeWithoutRepo();
  console.log('\nAll test_upgrade_client_migration_and_synced_init checks passed!');
}

main();
