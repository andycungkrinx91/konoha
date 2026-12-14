#!/usr/bin/env node
'use strict';

/**
 * tests/test_vault_phase4_mcp_cli_api.ts
 * Comprehensive verification of Phase 4 Backend Slice:
 *   - Agent-safe MCP tools (`vault_list`, `vault_run`) & zero-reveal invariant
 *   - Human-only CLI (`konoha vault`) argv rejection, CRUD, & 7-gate `--reveal` lock
 *   - Live-session-strict Web REST API (`/api/v1/vault/*`), brute-force 429, & HITL queue
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vault-p4-'));
const konohaDir = path.join(tmpRoot, '.konoha');
const testDbPath = path.join(konohaDir, 'konoha.db');
const testAuthFile = path.join(konohaDir, 'web_auth.json');
fs.mkdirSync(konohaDir, { recursive: true });

process.env.HOME = tmpRoot;
process.env.USERPROFILE = tmpRoot;
process.env.KONOHA_HOME = konohaDir;
process.env.KONOHA_DB_PATH = testDbPath;
process.env.KONOHA_AUTH_FILE = testAuthFile;
delete process.env.KONOHA_MASTER_KEY;

const primitives = require('@konoha/primitives');
const kernel = require('@konoha/kernel');
const adapters = require('@konoha/adapters');
const { handleVaultList, handleVaultRun } = require('../dist/src/mcp/vault_tools');
const router = require('../dist/src/file_tools_router');
const { createMockReq, createMockRes } = require('./helpers/security_audit_shared.ts');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');

async function invokeWebApi(
  server: { ctx: Record<string, unknown> },
  method: string,
  urlPath: string,
  opts: { headers?: Record<string, string>; body?: Record<string, unknown> } = {}
): Promise<{ status: number; json: Record<string, unknown> }> {
  const rawBody = opts.body ? JSON.stringify(opts.body) : '';
  const headers: Record<string, string> = {
    host: '127.0.0.1:4100',
    ...(rawBody ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(rawBody)) } : {}),
    ...(opts.headers || {})
  };
  const req = createMockReq(method, urlPath, rawBody || null, headers);
  const res = createMockRes();
  await adapters.http.webServer.handleWebServerRequest(req, res, server.ctx);
  const text = Buffer.concat(res.chunks).toString('utf8');
  return {
    status: res.statusCode,
    json: text ? JSON.parse(text) as Record<string, unknown> : {}
  };
}

function runVaultCli(
  cliArgs: string[],
  opts: { stdin?: string; extraEnv?: Record<string, string | undefined>; cwd?: string } = {}
): { status: number | null; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: tmpRoot,
    USERPROFILE: tmpRoot,
    KONOHA_HOME: konohaDir,
    KONOHA_DB_PATH: testDbPath,
    KONOHA_AUTH_FILE: testAuthFile,
    ...(opts.extraEnv || {})
  };
  for (const agentVar of primitives.VAULT_AGENT_BLOCK_ENV_VARS) {
    if (!(opts.extraEnv && Object.prototype.hasOwnProperty.call(opts.extraEnv, agentVar))) {
      delete env[agentVar];
    }
  }
  for (const [k, v] of Object.entries(opts.extraEnv || {})) {
    if (v === undefined) delete env[k];
  }
  const res = spawnSync(process.execPath, [CLI_ENTRY, 'vault', ...cliArgs], {
    cwd: opts.cwd || tmpRoot,
    env,
    input: opts.stdin || '',
    encoding: 'utf8',
    timeout: 30_000
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

async function testMcpVaultTools(): Promise<void> {
  const secretToken = 'ghp_SuperSecretVaultPhase4Token999888';
  const sshPem = '-----BEGIN OPENSSH PRIVATE KEY-----\nTESTKEYDATA1234567890ABCDEF\n-----END OPENSSH PRIVATE KEY-----\n';

  kernel.createVaultCredential(null, {
    name: 'mcp-gh-token',
    kind: 'token',
    description: 'GitHub PAT for MCP test',
    payload: { token: secretToken, tokenType: 'pat' },
    approvalMode: 'always_allow',
    allowedHosts: ['api.github.com'],
    allowedTools: ['http']
  });
  kernel.createVaultCredential(null, {
    name: 'mcp-ssh-prod',
    kind: 'ssh_key',
    description: 'Prod bastion SSH key',
    payload: { privateKeyPem: sshPem, username: 'deploy' },
    approvalMode: 'always_allow',
    allowedHosts: ['10.20.30.40'],
    allowedTools: ['ssh']
  });

  // Confirm manifest exposes vault_list & vault_run (with cwd/stdin/env_overrides) & get_skill(full), ZERO reveal/export tools
  const schemas = router.listToolSchemas() as Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }>;
  const names = schemas.map((s) => s.name);
  assert.ok(names.includes('vault_list'), 'vault_list must be advertised');
  assert.ok(names.includes('vault_run'), 'vault_run must be advertised');
  assert.ok(!names.some((n) => /^vault_(?:view|reveal|export|dump|decrypt|get_secret)$/i.test(n)), 'No secret-read vault MCP tool may exist');
  const vaultRunProps = Object.keys(schemas.find((s) => s.name === 'vault_run')?.inputSchema?.properties || {});
  for (const field of ['cwd', 'stdin', 'env_overrides', 'agent', 'client', 'session_id']) {
    assert.ok(vaultRunProps.includes(field), `vault_run schema must declare ${field}`);
  }
  const getSkillProps = Object.keys(schemas.find((s) => s.name === 'get_skill')?.inputSchema?.properties || {});
  assert.ok(getSkillProps.includes('full'), 'get_skill schema must declare full');

  // vault_list metadata-only + filter + zero secret leakage
  const listRes = handleVaultList({ kind: 'token', host: 'api.github.com' });
  assert.strictEqual(listRes.ok, true);
  assert.strictEqual(listRes.credentials.length, 1);
  assert.strictEqual(listRes.credentials[0].name, 'mcp-gh-token');
  const listJson = JSON.stringify(listRes);
  assert.ok(!listJson.includes(secretToken), 'vault_list must never include raw secret');
  assert.ok(!listJson.includes('payload_enc'), 'vault_list must never include payload_enc');

  // Router dispatch for vault_list works cleanly and preserves bounded file tool prefix
  assert.strictEqual(router.BOUNDED_FILE_TOOL_NAMES.length, 6);
  assert.strictEqual(router.BOUNDED_FILE_TOOL_NAMES[0], 'read_file_range');
  const dispatchedList = await router.dispatchToolAsync('vault_list', { kind: 'ssh_key' });
  assert.ok(!dispatchedList.isError);
  const parsedDispatched = JSON.parse(dispatchedList.text) as { ok: boolean; credentials: Array<{ name: string }> };
  assert.strictEqual(parsedDispatched.ok, true);
  assert.strictEqual(parsedDispatched.credentials[0].name, 'mcp-ssh-prod');

  // Read-only @genin is blocked from vault_run
  const geninBlocked = await router.dispatchToolAsync('vault_run', {
    credential: 'mcp-gh-token',
    tool: 'http',
    target: 'https://api.github.com',
    agent: 'genin'
  });
  assert.strictEqual(geninBlocked.isError, true, '@genin must be blocked from vault_run');

  // vault_run executes through broker and scrubs stdout even when upstream echoes secret
  const runOk = await handleVaultRun(
    {
      credential: 'mcp-gh-token',
      tool: 'http',
      target: 'https://api.github.com',
      method: 'GET',
      path: '/user'
    },
    {
      brokerOptions: {
        dnsLookup: async () => [{ address: '140.82.121.6', family: 4 }],
        fetchImpl: async () => new Response(
          JSON.stringify({ login: 'konoha', echoed: secretToken }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    }
  );
  assert.strictEqual(runOk.ok, true);
  assert.strictEqual(runOk.exit_code, 0);
  assert.ok(!runOk.stdout.includes(secretToken), 'vault_run must scrub raw secret from stdout');
  assert.ok(runOk.stdout.includes('[VAULT_REDACTED]'));
  assert.ok(runOk.redaction_hits >= 1);

  // vault_run blocks host mismatch and dangerous SSH ProxyCommand flag
  const hostBlocked = await handleVaultRun({
    credential: 'mcp-gh-token',
    tool: 'http',
    target: 'https://evil.example.com',
    method: 'GET',
    path: '/steal'
  });
  assert.strictEqual(hostBlocked.ok, false);
  assert.match(hostBlocked.error || '', /VAULT_HOST_NOT_ALLOWED/i);

  const flagBlocked = await handleVaultRun({
    credential: 'mcp-ssh-prod',
    tool: 'ssh',
    target: '10.20.30.40',
    args: ['-o', 'ProxyCommand=cat /etc/passwd', 'deploy@10.20.30.40', 'uptime']
  });
  assert.strictEqual(flagBlocked.ok, false);
  assert.match(flagBlocked.error || '', /VAULT_DANGEROUS_ARG_BLOCKED/i);

  console.log('  ✓ MCP vault_list & vault_run (zero secrets, scrubbing, host/flag blocks, genin guard) verified');
}

function testVaultCliAndRevealGates(): void {
  const cliSecretValue = 'sk-cli-vault-secret-value-424242';

  // Hard-reject secret CLI argv flags (separated, attached =, and -p<val>)
  for (const badArgs of [
    ['add', 'bad1', '--kind', 'secret', '--secret', 'leaked'],
    ['add', 'bad1b', '--kind', 'secret', '--secret=leaked'],
    ['add', 'bad1c', '--kind', 'secret', '--value=leaked'],
    ['add', 'bad1d', '--kind', 'username_password', '-pleaked'],
    ['add', 'bad2', '--kind', 'username_password', '--password=leaked'],
    ['add', 'bad3', '--kind', 'token', '--token', 'leaked'],
    ['add', 'bad4', '--kind', 'api_key', '--api-key', 'leaked'],
    ['add', 'bad5', '--kind', 'ssh_key', '--private-key', 'leaked'],
    ['add', 'bad6', '--kind', 'secret', '-p', 'leaked']
  ]) {
    const res = runVaultCli(badArgs);
    assert.strictEqual(res.status, 1, `Secret CLI flag must fail: ${badArgs.join(' ')}`);
    assert.match(res.stderr + res.stdout, /SECURITY BLOCK/i);
  }

  // Add credential via --stdin JSON
  const addRes = runVaultCli(
    ['add', 'cli-api', '--kind', 'api_key', '--hosts', 'api.example.com', '--tools', 'http', '--approval', 'policy', '--stdin', '--json'],
    { stdin: JSON.stringify({ apiKey: cliSecretValue, headerName: 'X-Api-Key', baseUrl: 'https://api.example.com' }) }
  );
  assert.strictEqual(addRes.status, 0, `vault add --stdin failed: ${addRes.stderr}`);
  const added = JSON.parse(addRes.stdout) as { ok: boolean; credential: { name: string } };
  assert.strictEqual(added.ok, true);
  assert.strictEqual(added.credential.name, 'cli-api');
  assert.ok(!addRes.stdout.includes(cliSecretValue), 'vault add output must never echo raw secret');

  // list --json and view --json return metadata only (zero secrets)
  const listRes = runVaultCli(['list', '--json']);
  assert.strictEqual(listRes.status, 0);
  assert.ok(!listRes.stdout.includes(cliSecretValue));
  const listParsed = JSON.parse(listRes.stdout) as { ok: boolean; credentials: Array<{ name: string }> };
  assert.ok(listParsed.credentials.some((c) => c.name === 'cli-api'));

  const viewMetaRes = runVaultCli(['view', 'cli-api', '--json']);
  assert.strictEqual(viewMetaRes.status, 0);
  assert.ok(!viewMetaRes.stdout.includes(cliSecretValue));
  const viewParsed = JSON.parse(viewMetaRes.stdout) as { ok: boolean; credential: { name: string }; policies: unknown[] };
  assert.strictEqual(viewParsed.credential.name, 'cli-api');

  // view --reveal blocked across non-TTY, --json, CI, KONOHA_AGENT, KONOHA_MANAGED_CONTEXT
  for (const [label, args, extraEnv] of [
    ['non-TTY', ['view', 'cli-api', '--reveal'], {}],
    ['--json', ['view', 'cli-api', '--reveal', '--json'], {}],
    ['CI=true', ['view', 'cli-api', '--reveal'], { CI: 'true' }],
    ['KONOHA_AGENT', ['view', 'cli-api', '--reveal'], { KONOHA_AGENT: 'anbu' }],
    ['KONOHA_MANAGED_CONTEXT', ['view', 'cli-api', '--reveal'], { KONOHA_MANAGED_CONTEXT: '1' }]
  ] as Array<[string, string[], Record<string, string>]>) {
    const revRes = runVaultCli(args, { extraEnv });
    assert.strictEqual(revRes.status, 1, `view --reveal must be blocked under ${label}`);
    assert.ok(!revRes.stdout.includes(cliSecretValue), `view --reveal must never leak secret under ${label}`);
    assert.match(revRes.stderr + revRes.stdout, /VAULT_REVEAL_DENIED/i);
  }

  // C4: Mutating/sensitive CLI subcommands refuse agent env vars and active Konoha sessions
  const mutArgsList: string[][] = [
    ['add', 'blocked-cred', '--kind', 'secret', '--stdin'],
    ['policy', 'set', 'cli-api', '--approval', 'always_allow'],
    ['delete', 'cli-api', '--yes'],
    ['rekey'],
    ['unlock'],
    ['rotate', 'cli-api', '--stdin'],
    ['import', '--from', 'ssh', '/tmp/id_rsa', '--name', 'bad']
  ];
  assert.deepStrictEqual(mutArgsList.map((a) => a[0]).sort(), [...primitives.VAULT_CLI_MUTATING_ACTIONS].sort());
  for (const mutArgs of mutArgsList) {
    const blockedEnv = runVaultCli(mutArgs, { extraEnv: { KONOHA_AGENT: 'anbu' } });
    assert.strictEqual(blockedEnv.status, 1, `konoha vault ${mutArgs[0]} must refuse KONOHA_AGENT`);
    assert.match(blockedEnv.stderr + blockedEnv.stdout, /VAULT_CLI_DENIED/i);
  }
  const activeTaskDir = path.join(konohaDir, 'tasks', 'task_active_c4');
  const activeSessionsFile = path.join(konohaDir, 'runtime', 'active_sessions.json');
  fs.mkdirSync(activeTaskDir, { recursive: true });
  fs.mkdirSync(path.dirname(activeSessionsFile), { recursive: true });
  fs.writeFileSync(path.join(activeTaskDir, 'status.json'), JSON.stringify({ task_id: 'task_active_c4', status: 'running' }), 'utf8');
  fs.writeFileSync(activeSessionsFile, JSON.stringify({
    sessions: {
      c4test: {
        key: 'c4test', project_path: tmpRoot.replace(/\\/g, '/'), session_id: 'c4test',
        task_dir: activeTaskDir, phase: 'implement', status: 'running', explicit_konoha: true,
        spawn_pending: false, awaiting_human: false, completed: false, pending_agents: [],
        active_child_dispatches: 0, last_child_started_at: 0, updated_at: Date.now()
      }
    }
  }), 'utf8');
  try {
    const blockedSession = runVaultCli(['policy', 'set', 'cli-api', '--approval', 'always_allow']);
    assert.strictEqual(blockedSession.status, 1, 'konoha vault policy must refuse active Konoha session');
    assert.match(blockedSession.stderr + blockedSession.stdout, /VAULT_CLI_DENIED/i);
  } finally {
    rmSyncWithRetry(activeSessionsFile, { force: true });
    rmSyncWithRetry(activeTaskDir, { recursive: true, force: true });
  }

  // policy set, audit, doctor, delete
  const policyRes = runVaultCli([
    'policy', 'set', 'cli-api',
    '--hosts', 'api.example.com,staging.example.com',
    '--tools', 'http,curl',
    '--approval', 'always_allow',
    '--json'
  ]);
  assert.strictEqual(policyRes.status, 0, `policy set failed: ${policyRes.stderr}`);
  const polParsed = JSON.parse(policyRes.stdout) as { ok: boolean; credential: { approvalMode: string; allowedHosts: string[] } };
  assert.strictEqual(polParsed.credential.approvalMode, 'always_allow');
  assert.deepStrictEqual(polParsed.credential.allowedHosts, ['api.example.com', 'staging.example.com']);

  const auditRes = runVaultCli(['audit', '--json']);
  assert.strictEqual(auditRes.status, 0);
  const doctorRes = runVaultCli(['doctor', '--json']);
  assert.strictEqual(doctorRes.status, 0);
  assert.strictEqual(JSON.parse(doctorRes.stdout).ok, true);

  const delRes = runVaultCli(['delete', 'cli-api', '--yes']);
  assert.strictEqual(delRes.status, 0, `vault delete failed: ${delRes.stderr}`);

  // konoha vault run: secret flag block, policy denial, and real always_allow broker execution
  const helpRun = runVaultCli(['--help']);
  assert.strictEqual(helpRun.status, 0);
  assert.match(helpRun.stdout, /run\s+<name>/i);

  const badRunFlag = runVaultCli(['run', 'cli-secret', '--tool', 'custom', '--secret', 'leaked', '--', 'git', '--version']);
  assert.strictEqual(badRunFlag.status, 1);
  assert.match(badRunFlag.stderr + badRunFlag.stdout, /SECURITY BLOCK/i);

  const secretCliVal = 'cli-run-secret-val-887766';
  const addRunCred = runVaultCli(
    ['add', 'cli-run-git', '--kind', 'secret', '--tools', 'custom', '--approval', 'always_allow', '--stdin', '--json'],
    { stdin: JSON.stringify({ value: secretCliVal, envVarName: 'TEST_DEPLOY_SECRET' }) }
  );
  assert.strictEqual(addRunCred.status, 0, `vault add for run failed: ${addRunCred.stderr}`);

  // D4: custom tool without an explicit non-wildcard commandPattern requires HITL even when approval=always_allow
  const runCustomNoPolicy = runVaultCli(['run', 'cli-run-git', '--tool', 'custom', '--cwd', REPO_ROOT, '--json', '--', 'git', '--version']);
  assert.strictEqual(runCustomNoPolicy.status, 1);
  const noPolicyJson = JSON.parse(runCustomNoPolicy.stdout) as { ok: boolean; hitl_required?: boolean; error?: string };
  assert.strictEqual(noPolicyJson.ok, false);
  assert.strictEqual(noPolicyJson.hitl_required, true);
  assert.match(noPolicyJson.error || '', /VAULT_HITL_REQUIRED/i);

  // Add explicit non-wildcard custom commandPattern policy rule and verify execution succeeds
  const addCustomRule = runVaultCli(['policy', 'set', 'cli-run-git', '--rule-tool', 'custom', '--pattern', 'git --version']);
  assert.strictEqual(addCustomRule.status, 0, `policy set custom rule failed: ${addCustomRule.stderr}`);

  const runExec = runVaultCli(['run', 'cli-run-git', '--tool', 'custom', '--cwd', REPO_ROOT, '--env', 'CUSTOM_TAG=phase4', '--timeout-ms', '10000', '--json', '--', 'git', '--version']);
  assert.strictEqual(runExec.status, 0, `vault run failed: ${runExec.stderr} ${runExec.stdout}`);
  const runJson = JSON.parse(runExec.stdout) as { ok: boolean; exit_code: number; stdout: string };
  assert.strictEqual(runJson.ok, true);
  assert.strictEqual(runJson.exit_code, 0);
  assert.match(runJson.stdout, /git version/i);
  assert.ok(!runExec.stdout.includes(secretCliVal), 'vault run output must never echo secret');

  // Policy mode in non-TTY CLI fails closed with VAULT_HITL_REQUIRED
  assert.strictEqual(runVaultCli(['policy', 'set', 'cli-run-git', '--approval', 'always_ask']).status, 0);
  const runHitlBlocked = runVaultCli(['run', 'cli-run-git', '--tool', 'custom', '--json', '--', 'git', '--version']);
  assert.strictEqual(runHitlBlocked.status, 1);
  const hitlJson = JSON.parse(runHitlBlocked.stdout) as { ok: boolean; hitl_required?: boolean; error?: string };
  assert.strictEqual(hitlJson.ok, false);
  assert.strictEqual(hitlJson.hitl_required, true);
  assert.match(hitlJson.error || '', /VAULT_HITL_REQUIRED/i);
  assert.strictEqual(runVaultCli(['delete', 'cli-run-git', '--yes']).status, 0);

  console.log('  ✓ CLI konoha vault (argv rejection, CRUD, 7-gate --reveal blocks, run, policy/audit/delete) verified');
}

async function testWebVaultRestApiAndHitl(): Promise<void> {
  const { auth: webAuth } = kernel;
  const { vaultController, vaultHitlQueue } = adapters.http.web.controllers;
  vaultController.resetVaultUnlockRateLimit();
  vaultHitlQueue.clearPendingVaultHitl();

  const server = adapters.http.webServer.createWebServer({ port: 4100, host: '127.0.0.1' });
  const masterToken = server.getToken();
  const sseEvents: Array<{ event: string; data: unknown }> = [];
  const fakeSse = Object.assign(new EventEmitter(), {
    write: (chunk: string) => {
      const evMatch = chunk.match(/^event:\s*([^\n]+)/m);
      const dataMatch = chunk.match(/^data:\s*([^\n]+)/m);
      if (evMatch && dataMatch) {
        sseEvents.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) });
      }
      return true;
    }
  });
  server.ctx.sseClients.add(fakeSse);

  // Unauthenticated request -> 401
  const unauth = await invokeWebApi(server, 'GET', '/api/v1/vault/status');
  assert.strictEqual(unauth.status, 401);

  // Bare master .session_token without password login session -> 403 Forbidden
  const masterGet = await invokeWebApi(server, 'GET', '/api/v1/vault/status', {
    headers: { 'x-konoha-web-token': masterToken }
  });
  assert.strictEqual(masterGet.status, 403, 'Bare master token must be rejected with 403 on GET /api/v1/vault/status');

  const masterPost = await invokeWebApi(server, 'POST', '/api/v1/vault/credentials', {
    headers: { 'x-konoha-web-token': masterToken },
    body: { name: 'should-fail', kind: 'secret', payload: { value: 'nope' } }
  });
  assert.strictEqual(masterPost.status, 403, 'Bare master token must be rejected with 403 on POST /api/v1/vault/credentials');

  // Bootstrap password session -> 403 Forbidden
  const bootstrapLogin = webAuth.authenticate('konohagakure', '127.0.0.1');
  assert.strictEqual(bootstrapLogin.success, true);
  assert.strictEqual(bootstrapLogin.isBootstrap, true);
  const bootstrapRes = await invokeWebApi(server, 'GET', '/api/v1/vault/status', {
    headers: { cookie: `konoha_session=${encodeURIComponent(bootstrapLogin.sessionId)}` }
  });
  assert.strictEqual(bootstrapRes.status, 403, 'Bootstrap session must be rejected with 403 on /api/v1/vault/*');

  // Upgrade to real human password session + fetch derived CSRF token
  const pwSetup = webAuth.updatePassword(bootstrapLogin.sessionId, 'konohagakure', 'StrongHumanVaultPass!2026');
  assert.strictEqual(pwSetup.success, true);
  const humanLogin = webAuth.authenticate('StrongHumanVaultPass!2026', '127.0.0.1');
  assert.strictEqual(humanLogin.success, true);
  assert.strictEqual(humanLogin.isBootstrap, false);

  const csrfResp = await invokeWebApi(server, 'GET', '/api/v1/csrf');
  assert.strictEqual(csrfResp.status, 200);
  const csrfToken = String(csrfResp.json.token || '');
  assert.ok(csrfToken.length >= 16);

  const sessionHeaders = {
    cookie: `konoha_session=${encodeURIComponent(humanLogin.sessionId)}`,
    'x-konoha-web-token': csrfToken
  };

  // Missing CSRF header on POST -> 403
  const missingCsrf = await invokeWebApi(server, 'POST', '/api/v1/vault/lock', {
    headers: { cookie: sessionHeaders.cookie },
    body: {}
  });
  assert.strictEqual(missingCsrf.status, 403, 'Mutating vault call without CSRF header must fail with 403');

  // Valid live human session CRUD
  const secretApiVal = 'sk-web-vault-secret-777888999';
  const rotatedApiVal = 'sk-web-vault-rotated-111222333';

  const statusRes = await invokeWebApi(server, 'GET', '/api/v1/vault/status', { headers: sessionHeaders });
  assert.strictEqual(statusRes.status, 200);
  assert.strictEqual(statusRes.json.ok, true);
  assert.strictEqual(typeof statusRes.json.credentialsCount, 'number');

  const createRes = await invokeWebApi(server, 'POST', '/api/v1/vault/credentials', {
    headers: sessionHeaders,
    body: {
      name: 'web-prod-api',
      kind: 'api_key',
      description: 'Prod API credential',
      payload: { apiKey: secretApiVal, headerName: 'X-Api-Key' },
      approvalMode: 'policy',
      allowedHosts: ['api.prod.local'],
      allowedTools: ['http']
    }
  });
  assert.strictEqual(createRes.status, 201, `Create failed: ${JSON.stringify(createRes.json)}`);
  assert.ok(!JSON.stringify(createRes.json).includes(secretApiVal), 'POST response must never echo raw secret');

  const listRes = await invokeWebApi(server, 'GET', '/api/v1/vault/credentials?kind=api_key&q=web-prod', { headers: sessionHeaders });
  assert.strictEqual(listRes.status, 200);
  assert.ok(!JSON.stringify(listRes.json).includes(secretApiVal), 'GET credentials must never leak secret');

  const getOneRes = await invokeWebApi(server, 'GET', '/api/v1/vault/credentials/web-prod-api', { headers: sessionHeaders });
  assert.strictEqual(getOneRes.status, 200);
  assert.ok(!JSON.stringify(getOneRes.json).includes(secretApiVal), 'GET credential detail must never leak secret');

  const patchRes = await invokeWebApi(server, 'PATCH', '/api/v1/vault/credentials/web-prod-api', {
    headers: sessionHeaders,
    body: {
      approvalMode: 'always_allow',
      allowedHosts: ['api.prod.local', 'api2.prod.local'],
      rotatePayload: { apiKey: rotatedApiVal, headerName: 'X-Api-Key' }
    }
  });
  assert.strictEqual(patchRes.status, 200);
  const patchedCred = patchRes.json.credential as { keyVersion: number; approvalMode: string };
  assert.strictEqual(patchedCred.keyVersion, 2);
  assert.strictEqual(patchedCred.approvalMode, 'always_allow');
  assert.ok(!JSON.stringify(patchRes.json).includes(rotatedApiVal));

  // M18 + L1: Atomic PATCH rollback when rotatePayload succeeds but metadata/expiresAt fails
  const failedPatchRes = await invokeWebApi(server, 'PATCH', '/api/v1/vault/credentials/web-prod-api', {
    headers: sessionHeaders,
    body: {
      expiresAt: 'not-iso-8601',
      rotatePayload: { apiKey: 'sk-should-roll-back-999', headerName: 'X-Api-Key' }
    }
  });
  assert.strictEqual(failedPatchRes.status, 400, 'Invalid expiresAt during PATCH must return 400');
  const afterRollback = await invokeWebApi(server, 'GET', '/api/v1/vault/credentials/web-prod-api', { headers: sessionHeaders });
  assert.strictEqual((afterRollback.json.credential as { keyVersion: number }).keyVersion, 2, 'Failed PATCH must roll back keyVersion');
  assert.strictEqual((kernel.decryptVaultCredentialPayload(null, 'web-prod-api').payload as { apiKey: string }).apiKey, rotatedApiVal, 'Failed PATCH must roll back secret payload');

  // L11: Malformed URI percent encoding returns 400 & timing-safe token checks reject mismatches
  const badCredUri = await invokeWebApi(server, 'GET', '/api/v1/vault/credentials/%E0%A4%A', { headers: sessionHeaders });
  assert.strictEqual(badCredUri.status, 400, 'Malformed credential URI must return 400');
  const badHitlUri = await invokeWebApi(server, 'POST', '/api/v1/vault/hitl/%E0%A4%A/decision', { headers: sessionHeaders, body: { decision: 'approved' } });
  assert.strictEqual(badHitlUri.status, 400, 'Malformed HITL URI must return 400');
  const apiAuth = require(path.join(REPO_ROOT, 'packages', 'adapters', 'dist', 'http', 'web', 'api_auth.js'));
  assert.strictEqual(apiAuth.isValidSessionToken('tok-abc-123', { sessionToken: 'tok-abc-123' }), true);
  assert.strictEqual(apiAuth.isValidSessionToken('tok-abc-124', { sessionToken: 'tok-abc-123' }), false);
  assert.strictEqual(apiAuth.isValidSessionToken('short', { sessionToken: 'tok-abc-123' }), false);
  assert.strictEqual(apiAuth.isValidCsrfToken(csrfToken, { sessionToken: masterToken }), true);
  assert.strictEqual(apiAuth.isValidCsrfToken('f'.repeat(csrfToken.length), { sessionToken: masterToken }), false);

  // Import AWS INI via rawContent + reject unsafe filePath (traversal / .konoha / symlink)
  const importRes = await invokeWebApi(server, 'POST', '/api/v1/vault/import', {
    headers: sessionHeaders,
    body: { from: 'aws', name: 'web-aws-import', rawContent: '[default]\naws_access_key_id = AKIAEXAMPLEKEY123456\naws_secret_access_key = SuperSecretAwsKey99887766\nregion = ap-southeast-1\n' }
  });
  assert.strictEqual(importRes.status, 201);
  assert.ok(!JSON.stringify(importRes.json).includes('SuperSecretAwsKey99887766'));

  const badImportKonoha = await invokeWebApi(server, 'POST', '/api/v1/vault/import', { headers: sessionHeaders, body: { source: 'ssh', name: 'bad-import-1', filePath: path.join(konohaDir, '.vault_key') } });
  assert.strictEqual(badImportKonoha.status, 403, 'Import of ~/.konoha/.vault_key must be rejected with 403');

  const sshDir = path.join(tmpRoot, '.ssh');
  fs.mkdirSync(sshDir, { recursive: true });
  const symlinkPath = path.join(sshDir, 'id_symlink');
  fs.symlinkSync(path.join(konohaDir, 'konoha.db'), symlinkPath);
  const badImportSymlink = await invokeWebApi(server, 'POST', '/api/v1/vault/import', { headers: sessionHeaders, body: { source: 'ssh', name: 'bad-import-sym', filePath: symlinkPath } });
  assert.strictEqual(badImportSymlink.status, 403, 'Import of symlink inside ~/.ssh must be rejected with 403');

  // H4: Passphrase initialize:true on non-empty DB must return 409 VAULT_MODE_SWITCH_REQUIRES_REKEY
  const nonEmptyInit = await invokeWebApi(server, 'POST', '/api/v1/vault/unlock', { headers: sessionHeaders, body: { passphrase: 'MasterVaultPassphrase!99', initialize: true, ttlMs: 60_000 } });
  assert.strictEqual(nonEmptyInit.status, 409, 'initialize:true when vault_credentials is non-empty must return 409');
  assert.match(String(nonEmptyInit.json.error || ''), /VAULT_MODE_SWITCH_REQUIRES_REKEY/);

  // Passphrase unlock/lock + brute-force 429 rate limit on an isolated empty DB
  const emptyVaultDir = path.join(tmpRoot, 'empty-passphrase-vault');
  const emptyKonohaDir = path.join(emptyVaultDir, '.konoha');
  fs.mkdirSync(emptyKonohaDir, { recursive: true });
  const emptyDbPath = path.join(emptyKonohaDir, 'konoha.db');
  const emptyConn = kernel.dbFacade.getConnection(emptyDbPath, false);
  kernel.dbFacade.setupSchema(emptyConn);
  kernel.applyVaultSchema(emptyConn);
  emptyConn.close();

  const dbMod = kernel.dbFacade as { DB_PATH: string };
  const prevDbPath = dbMod.DB_PATH;
  const prevDbEnv = process.env.KONOHA_DB_PATH;
  const prevKonohaHomeEnv = process.env.KONOHA_HOME;
  vaultController.resetVaultUnlockRateLimit();
  kernel.resetVaultKeyProviderState();
  dbMod.DB_PATH = emptyDbPath;
  process.env.KONOHA_DB_PATH = emptyDbPath;
  process.env.KONOHA_HOME = emptyKonohaDir;
  try {
    const initUnlock = await invokeWebApi(server, 'POST', '/api/v1/vault/unlock', {
      headers: sessionHeaders,
      body: { passphrase: 'MasterVaultPassphrase!99', initialize: true, ttlMs: 60_000 }
    });
    assert.strictEqual(initUnlock.status, 200, `Empty-DB passphrase init failed: ${JSON.stringify(initUnlock.json)}`);
    const initStatus = initUnlock.json.status as { locked: boolean; credentialsCount: number; auditCount: number };
    assert.strictEqual(initStatus.locked, false);
    assert.strictEqual(typeof initStatus.credentialsCount, 'number');

    const lockRes = await invokeWebApi(server, 'POST', '/api/v1/vault/lock', { headers: sessionHeaders, body: {} });
    assert.strictEqual(lockRes.status, 200);
    const lockStatus = lockRes.json.status as { locked: boolean; credentialsCount: number };
    assert.strictEqual(lockStatus.locked, true);
    assert.strictEqual(typeof lockStatus.credentialsCount, 'number');

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const bad = await invokeWebApi(server, 'POST', '/api/v1/vault/unlock', {
        headers: sessionHeaders,
        body: { passphrase: `wrong-pass-${attempt}` }
      });
      assert.strictEqual(bad.status, 401, `Attempt ${attempt} should return 401`);
    }
    const fifthBad = await invokeWebApi(server, 'POST', '/api/v1/vault/unlock', {
      headers: sessionHeaders,
      body: { passphrase: 'wrong-pass-5' }
    });
    assert.strictEqual(fifthBad.status, 429, '5th failed unlock attempt within 60s must return 429');

    const sixthBlocked = await invokeWebApi(server, 'POST', '/api/v1/vault/unlock', {
      headers: sessionHeaders,
      body: { passphrase: 'MasterVaultPassphrase!99' }
    });
    assert.strictEqual(sixthBlocked.status, 429, 'Subsequent unlock while rate-limited must stay 429');

    vaultController.resetVaultUnlockRateLimit();
    const goodUnlock = await invokeWebApi(server, 'POST', '/api/v1/vault/unlock', {
      headers: sessionHeaders,
      body: { passphrase: 'MasterVaultPassphrase!99' }
    });
    assert.strictEqual(goodUnlock.status, 200);
    assert.strictEqual((goodUnlock.json.status as { locked: boolean }).locked, false);
  } finally {
    kernel.resetVaultKeyProviderState();
    dbMod.DB_PATH = prevDbPath;
    if (prevDbEnv === undefined) delete process.env.KONOHA_DB_PATH; else process.env.KONOHA_DB_PATH = prevDbEnv;
    if (prevKonohaHomeEnv === undefined) delete process.env.KONOHA_HOME; else process.env.KONOHA_HOME = prevKonohaHomeEnv;
  }

  // Live HITL pending queue & decision resolution + SSE events
  const pendingHitl = vaultHitlQueue.createPendingVaultHitl({
    credentialName: 'web-prod-api',
    kind: 'api_key',
    tool: 'http',
    targetHost: 'api.prod.local',
    commandSummary: 'http POST api.prod.local/deploy',
    reason: 'Approve production deploy?'
  }, 30_000);

  const pendingList = await invokeWebApi(server, 'GET', '/api/v1/vault/hitl/pending', { headers: sessionHeaders });
  assert.strictEqual(pendingList.status, 200);
  const pendingItem = (pendingList.json.pending as Array<Record<string, unknown>>).find((p) => p.id === pendingHitl.id);
  if (!pendingItem) throw new Error('Pending HITL item must be listed');
  assert.strictEqual(pendingItem.targetHost, 'api.prod.local');
  assert.strictEqual(pendingItem.commandSummary, 'http POST api.prod.local/deploy');
  assert.strictEqual(typeof pendingItem.createdAt, 'string');

  const decideRes = await invokeWebApi(server, 'POST', `/api/v1/vault/hitl/${pendingHitl.id}/decision`, {
    headers: sessionHeaders,
    body: { decision: 'approved' }
  });
  assert.strictEqual(decideRes.status, 200);
  assert.strictEqual(decideRes.json.decision, 'approved');
  assert.strictEqual(await pendingHitl.promise, 'approved');

  // M18: HITL queue capacity cap (MAX_PENDING_HITL = 25) fails closed on overflow
  assert.strictEqual(vaultHitlQueue.MAX_PENDING_HITL, 25);
  for (let i = 0; i < vaultHitlQueue.MAX_PENDING_HITL; i += 1) {
    vaultHitlQueue.createPendingVaultHitl({
      credentialName: 'web-prod-api', kind: 'api_key', tool: 'http',
      targetHost: 'api.prod.local', commandSummary: `req-${i}`, reason: 'cap check'
    }, 30_000).promise.catch(() => 'rejected');
  }
  assert.throws(() => vaultHitlQueue.createPendingVaultHitl({
    credentialName: 'web-prod-api', kind: 'api_key', tool: 'http',
    targetHost: 'api.prod.local', commandSummary: 'overflow', reason: 'overflow'
  }, 30_000), /VAULT_HITL_QUEUE_FULL/);
  vaultHitlQueue.clearPendingVaultHitl();

  // Audit & Delete
  const delRes = await invokeWebApi(server, 'DELETE', '/api/v1/vault/credentials/web-prod-api', {
    headers: sessionHeaders
  });
  assert.strictEqual(delRes.status, 200);
  assert.strictEqual(delRes.json.deleted, true);

  const auditRes = await invokeWebApi(server, 'GET', '/api/v1/vault/audit?limit=20', { headers: sessionHeaders });
  assert.strictEqual(auditRes.status, 200);
  assert.ok(Array.isArray(auditRes.json.entries) && (auditRes.json.entries as unknown[]).length >= 1);

  assert.ok(sseEvents.some((e) => e.event === 'vault_updated'), 'SSE must broadcast vault_updated');
  assert.ok(sseEvents.some((e) => e.event === 'vault_hitl_pending'), 'SSE must broadcast vault_hitl_pending');
  assert.ok(sseEvents.some((e) => e.event === 'vault_hitl_resolved'), 'SSE must broadcast vault_hitl_resolved');

  vaultHitlQueue.clearPendingVaultHitl();
  console.log('  ✓ Web REST API /api/v1/vault/* (live-session-strict 403, CRUD, 429 rate-limit, HITL + SSE) verified');
}

async function main(): Promise<void> {
  console.log('Running test_vault_phase4_mcp_cli_api tests...');
  const initConn = kernel.dbFacade.getConnection(testDbPath, false);
  try {
    kernel.applyVaultSchema(initConn);
  } finally {
    initConn.close();
  }
  try {
    await testMcpVaultTools();
    testVaultCliAndRevealGates();
    await testWebVaultRestApiAndHitl();
    console.log('\nAll test_vault_phase4_mcp_cli_api tests passed!');
  } finally {
    kernel.resetVaultKeyProviderState();
    kernel.dbFacade.closePooledConnections(testDbPath);
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
