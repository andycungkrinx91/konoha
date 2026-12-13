#!/usr/bin/env node
'use strict';

/**
 * Regression test for:
 * 1. Upgrade/migration client config path healing (Pi mcp-adapter, OpenCode,
 *    Antigravity, Cursor, Claude, Command Code, Codex, OMP) with SHA-256
 *    pre-modification backups in ~/.konoha/backups/configs/.
 * 2. Running `konoha init --yes --no-embed` via synced `~/.konoha/dist/bin/cli.js`
 *    without a repository `src/` tree (mirrors `dist/templates/`).
 * 3. Upgrade verification booting the synced runtime MCP server over stdio and
 *    failing closed when a required workspace package is missing (issue #41).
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

    // Re-running installCliRuntime on an unchanged mirror must skip redundant file writes (copyIfDifferent).
    const mirroredTemplatePath = path.join(konohaDir, 'dist', 'templates', 'skills', 'genin-skill', 'SKILL.md');
    const oldTime = new Date(Date.now() - 120000);
    fs.utimesSync(mirroredTemplatePath, oldTime, oldTime);
    const prevMtimeMs = fs.statSync(mirroredTemplatePath).mtimeMs;
    const secondSyncScript = `
      const { installCliRuntime } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'cli.js'))});
      installCliRuntime({ sourceRoot: ${JSON.stringify(ROOT)}, throwOnError: true });
    `;
    const secondSyncRes = runWithIsolatedHome(homeDir, ROOT, ['-e', secondSyncScript]);
    assert.strictEqual(secondSyncRes.status, 0, `repeat installCliRuntime failed:\n${secondSyncRes.stderr}`);
    const afterMtimeMs = fs.statSync(mirroredTemplatePath).mtimeMs;
    assert.strictEqual(afterMtimeMs, prevMtimeMs, 'Repeated installCliRuntime must skip overwriting unchanged mirrored files');

    // Modify the mirrored copy and verify installCliRuntime restores it when content differs.
    fs.appendFileSync(mirroredTemplatePath, '\n<!-- stale drift -->\n', 'utf8');
    const repairSyncRes = runWithIsolatedHome(homeDir, ROOT, ['-e', secondSyncScript]);
    assert.strictEqual(repairSyncRes.status, 0, `repair installCliRuntime failed:\n${repairSyncRes.stderr}`);
    assert.ok(
      !fs.readFileSync(mirroredTemplatePath, 'utf8').includes('<!-- stale drift -->'),
      'installCliRuntime must overwrite mirrored files whose content drifted'
    );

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

    // `installFileTools` re-copies the package mirror, so a deleted package is
    // healed before the probe runs and cannot prove the guard here. Assert the
    // wiring instead; the probe's own fail-closed behaviour is proven in check (3).
    const initSrc = fs.readFileSync(path.join(ROOT, 'bin', 'commands', 'init.ts'), 'utf8');
    const installIdx = initSrc.indexOf('installFileTools(true);');
    const probeIdx = initSrc.indexOf('probeRuntimeMcpBoot(SKILLS_DB_DIR)');
    assert.ok(installIdx !== -1 && probeIdx > installIdx, 'init must probe the runtime MCP server after installFileTools');
    assert.match(
      initSrc.slice(probeIdx, probeIdx + 400),
      /if \(!bootProbe\.ok\)[\s\S]*process\.exit\(1\)/,
      'init must exit non-zero when the runtime MCP server cannot boot'
    );
  } finally {
    rmSyncWithRetry(homeDir, { recursive: true, force: true });
  }
  console.log('  ok   (2) synced ~/.konoha/dist/bin/cli.js init --yes --no-embed verified without repo tree');
}

function testUpgradeBootsRuntimeMcpServerAndFailsClosed(): void {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-boot-probe-'));
  try {
    const konohaDir = path.join(homeDir, '.konoha');
    // Mirror the real deploy shape: dist/ + packages/ + apps/ + node_modules.
    // The copied apps/*/node_modules symlinks point back at the repo, which would
    // let a deleted workspace package still resolve; drop them like the deploy does.
    const stripNodeModulesLinks = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && !entry.isSymbolicLink()) {
          if (entry.name === 'node_modules') rmSyncWithRetry(full, { recursive: true, force: true });
          else stripNodeModulesLinks(full);
        } else if (entry.isSymbolicLink()) {
          rmSyncWithRetry(full, { force: true });
        }
      }
    };
    for (const rel of ['dist', 'packages', 'apps', 'package.json']) {
      fs.cpSync(path.join(ROOT, rel), path.join(konohaDir, rel), { recursive: true, dereference: true });
    }
    for (const rel of ['dist', 'packages', 'apps']) stripNodeModulesLinks(path.join(konohaDir, rel));

    // installFileTools copies the tool manifest next to the compiled entrypoint.
    fs.copyFileSync(
      path.join(ROOT, 'src', 'mcp_tool_manifest.json'),
      path.join(konohaDir, 'dist', 'src', 'mcp_tool_manifest.json')
    );
    // Link every dependency to the repo store; @konoha/* stays out so a workspace
    // package can only resolve from the mirror itself.
    const mirrorModules = path.join(konohaDir, 'node_modules');
    fs.mkdirSync(mirrorModules, { recursive: true });
    for (const entry of fs.readdirSync(path.join(ROOT, 'node_modules'), { withFileTypes: true })) {
      if (entry.name === '@konoha') continue;
      fs.symlinkSync(path.join(ROOT, 'node_modules', entry.name), path.join(mirrorModules, entry.name), 'junction');
    }

    const probe = `
      const { probeRuntimeMcpBoot, runtimeMcpBootFailure } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_boot_probe.js'))});
      const { runForcedRuntimeSync } = require(${JSON.stringify(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js'))});
      const { rmSyncWithRetry: rm } = require(${JSON.stringify(path.join(ROOT, 'tests', 'helpers', 'fs_cleanup.ts'))});
      const path = require('node:path');
      (async () => {
        const runtimeDir = ${JSON.stringify(konohaDir)};
        const healthy = probeRuntimeMcpBoot(runtimeDir);
        const brokenSync = await runForcedRuntimeSync(${JSON.stringify(ROOT)}, undefined, {
          migrateClientPaths: false,
          skipEmbeddings: true,
          deps: {
            cleanKonohaRuntimeDir: () => ({ errors: [] }),
            installFileTools: () => true,
            installCliRuntime: () => {},
            runMigration: async () => ({ ok: true, missingRequired: [] }),
            syncTemplateSkillsOrThrow: () => {},
            deployKonohaCommands: () => ({ deployed: [], skipped: [] }),
            probeRuntimeMcpBoot: () => ({ ok: false, error: "Cannot find module '@konoha/motion'" })
          }
        });
        // Real fail-closed proof: drop a compiled workspace package the server requires on boot.
        rm(path.join(runtimeDir, 'packages', 'kernel', 'dist', 'index.js'), { force: true });
        const broken = probeRuntimeMcpBoot(runtimeDir);
        const brokenReason = runtimeMcpBootFailure(runtimeDir);
        // Real fail-closed proof: remove the server entrypoint itself.
        rm(path.join(runtimeDir, 'dist', 'src', 'file_tools_mcp.js'), { force: true });
        const noEntry = probeRuntimeMcpBoot(runtimeDir);
        process.stdout.write('\\n__BOOT__' + JSON.stringify({ healthy, broken, brokenReason, noEntry, brokenSync }) + '\\n');
      })().catch((err) => { console.error(err); process.exit(1); });
    `;

    // CI reproduces this via tests/run_all.ts, which exports NODE_PATH at the
    // golden-seed ~/.konoha/node_modules. Export it here too, from a directory
    // outside the mirror, so a deleted package is only resolvable via NODE_PATH.
    // Without the probe's env sanitising the mirror then looks healthy
    // (CI run 47594467664, shard 9/10).
    const seedNodeModules = path.join(homeDir, 'seed-node_modules');
    fs.mkdirSync(path.join(seedNodeModules, '@konoha'), { recursive: true });
    fs.symlinkSync(path.join(ROOT, 'packages', 'kernel'), path.join(seedNodeModules, '@konoha', 'kernel'), 'junction');

    const res = runWithIsolatedHome(homeDir, ROOT, ['-e', probe], {
      NODE_PATH: seedNodeModules,
      KONOHA_SKILLS_DB_DIR: path.join(homeDir, '.konoha'),
      KONOHA_PROJECT_ROOT: ROOT
    });
    assert.strictEqual(res.status, 0, `runtime boot probe subprocess failed:\n${res.stderr}\n${res.stdout}`);
    const markerLine = res.stdout.split(/\r?\n/).find((l) => l.startsWith('__BOOT__'));
    if (!markerLine) throw new Error(`missing __BOOT__ line:\n${res.stdout}`);
    const out = JSON.parse(markerLine.slice('__BOOT__'.length)) as {
      healthy: { ok: boolean; toolCount?: number };
      broken: { ok: boolean; error?: string };
      brokenReason: string | null;
      noEntry: { ok: boolean; error?: string };
      brokenSync: { ok: boolean; reason?: string };
    };

    assert.strictEqual(out.healthy.ok, true, `intact runtime must boot: ${JSON.stringify(out.healthy)}`);
    assert.ok((out.healthy.toolCount || 0) >= 58, `tools/list must return the full tool table, got ${out.healthy.toolCount}`);

    assert.strictEqual(out.broken.ok, false, 'a runtime missing packages/kernel must fail the boot probe');
    assert.match(String(out.broken.error), /Cannot find module '@konoha\/kernel'/);
    assert.match(String(out.brokenReason), /^Runtime MCP server failed to boot: .*Cannot find module/);

    assert.strictEqual(out.noEntry.ok, false, 'a runtime without file_tools_mcp.js must fail the boot probe');
    assert.match(String(out.noEntry.error), /file_tools_mcp\.js missing/);

    assert.strictEqual(out.brokenSync.ok, false, 'runForcedRuntimeSync must fail when the MCP server cannot boot');
    assert.match(String(out.brokenSync.reason), /Runtime MCP server failed to boot: Cannot find module '@konoha\/motion'/);
  } finally {
    rmSyncWithRetry(homeDir, { recursive: true, force: true });
  }
  console.log('  ok   (3) upgrade boot probe boots the synced MCP server and fails closed on a missing workspace package');
}

