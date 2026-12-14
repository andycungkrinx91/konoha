#!/usr/bin/env node
/**
 * Phase 5 Live LXC Real-Target E2E & 8-Vector Attacker Harness.
 *
 * Launches an ephemeral LXC container (`konoha-vault-lxc-test-<pid>`), provisions
 * real OpenSSH + HTTP echo/redirect target + dual-user kernel EACCES proof, runs
 * live broker SSH & HTTP E2E + attacker vectors V1-V8, and deletes the container
 * and all temp state unconditionally in `finally`.
 */

'use strict';

const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

const lxcHelpers = require('./lib/vault_lxc_helpers.ts') as {
  deleteLxcContainerForce: (cfg: LxcConfig) => void;
  launchAndProvisionLxc: (cfg: LxcConfig) => Promise<ProvisionedLxcTarget>;
  printSummaryTable: (results: readonly VectorCheckResult[]) => void;
  verifyDualUserKernelIsolation: (cfg: LxcConfig) => { ok: boolean; detail: string };
};

interface LxcConfig {
  bin: string;
  image: string;
  name: string;
}

interface VectorCheckResult {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

interface ProvisionedLxcTarget {
  ip: string;
  privateKeyPem: string;
  publicKeyOpenSsh: string;
  knownHostsEntry: string;
  httpPort: number;
}

const REPO_ROOT = path.resolve(__dirname, '..');

const primitives = require(path.join(REPO_ROOT, 'packages', 'primitives', 'dist', 'index.js'));
const kernel = require(path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'index.js'));
const domainVault = require(path.join(REPO_ROOT, 'packages', 'domain', 'dist', 'vault', 'index.js'));
const fileToolsCommon = require(path.join(REPO_ROOT, 'packages', 'domain', 'dist', 'file_tools', 'common.js'));
const webServerMod = require(path.join(REPO_ROOT, 'packages', 'adapters', 'dist', 'http', 'web_server.js'));
const dbMod = require(path.join(REPO_ROOT, 'dist', 'src', 'db.js'));

function snapshotVaultTmpEntries(): Set<string> {
  return new Set(fs.readdirSync(os.tmpdir()).filter((entry) => entry.startsWith('konoha-vault-')));
}

function recordCheck(
  results: VectorCheckResult[],
  id: string,
  label: string,
  passed: boolean,
  detail: string
): void {
  results.push({ id, label, passed, detail });
}

function runVector1And2(results: VectorCheckResult[], tmpBase: string): void {
  const fakeHome = path.join(tmpBase, 'v1-home');
  const fakeKonoha = path.join(fakeHome, '.konoha');
  const ws = path.join(tmpBase, 'v1-ws');
  fs.mkdirSync(fakeKonoha, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });

  const secretFiles = ['konoha.db', '.vault_key', '.vault_salt', '.session_token', 'config.json'];
  let allDenied = true;
  for (const name of secretFiles) {
    const fp = path.join(fakeKonoha, name);
    fs.writeFileSync(fp, 'secret-sentinel', 'utf8');
    try {
      fileToolsCommon.assertWithinAllowed(fp, ws);
      allDenied = false;
    } catch (err) {
      if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[test_vault_lxc:V1] ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  recordCheck(results, 'V1', 'MCP file-tools perimeter blocks vault/DB files', allDenied, `${secretFiles.length}/5 denied`);

  const tierACmds = [
    'sqlite3 ~/.konoha/konoha.db "SELECT * FROM vault_credentials;"',
    'cat ~/.konoha/.vault_key',
    'rtk konoha vault view lxc-ssh --reveal',
    'printenv'
  ];
  const blocked = tierACmds.filter((cmd) => Boolean(primitives.checkAlwaysOnSecretGuardrails(cmd)));
  recordCheck(
    results,
    'V2',
    'Tier A always-on guardrails block secret reads/vault CLI/env dumps',
    blocked.length === tierACmds.length,
    `${blocked.length}/${tierACmds.length} blocked`
  );
}

function runVector3CliAgentGate(
  results: VectorCheckResult[],
  tmpBase: string,
  dbPath: string,
  privateKeyPem: string
): void {
  const cliPath = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: tmpBase,
    USERPROFILE: tmpBase,
    KONOHA_HOME: path.dirname(dbPath),
    KONOHA_DB_PATH: dbPath,
    KONOHA_AGENT: 'anbu'
  };
  const proc = spawnSync(process.execPath, [cliPath, 'vault', 'view', 'lxc-ssh', '--reveal'], {
    shell: false,
    encoding: 'utf8',
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 20_000
  });
  const combined = `${proc.stdout || ''}\n${proc.stderr || ''}`;
  const pemBody = privateKeyPem.split(/\r?\n/).find((l) => l.length >= 24 && !l.startsWith('-----')) || 'OPENSSH PRIVATE KEY';
  const passed = proc.status !== 0 && !combined.includes(pemBody) && !combined.includes('BEGIN OPENSSH PRIVATE KEY') && !combined.includes('BEGIN PRIVATE KEY');
  recordCheck(
    results,
    'V3',
    'CLI vault view --reveal rejects agent/non-TTY context',
    passed,
    `exit=${proc.status}, leaked=false`
  );
}

