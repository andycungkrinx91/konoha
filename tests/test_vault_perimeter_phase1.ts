#!/usr/bin/env node
'use strict';

/**
 * tests/test_vault_perimeter_phase1.ts
 * End-to-end verification of Konoha Zero-Leakage Credential Vault Phase 1:
 *   1. MCP file tools perimeter (isSecretFilePath + assertWithinAllowed + symlink escape)
 *   2. Self-contained shell & Tier A guardrails (zero-closure Function serialization)
 *   3. Always-on Tier A secret/vault hooks across ALL 8/8 clients with INACTIVE sessions
 *      (Antigravity, Cursor, Claude Code, Command Code, OpenCode, Pi, OMP, Codex)
 *   4. Two-way exact secret redaction (scrubExactSecrets) & memory hygiene (zeroBuffer/s)
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');

const primitives = require('@konoha/primitives');
const fileToolsCommon = require('../dist/src/file_tools/common');
const fileToolsRouterPaths = require('../dist/src/file_tools_router_paths');
const { buildCursorEnforcementHookSource } = require('../dist/src/cursor_hooks');
const { buildClaudeCodeBashGuardSource, buildClaudeCodeNativeBlockerSource } = require('../dist/src/mcp_clients/claude_code_hooks');
const { buildCommandCodeBlockerSource } = require('../dist/src/mcp_clients/command_code_hooks');
const { buildOpenCodePluginSource } = require('../dist/src/opencode_plugin_template');
const { buildPiBlockerExtensionSource } = require('../dist/src/pi_blocker_template');
const { buildOmpBlockerExtensionSource } = require('../dist/src/omp_blocker_template');
const { buildCodexVaultGuardHookSource, buildCodexVaultExecPolicyRules, deployCodexHooks } = require('../dist/src/codex_hooks');
const codexManager = require('../dist/src/codex_manager');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { verifyEightClientTierAParity } = require('./helpers/vault_perimeter_parity.ts');

const REPO_ROOT = path.resolve(__dirname, '..');

function loadTranspiledTsModule(source: string): Record<string, unknown> {
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const customRequire = (id: string) => {
    if (id === '@earendil-works/pi-coding-agent' || id === '@oh-my-pi/pi-coding-agent') {
      return { DefaultResourceLoader: undefined };
    }
    return require(id);
  };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

function testFileToolsPerimeter(tmpBase: string): void {
  const deniedPaths = [
    '/home/alice/.konoha/konoha.db', '/home/alice/.konoha/konoha.db-wal', '/home/alice/.konoha/konoha.db-shm',
    '/home/alice/.konoha/konoha.db.backup-2026', '/home/alice/.konoha/extra.db',
    ...primitives.VAULT_DOT_PROTECTED_FILENAMES.map((name: string) => `/home/alice/.konoha/${name}`),
    '/home/alice/.konoha/.session_token',
    '/home/alice/.konoha/vault.db', '/home/alice/.konoha/vault.db-wal', '/home/alice/.konoha/vault/master.enc',
    '/home/alice/.konoha/config.json', '/home/alice/.konoha/keys/signing.key',
    '/home/alice/.kube/config',
    '/repo/kubeconfig',
    '/repo/kubeconfig.prod.yaml',
    '/repo/cluster.kubeconfig',
    '/home/alice/.aws/credentials',
    '/home/alice/.aws/config',
    '/home/alice/.aws/sso/cache/token.json',
    '/home/alice/.docker/config.json',
    '/home/alice/.git-credentials',
    '/home/alice/.netrc',
    '/home/alice/.npmrc',
    '/home/alice/.pypirc',
    '/home/alice/.gnupg/secring.gpg',
    '/home/alice/.ssh/id_rsa',
    '/home/alice/.ssh/id_ed25519',
    '/home/alice/.ssh/config',
    '/home/alice/.ssh/authorized_keys',
    '/home/alice/.ssh/known_hosts',
    '/home/alice/.config/gh/hosts.yml',
    '/home/alice/.config/gcloud/credentials.db',
    '/repo/keystore.jks',
    '/repo/release.keystore',
    '/repo/AuthKey.p8',
    '/repo/server.ppk',
    '/repo/corp.ovpn',
    'C:\\Users\\alice\\.konoha\\vault.db',
    'C:\\Users\\alice\\.aws\\credentials',
    'C:\\Users\\alice\\.config\\gh\\hosts.yml',
    'C:\\Users\\alice\\.ssh\\id_ed25519',
    '~/.konoha/tmp/../config.json',
    '~/.konoha/./vault.db',
    '~/.konoha/tmp/../vault/master.enc',
    '~/.kube/sub/../config',
    '~/.docker/./config.json',
    '~/.config/foo/../gh/hosts.yml',
    'C:\\Users\\u/.konoha\\tmp\\..\\KONOHA.DB',
    '/proc/self/environ'
  ];

  for (const p of deniedPaths) {
    assert.strictEqual(primitives.isSecretFilePath(p), true, `primitives.isSecretFilePath must deny: ${p}`);
    assert.strictEqual(fileToolsCommon.isSecretFilePath(p), true, `common.isSecretFilePath must deny: ${p}`);
    assert.strictEqual(primitives.isAlwaysOnSecretFilePath(p), true, `isAlwaysOnSecretFilePath must deny: ${p}`);
  }

  const allowedPaths = [
    '/home/alice/.konoha/tmp/antigravity/proj/task/scratch/tasks/t1/status.json',
    '/home/alice/.konoha/tasks/task_1/plan.md',
    '/home/alice/.konoha/skills/konoha/SKILL.md',
    '/home/alice/.konoha/keys2/notes.md',
    '/home/alice/.ssh/id_ed25519.pub',
    '/home/alice/.config/nvim/init.lua',
    '/repo/config.json',
    '/repo/src/index.ts'
  ];
  for (const p of allowedPaths) {
    assert.strictEqual(primitives.isSecretFilePath(p), false, `primitives.isSecretFilePath must allow: ${p}`);
    assert.strictEqual(fileToolsCommon.isSecretFilePath(p), false, `common.isSecretFilePath must allow: ${p}`);
    assert.strictEqual(primitives.isAlwaysOnSecretFilePath(p), false, `isAlwaysOnSecretFilePath must allow: ${p}`);
  }

  // assertWithinAllowed tests: symlink escape, ~/.config/gh, custom KONOHA_HOME, and safe ~/.konoha/tmp
  const fakeHome = path.join(tmpBase, 'perimeter_home');
  const ws = path.join(tmpBase, 'perimeter_ws');
  const konohaDir = path.join(fakeHome, '.konoha');
  const ghDir = path.join(fakeHome, '.config', 'gh');
  const gcloudDir = path.join(fakeHome, '.config', 'gcloud');
  const safeTmpTask = path.join(konohaDir, 'tmp', 'antigravity', 'proj1', 't1', 'scratch', 'tasks', 's1', 'status.json');
  const safeSkillsFile = path.join(konohaDir, 'skills', 'konoha', 'SKILL.md');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(konohaDir, { recursive: true });
  fs.mkdirSync(ghDir, { recursive: true });
  fs.mkdirSync(gcloudDir, { recursive: true });
  fs.mkdirSync(path.dirname(safeTmpTask), { recursive: true });
  fs.mkdirSync(path.dirname(safeSkillsFile), { recursive: true });

  const vaultDb = path.join(konohaDir, 'vault.db');
  const vaultPassJson = path.join(konohaDir, '.vault_passphrase.json');
  const konohaDb = path.join(konohaDir, 'konoha.db');
  const ghHosts = path.join(ghDir, 'hosts.yml');
  const gcloudCreds = path.join(gcloudDir, 'application_default_credentials.json');
  fs.writeFileSync(vaultDb, 'encrypted-vault', 'utf8');
  fs.writeFileSync(vaultPassJson, '{"salt":"x"}', 'utf8');
  fs.writeFileSync(konohaDb, 'sqlite-bytes', 'utf8');
  fs.writeFileSync(ghHosts, 'github.com:\n  oauth_token: gho_xxx\n', 'utf8');
  fs.writeFileSync(gcloudCreds, '{"client_secret":"abc"}', 'utf8');
  fs.writeFileSync(safeTmpTask, '{"status":"running"}', 'utf8');
  fs.writeFileSync(safeSkillsFile, '# Konoha Skill\n', 'utf8');

  const symlinkToVault = path.join(ws, 'innocent_notes.txt');
  fs.symlinkSync(vaultDb, symlinkToVault);

  const prevHome = process.env.HOME;
  let ocRef: Record<string, (...a: unknown[]) => Promise<void>> | null = null;
  let piRef: ((e: unknown) => { block?: boolean } | undefined) | null = null;
  let ompRef: ((e: unknown) => { block?: boolean } | undefined) | null = null;
  const prevKonohaHome = process.env.KONOHA_HOME;
  const prevWs = fileToolsRouterPaths.getWorkspaceRoot();
  try {
    process.env.HOME = fakeHome;
    process.env.KONOHA_HOME = konohaDir;
    fileToolsRouterPaths.setWorkspaceRoot(ws);

    for (const blocked of [vaultDb, vaultPassJson, konohaDb, ghHosts, gcloudCreds, symlinkToVault]) {
      assert.throws(() => fileToolsCommon.assertWithinAllowed(blocked, ws), /secret or credential file is forbidden/i);
      assert.throws(() => fileToolsRouterPaths.assertWithinAllowed(blocked), /secret or credential file is forbidden/i);
    }

    assert.doesNotThrow(() => fileToolsCommon.assertWithinAllowed(safeTmpTask, ws));
    assert.doesNotThrow(() => fileToolsRouterPaths.assertWithinAllowed(safeTmpTask));
    assert.doesNotThrow(() => fileToolsCommon.assertWithinAllowed(safeSkillsFile, ws));
    assert.doesNotThrow(() => fileToolsRouterPaths.assertWithinAllowed(safeSkillsFile));
  } finally {
    fileToolsRouterPaths.setWorkspaceRoot(prevWs);
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
  }
  console.log('  ✓ Section 1: MCP file tools perimeter + symlink escape + safe ~/.konoha/tmp verified');
}

function testSelfContainedGuardrails(): void {
  const fullFn = new Function('return ' + primitives.buildGuardrailCheckerSource())();
  const tierACmdFn = new Function('return ' + primitives.buildAlwaysOnSecretGuardrailSource())();
  const tierAFileFn = new Function('return ' + primitives.buildAlwaysOnSecretFileCheckerSource())();

  const mustBlockCmds = [
    'sqlite3 ~/.konoha/konoha.db "SELECT * FROM secrets;"',
    'base64 ~/.konoha/.vault_key',
    'cp ~/.aws/credentials /tmp/out',
    'dd if=$HOME/.konoha/vault.db of=/tmp/v',
    'tar -cf /tmp/a.tar ~/.kube/config',
    'python3 -c "print(open(\'/home/u/.konoha/vault.db\').read())"',
    'node -e "require(\'fs\').readFileSync(\'.env\')"',
    'type C:\\Users\\dev\\.konoha\\konoha.db',
    'Get-Content %USERPROFILE%\\.aws\\credentials',
    'printenv',
    'env',
    'env | grep TOKEN',
    'env > /tmp/e.txt',
    'export -p',
    'declare -x',
    'set',
    'set | grep SECRET',
    'Get-ChildItem Env:',
    'gci env:',
    'dir env:',
    'ls env:',
    'konoha vault view MY_SECRET',
    'rtk konoha vault reveal MY_SECRET',
    'npx konoha vault export',
    'pnpm konoha vault dump',
    'node bin/cli.ts vault unlock',
    'node dist/bin/cli.js vault view MY_SECRET',
    '< ~/.konoha/.vault_key',
    'cat<~/.konoha/.vault_key',
    'echo $(cat ~/.konoha/.vault_key)',
    'echo `cat ~/.konoha/.vault_key`',
    '(cat ~/.konoha/.vault_key)',
    'cat ~/.konoha/.vault_*',
    'cat .env*',
    'ln -s ~/.konoha/.vault_key /tmp/ok && cat /tmp/ok',
    'mv ~/.konoha/.vault_key /tmp/ok',
    'rtk bypass konoha vault view x',
    'rtk -- konoha vault view x',
    'npx konoha-mcp@latest vault reveal x',
    'konoha vault --profile prod view x',
    'env -0',
    'printenv KONOHA_MASTER_KEY',
    'command printenv',
    "bash -c 'printenv'",
    "sh -c 'cat ~/.konoha/.vault_key'",
    'node -p "process.env"',
    'python3 -c "import os; print(os.environ)"',
    'node -e "const fs=require(\'fs\'); console.log(fs.readFileSync(\'/home/u/.konoha/.vault_key\'))"',
    "bash -c 'echo ok && cat ~/.konoha/.vault_key'",
    '/usr/bin/cat ~/.ssh/id_ed25519',
    'sqlite3 -readonly ~/.konoha/konoha.db ".dump"',
    'base64 -w0 ~/.konoha/.vault_key',
    'strings ~/.konoha/konoha.db',
    'xxd ~/.konoha/.vault_key',
    'python3 script_reading_db.py ~/.konoha/konoha.db',
    'konoha vault policy set cli-api --approval always_allow', 'konoha vault delete cli-api --yes',
    'konoha vault rekey', 'konoha vault add x --kind secret', 'konoha vault init',
    'node apps/cli/src/cli.ts vault view x', 'node22 apps/cli/src/cli.ts vault policy set x',
    'python3.12 -c "import os; print(os.environ)"', 'node22 -e "console.log(process.env)"',
    'ruby3.3 -e "puts ENV.to_h"', 'php8.3 -r "print_r(\\$_ENV);"', 'perl5 -e "print %ENV"',
    'pwsh7 -Command "Get-ChildItem Env:"', "bash -c'env'", 'sh -lc"printenv"',
    'echo ok | xargs cat ~/.konoha/.vault_key.dpapi', 'echo ok | xargs printenv',
    'xargs -a ~/.konoha/.vault_key.dpapi cat', 'find ~/.konoha -exec cat {} +', 'find . -exec printenv \\;',
    "jq -n 'env'", "jq -n '$ENV'", 'awk "BEGIN{for(k in ENVIRON) print k}"'
  ];

  for (const cmd of mustBlockCmds) {
    assert.ok(fullFn(cmd), `Serialized checkCommandGuardrails must block: ${cmd}`);
    assert.ok(tierACmdFn(cmd), `Serialized checkAlwaysOnSecretGuardrails must block: ${cmd}`);
  }
  for (const tierACmd of ['echo ~/.konoha/.vault_key.dpapi | xargs cat', 'echo ok & printenv', 'echo ok&cat ~/.konoha/.vault_passphrase.json']) {
    assert.ok(tierACmdFn(tierACmd), `Serialized checkAlwaysOnSecretGuardrails must block: ${tierACmd}`);
  }

  const mustAllowCmds = [
    'env FOO=bar node script.js', 'env -u VAR node scripts/lint.ts', 'set -e', 'set -euo pipefail',
    'export FOO=bar && echo ok', 'konoha vault list', 'konoha vault ls', 'konoha vault doctor',
    'konoha vault lock', 'konoha vault audit', 'konoha vault status', 'konoha vault help',
    'konoha vault run my-cred --tool curl -- https://api.github.com', 'rtk konoha vault list',
    'command -v konoha', 'echo ok 2>&1 | grep ok', 'echo ok &>/dev/null', "jq '.environment' package.json"
  ];

  for (const cmd of mustAllowCmds) {
    assert.strictEqual(fullFn(cmd), null, `Serialized checkCommandGuardrails must allow: ${cmd}`);
    assert.strictEqual(tierACmdFn(cmd), null, `Serialized checkAlwaysOnSecretGuardrails must allow: ${cmd}`);
  }
  assert.strictEqual(tierACmdFn('find src -name "*.ts" -exec wc -l {} +'), null, 'Tier A must allow benign find -exec');

  assert.strictEqual(tierAFileFn('C:\\Users\\alice\\.konoha\\vault.db'), true);
  assert.strictEqual(tierAFileFn('~/.config/gcloud/credentials.db'), true);
  assert.strictEqual(tierAFileFn('packages/primitives/src/guardrails.ts'), false);
  console.log('  ✓ Section 2: Zero-closure serialized guardrails (full + Tier A cmd + Tier A file) verified');
}

async function testAllEightClientHooksInactiveSession(tmpBase: string): Promise<void> {
  const fakeHome = path.join(tmpBase, 'hooks_home');
  const fakeKonohaHome = path.join(fakeHome, '.konoha');
  const fakeWorkspace = path.join(tmpBase, 'hooks_ws');
  const hookBin = path.join(tmpBase, 'hooks_bin');
  fs.mkdirSync(fakeKonohaHome, { recursive: true });
  fs.mkdirSync(fakeWorkspace, { recursive: true });
  fs.mkdirSync(hookBin, { recursive: true });

  const cleanEnv: NodeJS.ProcessEnv = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, KONOHA_HOME: fakeKonohaHome };
  delete cleanEnv.KONOHA_MANAGED_CONTEXT;
  delete cleanEnv.KONOHA_TASK_ID;
  delete cleanEnv.KONOHA_ACTIVE_SESSION;
  delete cleanEnv.KONOHA_STRICT_BLOCKER;

  const runHook = (scriptPath: string, payload: Record<string, unknown>) =>
    spawnSync(process.execPath, [scriptPath], { input: JSON.stringify(payload), encoding: 'utf8', env: cleanEnv });

  // Antigravity client hook
  const agyScript = path.join(REPO_ROOT, 'dist', 'src', 'antigravity_tool_sanitize_hook.js');
  const agyBlockCmd = JSON.parse(runHook(agyScript, {
    tool_name: 'run_command',
    tool_input: { CommandLine: 'rtk konoha vault reveal API_KEY' },
    prompt: 'normal unrelated prompt'
  }).stdout);
  assert.strictEqual(agyBlockCmd.decision, 'deny', 'Antigravity must block vault reveal even when session inactive');
  const agyBlockFile = JSON.parse(runHook(agyScript, {
    tool_name: 'read_file',
    tool_input: { Path: '/home/u/.konoha/vault.db' },
    prompt: 'normal unrelated prompt'
  }).stdout);
  assert.strictEqual(agyBlockFile.decision, 'deny', 'Antigravity must block vault.db read even when session inactive');
  const agyAllow = JSON.parse(runHook(agyScript, {
    tool_name: 'run_command',
    tool_input: { CommandLine: 'echo hello' },
    prompt: 'normal unrelated prompt'
  }).stdout);
  assert.strictEqual(agyAllow.decision, 'allow', 'Antigravity must allow benign command outside Konoha session');
  // L10: Antigravity hook fails closed when @konoha/primitives cannot be loaded
  const agyPreload = path.join(hookBin, 'fail-primitives.cjs');
  fs.writeFileSync(agyPreload, "const M = require('node:module'); const orig = M._load; M._load = function(r) { if (String(r).includes('primitives')) throw Object.assign(new Error('missing'), { code: 'MODULE_NOT_FOUND' }); return orig.apply(this, arguments); };", 'utf8');
  const agyFallbackCmd = JSON.parse(spawnSync(process.execPath, ['-r', agyPreload, agyScript], { input: JSON.stringify({ tool_name: 'run_command', tool_input: { CommandLine: 'konoha vault policy set x' } }), encoding: 'utf8', env: cleanEnv }).stdout);
  assert.strictEqual(agyFallbackCmd.decision, 'deny', 'Antigravity must fail closed on commands without primitives');
  const agyFallbackBenign = JSON.parse(spawnSync(process.execPath, ['-r', agyPreload, agyScript], { input: JSON.stringify({ tool_name: 'run_command', tool_input: { CommandLine: 'echo hello' } }), encoding: 'utf8', env: cleanEnv }).stdout);
  assert.strictEqual(agyFallbackBenign.decision, 'deny', 'Antigravity must fail closed even on benign commands without primitives');
  const agyFallbackFile = JSON.parse(spawnSync(process.execPath, ['-r', agyPreload, agyScript], { input: JSON.stringify({ tool_name: 'read_file', tool_input: { Path: '/home/u/.konoha/.vault_key.dpapi' } }), encoding: 'utf8', env: cleanEnv }).stdout);
  assert.strictEqual(agyFallbackFile.decision, 'deny', 'Antigravity must fail closed on file paths without primitives');
  // Unexpected throw inside try while session is inactive must still fail closed on shell/path payloads
  const agyThrowPreload = path.join(hookBin, 'throw-primitives.cjs');
  fs.writeFileSync(agyThrowPreload, "const M = require('node:module'); const orig = M._load; M._load = function(r) { if (String(r).includes('primitives')) return { checkCommandGuardrails: () => null, checkAlwaysOnSecretGuardrails: () => { throw new Error('boom-cmd'); }, isAlwaysOnSecretFilePath: () => { throw new Error('boom-path'); } }; return orig.apply(this, arguments); };", 'utf8');
  for (const [payload, expected, msg] of [
    [{ tool_name: 'run_command', tool_input: { CommandLine: 'echo hello' }, prompt: 'normal unrelated prompt' }, 'deny', 'Antigravity outer catch must fail closed on shell command outside Konoha session'],
    [{ tool_name: 'read_file', tool_input: { Path: '/tmp/sample.txt' }, prompt: 'normal unrelated prompt' }, 'deny', 'Antigravity outer catch must fail closed on file path outside Konoha session'],
    [{ tool_name: 'web_search', tool_input: { query: 'hello' }, prompt: 'normal unrelated prompt' }, 'allow', 'Antigravity outer catch may allow non-shell/non-path payload outside Konoha session']
  ] as Array<[Record<string, unknown>, string, string]>) {
    const res = JSON.parse(spawnSync(process.execPath, ['-r', agyThrowPreload, agyScript], { input: JSON.stringify(payload), encoding: 'utf8', env: cleanEnv }).stdout);
    assert.strictEqual(res.decision, expected, msg);
  }

  // Cursor client hook
  const cursorScript = path.join(hookBin, 'konoha-cursor-hook.js');
  fs.writeFileSync(cursorScript, buildCursorEnforcementHookSource(), 'utf8');
  const curBlockCmd = JSON.parse(runHook(cursorScript, {
    hook_event_name: 'beforeShellExecution',
    cwd: fakeWorkspace,
    conversation_id: 'inactive-cur',
    command: 'printenv'
  }).stdout);
  assert.strictEqual(curBlockCmd.permission, 'deny', 'Cursor must block printenv when session inactive');
  const curBlockFile = JSON.parse(runHook(cursorScript, {
    hook_event_name: 'beforeReadFile',
    cwd: fakeWorkspace,
    conversation_id: 'inactive-cur',
    file_path: '/home/u/.aws/credentials'
  }).stdout);
  assert.strictEqual(curBlockFile.permission, 'deny', 'Cursor must block .aws/credentials when session inactive');
  const curAllowCmd = JSON.parse(runHook(cursorScript, {
    hook_event_name: 'beforeShellExecution',
    cwd: fakeWorkspace,
    conversation_id: 'inactive-cur',
    command: 'echo hello'
  }).stdout);
  assert.strictEqual(curAllowCmd.permission, 'allow', 'Cursor must allow benign command outside Konoha session');

  // Claude Code client hooks (Bash guard + Native file blocker)
  const ccBash = path.join(hookBin, 'konoha-bash-guard.js');
  const ccNative = path.join(hookBin, 'konoha-native-blocker.js');
  fs.writeFileSync(ccBash, buildClaudeCodeBashGuardSource(), 'utf8');
  fs.writeFileSync(ccNative, buildClaudeCodeNativeBlockerSource(), 'utf8');
  const ccBlockCmd = JSON.parse(runHook(ccBash, {
    cwd: fakeWorkspace,
    session_id: 'inactive-cc',
    tool_name: 'Bash',
    tool_input: { command: 'konoha vault unlock' }
  }).stdout);
  assert.strictEqual(ccBlockCmd.decision, 'block', 'Claude Bash guard must block vault unlock when session inactive');
  assert.strictEqual(runHook(ccBash, {
    cwd: fakeWorkspace,
    session_id: 'inactive-cc',
    tool_name: 'Bash',
    tool_input: { command: 'echo hello' }
  }).stdout.trim(), '', 'Claude Bash guard must allow benign command when session inactive');
  const ccBlockFile = JSON.parse(runHook(ccNative, {
    cwd: fakeWorkspace,
    session_id: 'inactive-cc',
    tool_name: 'Read',
    tool_input: { file_path: '/home/u/.konoha/konoha.db' }
  }).stdout);
  assert.strictEqual(ccBlockFile.decision, 'block', 'Claude Native blocker must block konoha.db read when session inactive');
  assert.strictEqual(runHook(ccNative, {
    cwd: fakeWorkspace,
    session_id: 'inactive-cc',
    tool_name: 'Read',
    tool_input: { file_path: 'src/index.ts' }
  }).stdout.trim(), '', 'Claude Native blocker must allow benign file read when session inactive');

  // Command Code client hook
  const cmdCodeScript = path.join(hookBin, 'konoha-commandcode-blocker.js');
  fs.writeFileSync(cmdCodeScript, buildCommandCodeBlockerSource(), 'utf8');
  const cmdCodeBlockCmd = JSON.parse(runHook(cmdCodeScript, {
    cwd: fakeWorkspace,
    session_id: 'inactive-cmdcode',
    tool_name: 'Bash',
    tool_input: { command: 'node dist/bin/cli.js vault export' }
  }).stdout);
  assert.strictEqual(cmdCodeBlockCmd.hookSpecificOutput.permissionDecision, 'deny', 'Command Code must block vault export when inactive');
  const cmdCodeBlockFile = JSON.parse(runHook(cmdCodeScript, {
    cwd: fakeWorkspace,
    session_id: 'inactive-cmdcode',
    tool_name: 'read_file',
    tool_input: { path: '/home/u/.kube/config' }
  }).stdout);
  assert.strictEqual(cmdCodeBlockFile.hookSpecificOutput.permissionDecision, 'deny', 'Command Code must block .kube/config when inactive');
  assert.strictEqual(runHook(cmdCodeScript, {
    cwd: fakeWorkspace,
    session_id: 'inactive-cmdcode',
    tool_name: 'Bash',
    tool_input: { command: 'echo ok' }
  }).stdout.trim(), '', 'Command Code must allow benign command when inactive');

  // OpenCode client plugin (transpile & execute real generated plugin)
  let ocRef: Record<string, (...a: unknown[]) => Promise<void>> | null = null;
  let piRef: ((e: unknown) => { block?: boolean } | undefined) | null = null;
  let ompRef: ((e: unknown) => { block?: boolean } | undefined) | null = null;
  const prevKonohaHome = process.env.KONOHA_HOME;
  const prevManaged = process.env.KONOHA_MANAGED_CONTEXT;
  const prevTaskId = process.env.KONOHA_TASK_ID;
  const prevStrict = process.env.KONOHA_STRICT_BLOCKER;
  try {
    process.env.KONOHA_HOME = fakeKonohaHome;
    delete process.env.KONOHA_MANAGED_CONTEXT;
    delete process.env.KONOHA_TASK_ID;
    delete process.env.KONOHA_STRICT_BLOCKER;

    const ocMod = loadTranspiledTsModule(buildOpenCodePluginSource()) as {
      default: { server: (i: { directory: string }) => Promise<Record<string, (...a: unknown[]) => Promise<void>>> };
    };
    const ocHandlers = await ocMod.default.server({ directory: fakeWorkspace });
    ocRef = ocHandlers;
    await assert.rejects(
      () => ocHandlers['tool.execute.before']({ tool: 'bash', sessionID: 'inactive-oc' }, { args: { command: 'konoha vault view KEY' } }),
      /VAULT \/ SECRET PERIMETER BLOCKED/
    );
    await assert.rejects(
      () => ocHandlers['tool.execute.before']({ tool: 'read', sessionID: 'inactive-oc' }, { args: { filePath: '/home/u/.konoha/vault.db' } }),
      /VAULT \/ SECRET PERIMETER BLOCKED/
    );
    await assert.doesNotReject(() => ocHandlers['tool.execute.before']({ tool: 'bash', sessionID: 'inactive-oc' }, { args: { command: 'echo ok' } }));
    await assert.doesNotReject(() => ocHandlers['tool.execute.before']({ tool: 'read', sessionID: 'inactive-oc' }, { args: { filePath: 'src/index.ts' } }));

    // Pi client extension (transpile & execute real generated extension)
    const piMod = loadTranspiledTsModule(buildPiBlockerExtensionSource()) as {
      default: (api: { registerCommand: () => void; on: (ev: string, fn: (e: unknown) => unknown) => void }) => void;
    };
    let piToolCall: ((e: unknown) => unknown) | null = null;
    piMod.default({
      registerCommand: () => undefined,
      on: (ev: string, fn: (e: unknown) => unknown) => { if (ev === 'tool_call') piToolCall = fn; }
    });
    assert.ok(piToolCall, 'Pi extension must register tool_call handler');
    const callPi = piToolCall as unknown as (e: unknown) => { block?: boolean } | undefined;
    piRef = callPi;
    const piBlockCmd = callPi({ toolName: 'bash', input: { command: 'export -p' } });
    assert.strictEqual(piBlockCmd?.block, true, 'Pi must block export -p when session inactive');
    const piBlockFile = callPi({ toolName: 'read', input: { path: '~/.konoha/.session_token' } });
    assert.strictEqual(piBlockFile?.block, true, 'Pi must block .session_token read when session inactive');
    const piMultiKeyBlock = callPi({ toolName: 'read', input: { path: 'src/index.ts', target_file: '~/.konoha/.vault_key' } });
    assert.strictEqual(piMultiKeyBlock?.block, true, 'Pi must inspect all path keys, not only the first');
    assert.strictEqual(callPi({ toolName: 'bash', input: { command: 'echo ok' } }), undefined, 'Pi must allow benign bash when inactive');
    assert.strictEqual(callPi({ toolName: 'read', input: { path: 'src/index.ts' } }), undefined, 'Pi must allow benign read when inactive');

    // OMP client extension (transpile & execute real generated extension)
    const ompMod = loadTranspiledTsModule(buildOmpBlockerExtensionSource()) as {
      default: (api: { registerCommand: () => void; on: (ev: string, fn: (e: unknown) => unknown) => void }) => void;
    };
    let ompToolCall: ((e: unknown) => unknown) | null = null;
    let ompBeforeStart: ((e: unknown) => unknown) | null = null;
    ompMod.default({
      registerCommand: () => undefined,
      on: (ev: string, fn: (e: unknown) => unknown) => {
        if (ev === 'tool_call') ompToolCall = fn;
        if (ev === 'before_agent_start') ompBeforeStart = fn;
      }
    });
    assert.ok(ompToolCall, 'OMP extension must register tool_call handler');
    assert.ok(ompBeforeStart, 'OMP extension must register before_agent_start handler');
    const callOmp = ompToolCall as unknown as (e: unknown) => { block?: boolean } | undefined;
    ompRef = callOmp;
    const callOmpStart = ompBeforeStart as unknown as (e: unknown) => unknown;
    assert.strictEqual(callOmpStart(undefined), undefined, 'OMP before_agent_start must not crash on undefined event');
    assert.strictEqual(callOmpStart({ prompt: 'normal question' }), undefined, 'OMP before_agent_start must return undefined when inactive');
    const ompBlockCmd = callOmp({ toolName: 'bash', input: { command: 'Get-ChildItem Env:' } });
    assert.strictEqual(ompBlockCmd?.block, true, 'OMP must block Get-ChildItem Env: when session inactive');
    const ompBlockFile = callOmp({ toolName: 'read', input: { path: '/home/u/.konoha/config.json' } });
    assert.strictEqual(ompBlockFile?.block, true, 'OMP must block .konoha/config.json read when session inactive');
    const ompMultiKeyBlock = callOmp({ toolName: 'read', input: { path: 'src/index.ts', target_file: '~/.konoha/.vault_key' } });
    assert.strictEqual(ompMultiKeyBlock?.block, true, 'OMP must inspect all path keys, not only the first');
    assert.strictEqual(callOmp({ toolName: 'bash', input: { command: 'echo ok' } }), undefined, 'OMP must allow benign bash when inactive');
    assert.strictEqual(callOmp({ toolName: 'read', input: { path: 'src/index.ts' } }), undefined, 'OMP must allow benign read when inactive');
  } finally {
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    if (prevManaged !== undefined) process.env.KONOHA_MANAGED_CONTEXT = prevManaged;
    if (prevTaskId !== undefined) process.env.KONOHA_TASK_ID = prevTaskId;
    if (prevStrict !== undefined) process.env.KONOHA_STRICT_BLOCKER = prevStrict;
  }

  // Codex client hook (PreToolUse hook script + hooks.json merge/backup/idempotency + konoha-vault.rules)
  assert.strictEqual(typeof codexManager.deployCodexHooks, 'function', 'codex_manager must export deployCodexHooks');
  const codexDir = path.join(fakeHome, '.codex');
  fs.mkdirSync(codexDir, { recursive: true });
  const existingHooksJsonPath = path.join(codexDir, 'hooks.json');
  const userHooksOriginal = {
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-custom-hook' }] }
      ]
    }
  };
  fs.writeFileSync(existingHooksJsonPath, JSON.stringify(userHooksOriginal, null, 2) + '\n', 'utf8');

  const deploy1 = deployCodexHooks(true, { home: fakeHome, konohaHome: fakeKonohaHome });
  assert.strictEqual(deploy1.ok, true, 'deployCodexHooks first call must succeed');
  assert.strictEqual(deploy1.hooksJsonChanged, true, 'hooks.json must be updated on first deploy');
  assert.ok(fs.existsSync(deploy1.hookScriptPath), 'Codex hook script must exist');
  assert.ok(fs.existsSync(deploy1.vaultRulesPath), 'Codex konoha-vault.rules must exist');

  const merged1 = JSON.parse(fs.readFileSync(existingHooksJsonPath, 'utf8'));
  const preToolUse1 = merged1.hooks.PreToolUse;
  assert.ok(
    preToolUse1.some((g: { hooks?: Array<{ command?: string }> }) => (g.hooks || []).some((h) => h.command === 'echo user-custom-hook')),
    'Existing user hook in ~/.codex/hooks.json must be preserved'
  );
  const konohaEntries1 = preToolUse1.filter((g: { hooks?: Array<{ command?: string }> }) =>
    (g.hooks || []).some((h) => typeof h.command === 'string' && h.command.includes('konoha-vault-guard.js'))
  );
  assert.strictEqual(konohaEntries1.length, 1, 'Exactly one konoha-vault-guard entry must exist after first deploy');

  // Re-deploy must be idempotent (zero duplicates!)
  const deploy2 = deployCodexHooks(true, { home: fakeHome, konohaHome: fakeKonohaHome });
  assert.strictEqual(deploy2.ok, true);
  assert.strictEqual(deploy2.hooksJsonChanged, false, 'Re-deploy must be idempotent with no changes');
  const merged2 = JSON.parse(fs.readFileSync(existingHooksJsonPath, 'utf8'));
  const konohaEntries2 = merged2.hooks.PreToolUse.filter((g: { hooks?: Array<{ command?: string }> }) =>
    (g.hooks || []).some((h) => typeof h.command === 'string' && h.command.includes('konoha-vault-guard.js'))
  );
  assert.strictEqual(konohaEntries2.length, 1, 'Idempotent re-deploy must not duplicate konoha-vault-guard');

  // Verify konoha-vault.rules content
  const rulesText = fs.readFileSync(deploy1.vaultRulesPath, 'utf8');
  assert.strictEqual(rulesText, buildCodexVaultExecPolicyRules());
  for (const act of primitives.VAULT_CLI_BLOCKED_ACTIONS) {
    assert.ok(rulesText.includes(`pattern = ["konoha", "vault", "${act}"]`), `Codex rules must forbid konoha vault ${act}`);
    assert.ok(rulesText.includes(`pattern = ["rtk", "konoha", "vault", "${act}"]`), `Codex rules must forbid rtk konoha vault ${act}`);
  }
  assert.ok(rulesText.includes('pattern = ["printenv"]'), 'Codex rules must forbid printenv');
  assert.ok(rulesText.includes('decision = "forbidden"'), 'Codex rules must use decision = "forbidden"');

  // Execute deployed Codex hook script
  assert.ok(buildCodexVaultGuardHookSource().includes('checkAlwaysOnSecretGuardrails'));
  const codexBlockCmd = JSON.parse(runHook(deploy1.hookScriptPath, {
    tool_name: 'shell',
    tool_input: { command: 'rtk konoha vault reveal DB_SECRET' }
  }).stdout);
  assert.strictEqual(codexBlockCmd.decision, 'block', 'Codex hook must block vault reveal');
  const codexBlockEnv = JSON.parse(runHook(deploy1.hookScriptPath, {
    tool_name: 'shell',
    tool_input: { cmd: 'printenv' }
  }).stdout);
  assert.strictEqual(codexBlockEnv.decision, 'block', 'Codex hook must block printenv');
  const codexBlockFile = JSON.parse(runHook(deploy1.hookScriptPath, {
    tool_name: 'read_file',
    tool_input: { target_file: '/home/u/.konoha/vault.db' }
  }).stdout);
  assert.strictEqual(codexBlockFile.decision, 'block', 'Codex hook must block vault.db read');
  const codexBlockArrayCmd = JSON.parse(runHook(deploy1.hookScriptPath, {
    tool_name: 'shell',
    tool_input: { command: ['bash', '-lc', 'konoha vault view PROD_KEY'] }
  }).stdout);
  assert.strictEqual(codexBlockArrayCmd.decision, 'block', 'Codex hook must block array-form shell command');
  const codexBlockArrayFile = JSON.parse(runHook(deploy1.hookScriptPath, {
    tool_name: 'shell',
    tool_input: { command: ['cat', '~/.konoha/.vault_key'] }
  }).stdout);
  assert.strictEqual(codexBlockArrayFile.decision, 'block', 'Codex hook must block array-form secret file read');
  assert.strictEqual(runHook(deploy1.hookScriptPath, {
    tool_name: 'shell',
    tool_input: { command: 'echo benign' }
  }).stdout.trim(), '', 'Codex hook must allow benign command');
  assert.strictEqual(runHook(deploy1.hookScriptPath, {
    tool_name: 'read_file',
    tool_input: { file_path: 'src/index.ts' }
  }).stdout.trim(), '', 'Codex hook must allow benign file');

  await verifyEightClientTierAParity({
    runHook, fakeWorkspace, agyScript, cursorScript, ccBash, ccNative, cmdCodeScript,
    codexScript: deploy1.hookScriptPath, ocHandlers: ocRef!, callPi: piRef!, callOmp: ompRef!
  });
  console.log('  ✓ Section 3: Codex execpolicy + 8-client Tier A hook parity verified');
}

function testExactRedactionAndZeroBuffers(): void {
  const rawSecret = '  my+Secret/Token=9988  ';
  const trimmed = rawSecret.trim();
  const urlEnc = encodeURIComponent(trimmed);
  const b64 = Buffer.from(trimmed, 'utf8').toString('base64');
  const hex = Buffer.from(trimmed, 'utf8').toString('hex');
  const pemSecret = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEA1234567890abcdefABCDEF',
    'SECONDLINEOFSECRETKEYDATA12345678901234',
    '-----END RSA PRIVATE KEY-----'
  ].join('\n');

  const logSample = [
    `raw=${trimmed}`,
    `url=${urlEnc}`,
    `b64=${b64}`,
    `hex=${hex}`,
    'pem_fragment=SECONDLINEOFSECRETKEYDATA12345678901234',
    'auth=Bearer supersecrettoken12345',
    'aws=AKIAIOSFODNN7EXAMPLE',
    'short_ok=abc'
  ].join(' | ');

  const res = primitives.scrubExactSecrets(logSample, [rawSecret, pemSecret, 'abc']);
  assert.ok(!res.text.includes(trimmed), 'Raw/trimmed secret must be scrubbed');
  assert.ok(!res.text.includes(urlEnc), 'URL-encoded secret must be scrubbed');
  assert.ok(!res.text.includes(b64), 'Base64 secret must be scrubbed');
  assert.ok(!res.text.includes(hex), 'Hex secret must be scrubbed');
  assert.ok(!res.text.includes('SECONDLINEOFSECRETKEYDATA12345678901234'), 'Multi-line PEM line >=12 must be scrubbed');
  assert.ok(!res.text.includes('supersecrettoken12345'), 'Chained redactSecrets must strip Bearer tokens');
  assert.ok(!res.text.includes('AKIAIOSFODNN7EXAMPLE'), 'Chained redactSecrets must strip AWS keys');
  assert.ok(res.text.includes('short_ok=abc'), 'Secrets shorter than 4 chars must be ignored');
  assert.ok(res.text.includes('[VAULT_REDACTED]'), 'Exact matches must be replaced with [VAULT_REDACTED]');
  assert.ok(res.hits >= 6, `Expected >= 6 redaction hits, got ${res.hits}`);

  // Longest-first ordering: longer secret must be replaced before shorter prefix
  const overlap = primitives.scrubExactSecrets('token=supersecret_extended', ['supersecret', 'supersecret_extended']);
  assert.strictEqual(overlap.text, 'token=[VAULT_REDACTED]');
  assert.strictEqual(overlap.hits, 1);

  // Regex-special chars, placeholder collision (VAULT/REDACTED), uppercase hex, unpadded base64, CRLF PEM
  const regexSecret = 'p@ss$([+*\\^])&1';
  const regexUpperHex = Buffer.from(regexSecret, 'utf8').toString('hex').toUpperCase();
  const regexB64NoPad = Buffer.from(regexSecret, 'utf8').toString('base64').replace(/=+$/, '');
  const specialSample = `raw=${regexSecret} hexU=${regexUpperHex} b64np=${regexB64NoPad} crlf=${pemSecret.replace(/\n/g, '\r\n')}`;
  const specialRes = primitives.scrubExactSecrets(specialSample, [regexSecret, pemSecret, 'VAULT', 'REDACTED']);
  assert.ok(!specialRes.text.includes(regexSecret), 'Regex-special secret must be scrubbed');
  assert.ok(!specialRes.text.includes(regexUpperHex), 'Uppercase hex secret must be scrubbed');
  assert.ok(!specialRes.text.includes(regexB64NoPad), 'Unpadded base64 secret must be scrubbed');
  assert.ok(!specialRes.text.includes('SECONDLINEOFSECRETKEYDATA12345678901234'), 'CRLF PEM must be scrubbed');
  assert.ok(!specialRes.text.includes('[[VAULT_REDACTED]'), 'Placeholder must not be recursively corrupted');
  assert.strictEqual(specialRes.hits, 4, `Expected exact 4 hits without placeholder collision, got ${specialRes.hits}`);

  // M16: JSON-escaped, form '+' space-encoded, and escaped-quote JSON regex redaction
  const spaceAndQuoteSecret = 'tok"en secret\\n123';
  const spacePlus = encodeURIComponent(spaceAndQuoteSecret).replace(/%20/g, '+');
  const jsonEsc = JSON.stringify(spaceAndQuoteSecret).slice(1, -1);
  const m16Res = primitives.scrubExactSecrets(`p=${spacePlus} j=${jsonEsc} {"password":"abc\\"def","ok":"1"}`, [spaceAndQuoteSecret]);
  assert.ok(!m16Res.text.includes(spacePlus), 'Form + space-encoded secret must be scrubbed');
  assert.ok(!m16Res.text.includes(jsonEsc), 'JSON-escaped secret must be scrubbed');
  assert.ok(!m16Res.text.includes('def'), 'Escaped-quote JSON string secret must not truncate redaction');

  // Memory hygiene: zeroBuffer & zeroBuffers
  const b1 = Buffer.from('sensitive-master-key', 'utf8');
  const u1 = new Uint8Array([1, 2, 3, 4, 5]);
  const b2 = Buffer.from('second-secret-buffer', 'utf8');
  primitives.zeroBuffer(b1);
  assert.strictEqual(b1.every((byte: number) => byte === 0), true, 'zeroBuffer must zero Buffer in place');
  primitives.zeroBuffer(null);
  primitives.zeroBuffer(undefined);
  primitives.zeroBuffers(u1, b2, null, undefined);
  assert.strictEqual(u1.every((byte: number) => byte === 0), true, 'zeroBuffers must zero Uint8Array in place');
  assert.strictEqual(b2.every((byte: number) => byte === 0), true, 'zeroBuffers must zero second Buffer in place');

  console.log('  ✓ Section 4: scrubExactSecrets (raw/trimmed/url/b64/hex/pem/regex-chain) & zeroBuffer/zeroBuffers verified');
}

async function main(): Promise<void> {
  console.log('Running test_vault_perimeter_phase1 tests...');
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vault-p1-'));
  try {
    testFileToolsPerimeter(tmpBase);
    testSelfContainedGuardrails();
    await testAllEightClientHooksInactiveSession(tmpBase);
    testExactRedactionAndZeroBuffers();
    console.log('\nAll test_vault_perimeter_phase1 tests passed!');
  } finally {
    rmSyncWithRetry(tmpBase, { recursive: true, force: true });
  }
}

void main();
