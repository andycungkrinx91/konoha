#!/usr/bin/env node
'use strict';

/**
 * Phase D contract: every tunable comes from ONE loader, and `config get` must
 * report both the effective value and where it came from. The loader lives in
 * bin/lib/config_defaults.js — bin/lib/paths.js requires it, so it must stay
 * dependency-free or the CLI dies on a require cycle.
 *
 * Also guards against re-introducing the literals this phase removed.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'dist', 'bin', 'cli.js');

const { CONFIG_DEFAULTS, DEFAULT_KEYS, getConfigValue } = require('../dist/bin/lib/config_defaults');

function run(args, env = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env, KONOHA_SEMANTIC_SEARCH: '0' },
    timeout: 60000
  });
}

function check() {
  console.log('Running test_config_centralization...');

  // The loader is dependency-free: requiring it must not pull in paths.js.
  const loaderDeps = new Set();
  (function walk(mod) {
    for (const child of (mod?.children || [])) {
      const rel = path.relative(ROOT, child.filename);
      if (loaderDeps.has(rel)) continue;
      loaderDeps.add(rel);
      if (rel.startsWith('bin') || rel.startsWith('src')) walk(child);
    }
  })(require.cache[require.resolve('../dist/bin/lib/config_defaults')]);
  assert.ok(
    !loaderDeps.has(path.join('dist', 'bin', 'lib', 'paths.js')),
    'config_defaults must not require bin/lib/paths.js (cycle)'
  );
  console.log('  ok   loader is cycle-free');

  // Every documented default resolves to itself when no user config exists.
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_cfg_'));
  const env = { HOME: sandbox, USERPROFILE: sandbox };
  try {
    for (const key of DEFAULT_KEYS) {
      const out = run(['config', 'get', key, '--json'], env);
      const parsed = JSON.parse(out);
      assert.strictEqual(parsed.key, key);
      assert.strictEqual(parsed.value, CONFIG_DEFAULTS[key], `${key} default mismatch`);
      assert.strictEqual(parsed.source, 'default', `${key} must report source=default`);
    }
    console.log(`  ok   ${DEFAULT_KEYS.length} defaults resolve with source=default`);

    // A user override must win and be reported as source=user.
    run(['config', 'set', 'ui_port', '1500'], env);
    const overridden = JSON.parse(run(['config', 'get', 'ui_port', '--json'], env));
    assert.strictEqual(overridden.value, 1500);
    assert.strictEqual(overridden.source, 'user');
    console.log('  ok   user override wins and reports source=user');

    // The override must reach the consumer, not just the accessor.
    const resolved = execFileSync(process.execPath, ['-e',
      "process.stdout.write(String(require('./dist/bin/lib/paths').UI_PORT))"
    ], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
    assert.strictEqual(resolved.trim(), '1500', 'UI_PORT must read the user override');
    console.log('  ok   override reaches bin/lib/paths');

    // The install build/migrate ceiling must come from config too: 2.2.19
    // hardcoded 900000 in four places, so a slow proxy could not be accommodated.
    run(['config', 'set', 'install_build_migrate_timeout_ms', '1800000'], env);
    const timeout = execFileSync(process.execPath, ['-e',
      "process.stdout.write(String(require('./dist/bin/lib/paths').INSTALL_BUILD_MIGRATE_TIMEOUT_MS))"
    ], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
    assert.strictEqual(timeout.trim(), '1800000', 'INSTALL_BUILD_MIGRATE_TIMEOUT_MS must read the user override');
    const runtimeInstall = fs.readFileSync(path.join(ROOT, 'dist', 'bin', 'lib', 'runtime_install.js'), 'utf8');
    assert.ok(
      !/timeout:\s*900000\b/.test(runtimeInstall),
      'bin/lib/runtime_install.js must not hardcode a 900000 ms timeout'
    );
    console.log('  ok   install build/migrate timeout comes from config');

    // getConfigValue falls back only for keys with no default.
    assert.strictEqual(getConfigValue('definitely_not_a_key', 42), 42);
    assert.strictEqual(getConfigValue('ui_port'), CONFIG_DEFAULTS.ui_port);
    console.log('  ok   getConfigValue fallback semantics');

    // applyConfigEnv bridges config.json to the many `process.env.X` readers.
    // Defaults are never seeded (the consumer owns them), explicit env wins,
    // and ciphertext is skipped unless a decryptor is supplied.
    const { applyConfigEnv } = require('../dist/bin/lib/config_defaults');
    const fakeEnv: Record<string, string | undefined> = {};
    const seeded = applyConfigEnv({
      env: fakeEnv,
      config: {
        session_ttl_ms: 1000,
        nine_router_url: 'http://127.0.0.1:9999/v1',
        konoha_allowed_roots: '/tmp/proj-a:/tmp/proj-b',
        bootstrap_password: 'enc:v1:deadbeef',
        ui_port: 1500
      }
    });
    assert.deepStrictEqual(seeded.sort(), ['KONOHA_9ROUTER_URL', 'KONOHA_ALLOWED_ROOTS', 'KONOHA_SESSION_TTL_MS']);
    assert.strictEqual(fakeEnv.KONOHA_SESSION_TTL_MS, '1000');
    assert.strictEqual(fakeEnv.KONOHA_9ROUTER_URL, 'http://127.0.0.1:9999/v1');
    assert.strictEqual(fakeEnv.KONOHA_ALLOWED_ROOTS, '/tmp/proj-a:/tmp/proj-b');
    assert.strictEqual(fakeEnv.KONOHA_BOOTSTRAP_PASSWORD, undefined, 'ciphertext must not leak into env');
    assert.strictEqual(fakeEnv.KONOHA_UI_PORT, undefined, 'default-only keys must not be seeded');

    const preserved = { KONOHA_SESSION_TTL_MS: '42' };
    applyConfigEnv({ env: preserved, config: { session_ttl_ms: 1000 } });
    assert.strictEqual(preserved.KONOHA_SESSION_TTL_MS, '42', 'explicit env must win over config.json');

    const decrypted: Record<string, string | undefined> = {};
    applyConfigEnv({
      env: decrypted,
      config: { bootstrap_password: 'enc:v1:deadbeef' },
      decrypt: (v) => (v === 'enc:v1:deadbeef' ? 'konohagakure' : v)
    });
    assert.strictEqual(decrypted.KONOHA_BOOTSTRAP_PASSWORD, 'konohagakure');
    console.log('  ok   applyConfigEnv seeds only user-set keys, env wins');

    // An upgrade must leave ~/.konoha/config.json byte-identical: shipped
    // defaults live in code, so new keys appear without rewriting user values.
    const cfgPath = path.join(sandbox, '.konoha', 'config.json');
    const before = fs.readFileSync(cfgPath, 'utf8');
    const upgradeSrc = fs.readFileSync(path.join(ROOT, 'dist', 'bin', 'commands', 'upgrade.js'), 'utf8');
    assert.ok(
      !/writeConfigFileAtomic|writeFileSync\(CONFIG_FILE/.test(upgradeSrc),
      'bin/commands/upgrade.js must never write ~/.konoha/config.json'
    );
    const after = fs.readFileSync(cfgPath, 'utf8');
    assert.strictEqual(after, before, 'upgrade must not rewrite the user config file');
    console.log('  ok   upgrade never rewrites ~/.konoha/config.json');
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }

  // Top-level src/*.ts modules must import the layout-tolerant loader
  // (src/config_access.ts) rather than bin/lib/config_defaults directly, and
  // src/ must contain zero legacy .js shims.
  const directDefaults: string[] = [];
  const legacyShims: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, 'src'), { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.js')) legacyShims.push(entry.name);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) continue;
    const text = fs.readFileSync(path.join(ROOT, 'src', entry.name), 'utf8');
    if (/(?:require\(|from\s+)['"][^'"]*bin\/lib\/config_defaults['"]/.test(text)) directDefaults.push(entry.name);
  }
  assert.deepStrictEqual(legacyShims, [], `src/ must have zero .js shims: ${legacyShims.join(', ')}`);
  assert.deepStrictEqual(
    directDefaults,
    [],
    `top-level src modules must require ./config_access, not bin/lib/config_defaults: ${directDefaults.join(', ')}`
  );
  console.log('  ok   src modules route config through ./config_access with zero .js shims');

  // No re-introduced literals on the paths this phase centralized.
  const banned: Array<[string, RegExp, string]> = [
    ['bin/lib/ui_service.ts', /(?<!\d)1404(?!\d)/, '1404'],
    ['bin/lib/ui_commands.ts', /(?<!\d)1404(?!\d)/, '1404'],
    ['bin/lib/ui_build.ts', /(?<!\d)1404(?!\d)/, '1404'],
    ['bin/commands/init.ts', /(?<!\d)1404(?!\d)/, '1404'],
    ['bin/commands/uninstall.ts', /(?<!\d)1404(?!\d)/, '1404'],
    ['bin/commands/upgrade.ts', /(?<!\d)1404(?!\d)/, '1404'],
    ['bin/commands/doctor_services.ts', /(?<!\d)1404(?!\d)/, '1404'],
    ['src/web_server.ts', /(?<!\d)1404(?!\d)/, '1404'],
    ['packages/adapters/src/http/web_server.ts', /(?<!\d)1404(?!\d)/, '1404'],
    ['src/web/controllers/core_controller.ts', /(?<!\d)19999(?!\d)/, '19999'],
    ['packages/adapters/src/http/web/controllers/core_controller.ts', /(?<!\d)19999(?!\d)/, '19999'],
    ['src/bridge/manager.ts', /(?<!\d)19999(?!\d)/, '19999'],
    ['src/nine_router.ts', /(?<!\d)20128(?!\d)/, '20128'],
    ['src/nine_router.ts', /(?<!\d)11434(?!\d)/, '11434'],
    ['src/nine_router.ts', /(?<!\d)8080(?!\d)/, '8080'],
    ['packages/kernel/src/db_bridges.ts', /(?<!\d)1313(?!\d)/, '1313'],
    ['src/bridge/gateway.ts', /=\s*19999\)/, '19999'],
    ['src/bridge/tool_payload.ts', /=\s*24000;/, 'DEFAULT_MAX_TOOL_OUTPUT_CHARS literal'],
    ['src/mcp/three_asset/model_router.ts', /:20128\//, '20128'],
    ['src/mcp/three_asset/blender_installer.ts', /=\s*['"`]https:\/\/download\.blender\.org/, 'blender release index'],
    ['src/mcp/web_search.ts', /['"`]https:\/\/(?:html\.)?duckduckgo\.com/, 'duckduckgo endpoint'],
    ['src/mcp/build_spec.ts', /['"`]https:\/\/www\.tasteskill\.dev/, 'taste-skill docs URL'],
    ['src/skill_manager.ts', /['"`]https:\/\/skills\.sh\/api\/search/, 'skills registry URL'],
    ['packages/kernel/src/auth.ts', /12 \* 60 \* 60 \* 1000/, 'session TTL literal'],
    ['src/web_server.ts', /12 \* 60 \* 60 \* 1000/, 'web token TTL literal'],
    ['packages/adapters/src/http/web_server.ts', /12 \* 60 \* 60 \* 1000/, 'web token TTL literal'],
    ['bin/commands/bridge.ts', /(?<!\d)1313(?!\d)/, '1313'],
    ['src/rtk_installer.ts', /['"`]https:\/\/github\.com\/rtk-ai/, 'rtk install repo'],
    ['src/rtk_installer.ts', /['"`]https:\/\/raw\.githubusercontent\.com\/rtk-ai/, 'rtk install script'],
    ['packages/domain/src/cyber_pack.ts', /['"`]https:\/\/github\.com\/andycungkrinx91/, 'release base URL'],
    ['bin/commands/upgrade.ts', /['"`]https:\/\/api\.github\.com/, 'github API URL'],
    ['src/skill_manager.ts', /`https:\/\/github\.com\//, 'github repo URL'],
    ['src/web/controllers/skills_controller.ts', /`https:\/\/github\.com\//, 'github repo URL'],
    ['packages/adapters/src/http/web/controllers/skills_controller.ts', /`https:\/\/github\.com\//, 'github repo URL'],
    ['src/mcp/build_spec.ts', /['"`]https:\/\/www\.framer\.com/, 'framer marketplace URL'],
    ['src/mcp/build_spec_source.ts', /['"`]https:\/\/www\.framer\.com/, 'framer marketplace URL'],
    ['packages/domain/src/workflow/chunin-intel/framer_marketplace_rea.ts', /['"`]https:\/\/www\.framer\.com/, 'framer marketplace URL'],
    ['packages/domain/src/workflow/jonin-builder/project_skill_generator.ts', /['"`]https:\/\/www\.framer\.com/, 'framer marketplace URL'],
    ['src/telegram/poller.ts', /['"`]https:\/\/api\.telegram\.org/, 'telegram API base'],
    ['src/telegram/notifier.ts', /['"`]https:\/\/api\.telegram\.org/, 'telegram API base'],
    ['src/bridge/handlers/openai.ts', /['"`]https:\/\/api\.openai\.com/, 'openai base URL'],
    ['src/mcp/three_asset/blender_installer.ts', /['"`]https:\/\/pypi\.org/, 'pypi JSON endpoint'],
    ['bin/lib/extension.ts', /https:\/\/astral\.sh/, 'uv installer URL'],
    ['bin/commands/upgrade.ts', /https:\/\/registry\.npmjs\.org/, 'npm registry URL'],
    ['packages/kernel/src/provider_sources.ts', /=\s*1200;/, 'PROBE_TIMEOUT_MS literal'],
    ['src/mcp/worktree_isolation.ts', /=\s*30000;/, 'GIT_TIMEOUT_MS literal'],
    ['src/mcp/workflow_common.ts', /=\s*180000;/, 'AISLOP_GATE_TIMEOUT_MS literal'],
    ['src/mcp/workflow_common.ts', /=\s*98;/, 'MINIMUM_CONFIDENCE literal']
  ];
  for (const [rel, re, label] of banned) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!re.test(src), `${rel} must read ${label} from config, not declare it`);
  }
  console.log(`  ok   no re-introduced literals (${banned.length} files checked)`);

  console.log('All config centralization checks passed');
}

check();