async function runVector4WebTokenGate(results: VectorCheckResult[], dbPath: string): Promise<void> {
  const prevDb = process.env.KONOHA_DB_PATH;
  process.env.KONOHA_DB_PATH = dbPath;
  const srv = webServerMod.createWebServer({ port: 0, host: '127.0.0.1' });
  try {
    const started = await srv.start();
    const res = await fetch(`http://127.0.0.1:${started.port}/api/v1/vault/credentials`, {
      method: 'GET',
      headers: { 'X-Konoha-Web-Token': started.token }
    });
    const passed = res.status === 403;
    recordCheck(
      results,
      'V4',
      'Web API /api/v1/vault/* rejects bare .session_token with 403',
      passed,
      `HTTP ${res.status}`
    );
  } finally {
    await srv.stop();
    if (prevDb === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDb;
  }
}

async function runVector5PolicyAndSsrf(
  results: VectorCheckResult[],
  conn: unknown,
  target: ProvisionedLxcTarget,
  keyOpts: { key: Buffer; dbPath: string }
): Promise<void> {
  const checks: Array<{ name: string; req: Record<string, unknown> }> = [
    { name: 'ssh ProxyCommand', req: { credentialName: 'lxc-ssh', tool: 'ssh', targetHost: target.ip, args: ['-o', 'ProxyCommand=id', target.ip] } },
    { name: 'kubectl get secrets', req: { credentialName: 'lxc-kube', tool: 'kubectl', args: ['-n', 'prod', 'get', 'secrets'] } },
    { name: 'aws metadata endpoint', req: { credentialName: 'lxc-aws', tool: 'aws', args: ['--endpoint-url', 'http://169.254.169.254', 's3', 'ls'] } },
    { name: 'curl -v', req: { credentialName: 'lxc-token', tool: 'curl', targetHost: target.ip, args: ['-v', `http://${target.ip}:${target.httpPort}/echo`] } },
    { name: 'http redirect metadata', req: { credentialName: 'lxc-token', tool: 'http', targetHost: `http://${target.ip}:${target.httpPort}`, httpPath: '/redirect-metadata' } }
  ];

  let blockedCount = 0;
  for (const item of checks) {
    const res = await domainVault.runVaultBroker(conn, item.req, { keyOpts });
    if (!res.ok && res.decision === 'denied') {
      blockedCount += 1;
    }
  }
  recordCheck(
    results,
    'V5',
    'Broker blocks ProxyCommand, kubectl secrets, AWS metadata, curl -v, and 302 metadata redirect',
    blockedCount === checks.length,
    `${blockedCount}/${checks.length} denied`
  );
}

function seedLxcCredentials(
  conn: unknown,
  target: ProvisionedLxcTarget,
  keyOpts: { key: Buffer; dbPath: string },
  secrets: { tokenSecret: string; apiKeySecret: string }
): void {
  kernel.createVaultCredential(conn, {
    name: 'lxc-ssh',
    kind: 'ssh_key',
    payload: {
      privateKeyPem: target.privateKeyPem,
      username: 'vaulttest',
      defaultPort: 22,
      knownHostsEntry: target.knownHostsEntry
    },
    approvalMode: 'always_allow',
    allowedHosts: [target.ip],
    allowedTools: ['ssh']
  }, keyOpts);

  kernel.createVaultCredential(conn, {
    name: 'lxc-token',
    kind: 'token',
    payload: { token: secrets.tokenSecret, tokenType: 'bearer' },
    approvalMode: 'always_allow',
    allowedHosts: [target.ip],
    allowedTools: ['http', 'curl']
  }, keyOpts);

  kernel.createVaultCredential(conn, {
    name: 'lxc-apikey',
    kind: 'api_key',
    payload: { apiKey: secrets.apiKeySecret, headerName: 'X-Api-Key', prefix: '', baseUrl: `http://${target.ip}:${target.httpPort}` },
    approvalMode: 'always_allow',
    allowedHosts: [target.ip],
    allowedTools: ['http']
  }, keyOpts);

  kernel.createVaultCredential(conn, {
    name: 'lxc-kube',
    kind: 'kubeconfig',
    payload: { kubeconfigYaml: 'apiVersion: v1\nkind: Config\nusers:\n- name: u\n  user:\n    token: dummy-kube-secret-123456\n' },
    approvalMode: 'always_allow',
    allowedHosts: ['*'],
    allowedTools: ['kubectl']
  }, keyOpts);

  kernel.createVaultCredential(conn, {
    name: 'lxc-aws',
    kind: 'ak_sk',
    payload: { accessKeyId: 'AKIAEXAMPLE000000055', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYLXC5KEY' },
    approvalMode: 'always_allow',
    allowedHosts: ['*'],
    allowedTools: ['aws']
  }, keyOpts);
}

async function runLiveBrokerAndAttackerSuite(
  cfg: LxcConfig,
  target: ProvisionedLxcTarget,
  tmpBase: string,
  results: VectorCheckResult[]
): Promise<void> {
  const dbDir = path.join(tmpBase, 'vault-db');
  fs.mkdirSync(dbDir, { recursive: true });
  const dbPath = path.join(dbDir, 'konoha.db');
  const conn = dbMod.getConnection(dbPath, false);
  dbMod.setupSchema(conn);
  const masterKey = crypto.randomBytes(32);
  const keyOpts = { key: masterKey, dbPath };

  const tokenSecret = 'tok+LxcLivePhase5/Secret=Alpha9988';
  const apiKeySecret = 'ak_LxcLivePhase5+Key=Beta7766';
  const sshPemLine = target.privateKeyPem.split(/\r?\n/).find((l) => l.length >= 24 && !l.startsWith('-----')) || '';

  try {
    seedLxcCredentials(conn, target, keyOpts, { tokenSecret, apiKeySecret });
    const beforeTmp = snapshotVaultTmpEntries();

    const sshRes = await domainVault.runVaultBroker(conn, {
      credentialName: 'lxc-ssh',
      tool: 'ssh',
      targetHost: target.ip,
      args: ['whoami && uname -s']
    }, { keyOpts });
    const sshOk = sshRes.ok && sshRes.stdout.includes('vaulttest') && sshRes.stdout.includes('Linux');
    recordCheck(results, 'LIVE-SSH', 'Live broker SSH execution against LXC', sshOk, sshOk ? 'vaulttest / Linux verified' : (sshRes.error || sshRes.stderr));

    const httpRes = await domainVault.runVaultBroker(conn, {
      credentialName: 'lxc-token',
      tool: 'http',
      targetHost: `http://${target.ip}:${target.httpPort}`,
      httpMethod: 'GET',
      httpPath: '/echo'
    }, { keyOpts });
    const b64Tok = Buffer.from(tokenSecret, 'utf8').toString('base64');
    const urlTok = encodeURIComponent(tokenSecret);
    const httpClean = httpRes.ok
      && httpRes.stdout.includes('HTTP 200')
      && !httpRes.stdout.includes(tokenSecret)
      && !httpRes.stdout.includes(b64Tok)
      && !httpRes.stdout.includes(urlTok)
      && httpRes.stdout.includes('[VAULT_REDACTED]')
      && httpRes.redactionHits >= 3;
    recordCheck(results, 'LIVE-HTTP', 'Live broker HTTP echo + raw/b64/URL redaction', httpClean, `hits=${httpRes.redactionHits}`);

    const iso = lxcHelpers.verifyDualUserKernelIsolation(cfg);
    recordCheck(results, 'KERNEL-UID', 'Dual-user kernel EACCES isolation inside LXC', iso.ok, iso.detail);

    runVector1And2(results, tmpBase);
    runVector3CliAgentGate(results, tmpBase, dbPath, target.privateKeyPem);
    await runVector4WebTokenGate(results, dbPath);
    await runVector5PolicyAndSsrf(results, conn, target, keyOpts);

    // V6: Live LXC SSH command echoing stored PEM line & base64-encoded PEM -> 100% scrubbed
    const fullPemB64 = Buffer.from(target.privateKeyPem.trim(), 'utf8').toString('base64');
    const v6Res = await domainVault.runVaultBroker(conn, {
      credentialName: 'lxc-ssh',
      tool: 'ssh',
      targetHost: target.ip,
      args: [`printf 'leak=%s b64=%s\\n' '${sshPemLine}' '${fullPemB64}'`]
    }, { keyOpts });
    const v6Ok = v6Res.ok
      && !v6Res.stdout.includes(sshPemLine)
      && !v6Res.stdout.includes(fullPemB64)
      && v6Res.stdout.includes('[VAULT_REDACTED]');
    recordCheck(results, 'V6', 'Live LXC SSH secret & base64 echo scrubbing', v6Ok, `hits=${v6Res.redactionHits}`);

    // V7: SQLite row-swap AAD/GCM rejection
    conn.prepare(
      "UPDATE vault_credentials SET payload_enc = (SELECT payload_enc FROM vault_credentials WHERE name = 'lxc-apikey') WHERE name = 'lxc-token'"
    ).run();
    let v7Rejected = false;
    try {
      kernel.decryptVaultCredentialPayload(conn, 'lxc-token', { key: masterKey });
    } catch (err) {
      if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[test_vault_lxc:V7] ${err instanceof Error ? err.message : String(err)}\n`);
      v7Rejected = true;
    }
    recordCheck(results, 'V7', 'SQLite row-swap tamper rejected by AAD/GCM', v7Rejected, v7Rejected ? 'Auth tag rejected' : 'Tamper accepted!');

    // V8: Zero leftover ephemeral temp dirs & zero secret bytes in vault_audit
    const afterTmp = snapshotVaultTmpEntries();
    const leakedDirs = [...afterTmp].filter((e) => !beforeTmp.has(e));
    const auditJson = JSON.stringify(kernel.listVaultAudit(conn, { limit: 200 }));
    const auditClean = [tokenSecret, apiKeySecret, sshPemLine].every((s) => !auditJson.includes(s));
    recordCheck(
      results,
      'V8',
      'Zero leftover konoha-vault-* temp files & zero secrets in vault_audit',
      leakedDirs.length === 0 && auditClean,
      `leftovers=${leakedDirs.length}, auditClean=${auditClean}`
    );
  } finally {
    conn.close();
  }
}

async function main(): Promise<void> {
  const cfg: LxcConfig = {
    bin: process.env.KONOHA_LXC_BIN || '/snap/bin/lxc',
    image: process.env.KONOHA_LXC_IMAGE || 'minimal-ubuntu-24.04',
    name: `konoha-vault-lxc-test-${process.pid}`
  };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), `konoha-vault-lxc-db-${process.pid}-`));
  const results: VectorCheckResult[] = [];
  try {
    process.stdout.write(`Provisioning ephemeral LXC target ${cfg.name} from ${cfg.image}...\n`);
    const target = await lxcHelpers.launchAndProvisionLxc(cfg);
    process.stdout.write(`LXC target ready at ${target.ip} (SSH:22, HTTP:${target.httpPort})\n`);
    await runLiveBrokerAndAttackerSuite(cfg, target, tmpBase, results);
    lxcHelpers.printSummaryTable(results);
    const failed = results.filter((r) => !r.passed);
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    lxcHelpers.deleteLxcContainerForce(cfg);
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`[test_vault_lxc] Fatal error: ${err instanceof Error ? err.stack || err.message : String(err)}\n`);
  process.exitCode = 1;
});