async function testPnpmSiblingMaterializationAndAutoSetupMarkerUpdate(): Promise<void> {
  const { copyDependencyFrom, listBrokenOrStaleDependencies } = require(path.join(ROOT, 'dist', 'src', 'deploy_installer.js'));
  const { probeRuntimeMcpBoot } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_boot_probe.js'));
  const { runForcedRuntimeSync } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'upgrade_verify.js'));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-issue58-'));
  try {
    // Materialize pnpm virtual store sibling dependencies and verify resolution
    const storeCoreNm = path.join(tmpDir, 'src_nm', '.pnpm', '@langchain+core@1.5.1', 'node_modules');
    fs.mkdirSync(path.join(storeCoreNm, '@langchain', 'core'), { recursive: true });
    fs.mkdirSync(path.join(storeCoreNm, 'langsmith'), { recursive: true });
    fs.writeFileSync(path.join(storeCoreNm, '@langchain', 'core', 'package.json'), JSON.stringify({ name: '@langchain/core', version: '1.5.1' }));
    fs.writeFileSync(path.join(storeCoreNm, 'langsmith', 'package.json'), JSON.stringify({ name: 'langsmith', version: '0.3.0' }));
    fs.writeFileSync(path.join(storeCoreNm, 'langsmith', 'run_trees.js'), 'module.exports = {};\n');
    fs.mkdirSync(path.join(tmpDir, 'src_nm', '@langchain'), { recursive: true });
    fs.symlinkSync(path.join(storeCoreNm, '@langchain', 'core'), path.join(tmpDir, 'src_nm', '@langchain', 'core'), process.platform === 'win32' ? 'junction' : 'dir');

    const destMirror = path.join(tmpDir, 'mirror');
    const destNm = path.join(destMirror, 'node_modules');
    const pkgPath = path.join(destMirror, 'package.json');
    fs.mkdirSync(destNm, { recursive: true });
    fs.writeFileSync(pkgPath, JSON.stringify({ dependencies: { '@langchain/core': '1.5.1' } }));

    assert.strictEqual(copyDependencyFrom(path.join(tmpDir, 'src_nm'), destNm, '@langchain/core'), true);
    assert.ok(fs.existsSync(path.join(destNm, '@langchain', 'core', 'node_modules', 'langsmith', 'run_trees.js')),
      'copyDependencyFrom must materialize .pnpm sibling langsmith/run_trees.js');
    assert.deepStrictEqual(listBrokenOrStaleDependencies(destMirror, pkgPath, ['@langchain/core']), []);

    rmSyncWithRetry(path.join(destNm, '@langchain', 'core', 'node_modules', 'langsmith'), { recursive: true, force: true });
    assert.deepStrictEqual(listBrokenOrStaleDependencies(destMirror, pkgPath, ['@langchain/core']), ['@langchain/core'],
      'listBrokenOrStaleDependencies must detect missing langsmith/run_trees inside mirror');

    // Verify probeRuntimeMcpBoot fails when server.js crashes even if file_tools_mcp.js passes
    const probeDir = path.join(tmpDir, 'probe_mirror');
    for (const rel of ['dist', 'packages', 'apps', 'package.json']) {
      fs.cpSync(path.join(ROOT, rel), path.join(probeDir, rel), { recursive: true, dereference: true });
    }
    fs.copyFileSync(path.join(ROOT, 'src', 'mcp_tool_manifest.json'), path.join(probeDir, 'dist', 'src', 'mcp_tool_manifest.json'));
    const probeNm = path.join(probeDir, 'node_modules');
    fs.mkdirSync(probeNm, { recursive: true });
    for (const entry of fs.readdirSync(path.join(ROOT, 'node_modules'))) {
      if (entry === '@konoha') continue;
      fs.symlinkSync(path.join(ROOT, 'node_modules', entry), path.join(probeNm, entry), process.platform === 'win32' ? 'junction' : 'dir');
    }
    fs.writeFileSync(path.join(probeDir, 'dist', 'src', 'server.js'), "throw new Error(\"Cannot find module 'langsmith/run_trees'\");\n");
    const srvFail = probeRuntimeMcpBoot(probeDir);
    assert.strictEqual(srvFail.ok, false, 'probeRuntimeMcpBoot must fail when server.js crashes');
    assert.match(String(srvFail.error), /server\.js boot failed: .*langsmith\/run_trees/);

    // Verify runForcedRuntimeSync updates .auto_setup_state.json on success
    const fakePkg = path.join(tmpDir, 'fake_pkg');
    fs.mkdirSync(fakePkg, { recursive: true });
    fs.writeFileSync(path.join(fakePkg, 'package.json'), JSON.stringify({ version: '2.2.29' }));
    let writtenVer = '';
    const syncRes = await runForcedRuntimeSync(fakePkg, undefined, {
      migrateClientPaths: false,
      skipEmbeddings: true,
      deps: {
        cleanKonohaRuntimeDir: () => ({ errors: [] }),
        installFileTools: () => true,
        installCliRuntime: () => {},
        runMigration: async () => ({ ok: true, missingRequired: [] }),
        syncTemplateSkillsOrThrow: () => {},
        deployKonohaCommands: () => ({ deployed: [], skipped: [] }),
        probeRuntimeMcpBoot: () => ({ ok: true, toolCount: require('../src/mcp_tool_manifest.json').tools.length }),
        writeAutoSetupMarkers: (v?: string) => { writtenVer = String(v || ''); }
      }
    });
    assert.strictEqual(syncRes.ok, true, `expected syncRes.ok=true, got ${JSON.stringify(syncRes)}`);
    assert.strictEqual(writtenVer, '2.2.29', 'runForcedRuntimeSync must update auto-setup marker version on success');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (4) Issue #58: pnpm sibling copy, langsmith probe, and auto-setup marker update verified');
}

const { runUpgradeMigrationRemediationCases } = require('./helpers/upgrade_migration_remediation_cases.ts');

async function main(): Promise<void> {
  console.log('Running test_upgrade_client_migration_and_synced_init...');
  testUpgradeHealsAllClientPathsWithBackups();
  testInitYesFromSyncedKonohaRuntimeWithoutRepo();
  testUpgradeBootsRuntimeMcpServerAndFailsClosed();
  await testPnpmSiblingMaterializationAndAutoSetupMarkerUpdate();
  runUpgradeMigrationRemediationCases();
  console.log('\nAll test_upgrade_client_migration_and_synced_init checks passed!');
}

main().catch((err) => { console.error(err); process.exit(1); });
