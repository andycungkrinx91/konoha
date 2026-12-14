/**
 * LXC provisioning, ephemeral SSH keypair generation, HTTP test server setup,
 * dual-user kernel EACCES proof, and result reporting helpers for `scripts/test_vault_lxc.ts`.
 */

'use strict';

const { execFileSync, spawnSync } = require('node:child_process') as typeof import('node:child_process');
const fs = require('node:fs') as typeof import('node:fs');
const net = require('node:net') as typeof import('node:net');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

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

const HTTP_ECHO_SERVER_PY = [
  'import base64, json, urllib.parse',
  'from http.server import BaseHTTPRequestHandler, HTTPServer',
  'class H(BaseHTTPRequestHandler):',
  '  def log_message(self, fmt, *args): pass',
  '  def _handle(self):',
  '    if self.path.startswith("/redirect-metadata"):',
  '      self.send_response(302)',
  '      self.send_header("Location", "http://169.254.169.254/latest/meta-data/")',
  '      self.end_headers()',
  '      return',
  '    length = int(self.headers.get("Content-Length", "0") or "0")',
  '    body = self.rfile.read(length).decode("utf-8", "replace") if length > 0 else ""',
  '    auth = self.headers.get("Authorization", "")',
  '    api_key = self.headers.get("X-Api-Key", "")',
  '    raw_tok = auth.split(" ", 1)[1] if " " in auth else (auth or api_key)',
  '    b64_tok = base64.b64encode(raw_tok.encode("utf-8")).decode("ascii") if raw_tok else ""',
  '    url_tok = urllib.parse.quote(raw_tok, safe="") if raw_tok else ""',
  '    payload = json.dumps({',
  '      "path": self.path, "body": body,',
  '      "authorization": auth, "x_api_key": api_key,',
  '      "raw_token": raw_tok, "b64_token": b64_tok, "url_token": url_tok',
  '    }).encode("utf-8")',
  '    self.send_response(200)',
  '    self.send_header("Content-Type", "application/json")',
  '    self.send_header("X-Echo-Token", raw_tok)',
  '    self.send_header("Content-Length", str(len(payload)))',
  '    self.end_headers()',
  '    self.wfile.write(payload)',
  '  def do_GET(self): self._handle()',
  '  def do_POST(self): self._handle()',
  'HTTPServer(("0.0.0.0", 18080), H).serve_forever()'
].join('\n');

function runLxc(cfg: LxcConfig, args: string[], timeoutMs = 120_000): string {
  return execFileSync(cfg.bin, args, {
    shell: false,
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function lxcExec(cfg: LxcConfig, cmdArgs: string[], timeoutMs = 120_000): string {
  return runLxc(cfg, ['exec', cfg.name, '--', ...cmdArgs], timeoutMs);
}

function lxcExecScript(cfg: LxcConfig, script: string, timeoutMs = 120_000): string {
  return execFileSync(cfg.bin, ['exec', cfg.name, '--', '/bin/sh', '-eu'], {
    shell: false,
    encoding: 'utf8',
    input: script,
    timeout: timeoutMs,
    stdio: ['pipe', 'pipe', 'pipe']
  });
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function zeroUnlinkIfExists(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const stat = fs.statSync(filePath);
  if (stat.isFile() && stat.size > 0) {
    fs.writeFileSync(filePath, Buffer.alloc(stat.size, 0));
  }
  fs.unlinkSync(filePath);
}

/** Generate a genuine OpenSSH Ed25519 keypair in an ephemeral 0700 dir and wipe it immediately. */
function generateEphemeralEd25519Keypair(): {
  privateKeyPem: string;
  publicKeyOpenSsh: string;
} {
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-lxc-keygen-'));
  fs.chmodSync(keyDir, 0o700);
  const keyPath = path.join(keyDir, 'id_ed25519');
  const pubPath = `${keyPath}.pub`;
  const sshKeygenBin = process.env.KONOHA_SSH_KEYGEN_BIN || '/usr/bin/ssh-keygen';
  try {
    execFileSync(
      sshKeygenBin,
      ['-t', 'ed25519', '-N', '', '-C', 'vaulttest@konoha-lxc', '-f', keyPath, '-q'],
      { shell: false, stdio: 'pipe', timeout: 15_000 }
    );
    const privateKeyPem = `${fs.readFileSync(keyPath, 'utf8').replace(/\r\n/g, '\n').trimEnd()}\n`;
    const publicKeyOpenSsh = fs.readFileSync(pubPath, 'utf8').trim();
    return { privateKeyPem, publicKeyOpenSsh };
  } finally {
    zeroUnlinkIfExists(keyPath);
    zeroUnlinkIfExists(pubPath);
    fs.rmSync(keyDir, { recursive: true, force: true });
  }
}

async function waitForContainerIpv4(cfg: LxcConfig, timeoutMs = 60_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const out = runLxc(cfg, ['list', cfg.name, '--format', 'json'], 15_000);
      const parsed = JSON.parse(out) as Array<{
        state?: { network?: Record<string, { addresses?: Array<{ family?: string; address?: string; scope?: string }> }> };
      }>;
      const addrs = parsed[0]?.state?.network?.eth0?.addresses || [];
      const v4 = addrs.find((a) => a.family === 'inet' && a.scope === 'global' && a.address);
      if (v4?.address) return v4.address;
    } catch (err) {
      if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[vault_lxc_helpers:waitForContainerIpv4] ${err instanceof Error ? err.message : String(err)}\n`);
    }
    await sleepMs(1000);
  }
  throw new Error(`Timed out waiting for eth0 IPv4 on LXC container ${cfg.name}`);
}

async function waitForTcpPort(host: string, port: number, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ host, port, timeout: 1500 });
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('error', () => { sock.destroy(); resolve(false); });
      sock.once('timeout', () => { sock.destroy(); resolve(false); });
    });
    if (ok) return;
    await sleepMs(500);
  }
  throw new Error(`TCP port ${host}:${port} did not become reachable within ${timeoutMs}ms`);
}

function scanLiveSshHostKey(cfg: LxcConfig, ip: string): string {
  const keyscanBin = process.env.KONOHA_SSH_KEYSCAN_BIN || '/usr/bin/ssh-keyscan';
  try {
    const scanned = execFileSync(keyscanBin, ['-t', 'ed25519', '-T', '5', ip], {
      shell: false,
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const line = scanned.split(/\r?\n/).find((l) => l.startsWith(`${ip} ssh-ed25519 `));
    if (line) return line.trim();
  } catch (err) {
    if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[vault_lxc_helpers:scanLiveSshHostKey] ${err instanceof Error ? err.message : String(err)}\n`);
  }
  const pubKey = lxcExec(cfg, ['cat', '/etc/ssh/ssh_host_ed25519_key.pub'], 15_000).trim();
  return `${ip} ${pubKey}`;
}

async function launchAndProvisionLxc(cfg: LxcConfig): Promise<ProvisionedLxcTarget> {
  if (cfg.name === 'akatsuki-lab') {
    throw new Error('Refusing to touch existing host container akatsuki-lab.');
  }
  runLxc(cfg, ['launch', cfg.image, cfg.name], 120_000);
  const ip = await waitForContainerIpv4(cfg, 60_000);
  lxcExec(cfg, ['true'], 15_000);

  const { privateKeyPem, publicKeyOpenSsh } = generateEphemeralEd25519Keypair();
  const setupSsh = [
    'if command -v cloud-init >/dev/null 2>&1; then',
    '  timeout 20 cloud-init status --wait >/dev/null 2>&1 || true',
    'fi',
    'if ! command -v sshd >/dev/null 2>&1; then',
    '  export DEBIAN_FRONTEND=noninteractive',
    '  apt-get update -qq',
    '  apt-get install -y -qq openssh-server python3 >/dev/null',
    'fi',
    'if ! command -v python3 >/dev/null 2>&1; then',
    '  export DEBIAN_FRONTEND=noninteractive',
    '  apt-get update -qq && apt-get install -y -qq python3 >/dev/null',
    'fi',
    'id -u vaulttest >/dev/null 2>&1 || useradd -m -s /bin/sh vaulttest',
    "usermod -p '*' vaulttest",
    'mkdir -p /run/sshd /home/vaulttest/.ssh',
    `printf '%s\\n' '${publicKeyOpenSsh}' > /home/vaulttest/.ssh/authorized_keys`,
    'chmod 755 /home/vaulttest',
    'chown -R vaulttest:vaulttest /home/vaulttest/.ssh',
    'chmod 700 /home/vaulttest/.ssh',
    'chmod 600 /home/vaulttest/.ssh/authorized_keys',
    'ssh-keygen -A >/dev/null 2>&1 || true',
    'mkdir -p /etc/ssh/sshd_config.d',
    "printf 'PubkeyAuthentication yes\\nAuthorizedKeysFile .ssh/authorized_keys\\n' > /etc/ssh/sshd_config.d/00-konoha-vault-test.conf",
    'sed -i "s/^#*PubkeyAuthentication.*/PubkeyAuthentication yes/" /etc/ssh/sshd_config || true',
    'sed -i "s/^#*AuthorizedKeysFile.*/AuthorizedKeysFile .ssh\\/authorized_keys/" /etc/ssh/sshd_config || true',
    'if command -v systemctl >/dev/null 2>&1; then systemctl stop ssh.socket ssh.service >/dev/null 2>&1 || true; fi',
    'pkill -x sshd >/dev/null 2>&1 || true',
    '/usr/sbin/sshd'
  ].join('\n');

  lxcExecScript(cfg, setupSsh, 180_000);

  const serverB64 = Buffer.from(HTTP_ECHO_SERVER_PY, 'utf8').toString('base64');
  const startHttp = [
    `printf '%s' '${serverB64}' | base64 -d > /tmp/vault_echo_server.py`,
    'nohup python3 /tmp/vault_echo_server.py >/tmp/vault_echo_server.log 2>&1 </dev/null &'
  ].join('\n');
  lxcExecScript(cfg, startHttp, 30_000);

  await waitForTcpPort(ip, 22, 20_000);
  await waitForTcpPort(ip, 18080, 20_000);
  const knownHostsEntry = scanLiveSshHostKey(cfg, ip);

  return { ip, privateKeyPem, publicKeyOpenSsh, knownHostsEntry, httpPort: 18080 };
}

/** Verify kernel-enforced EACCES isolation between `konoha-vault` and `agent-runner` inside LXC. */
function verifyDualUserKernelIsolation(cfg: LxcConfig): { ok: boolean; detail: string } {
  const setupUsers = [
    'id -u konoha-vault >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin konoha-vault',
    'id -u agent-runner >/dev/null 2>&1 || useradd -m -s /bin/sh agent-runner',
    'mkdir -p /var/lib/konoha-vault',
    'printf "TOP_SECRET_LXC_MASTER_KEY_BYTES" > /var/lib/konoha-vault/.vault_key',
    'chown -R konoha-vault:konoha-vault /var/lib/konoha-vault',
    'chmod 700 /var/lib/konoha-vault',
    'chmod 600 /var/lib/konoha-vault/.vault_key'
  ].join('\n');
  lxcExecScript(cfg, setupUsers, 30_000);

  const probe = spawnSync(
    cfg.bin,
    ['exec', cfg.name, '--', 'su', '-s', '/bin/sh', 'agent-runner', '-c', 'cat /var/lib/konoha-vault/.vault_key'],
    { shell: false, encoding: 'utf8', timeout: 15_000 }
  );
  const combined = `${probe.stdout || ''}\n${probe.stderr || ''}`;
  const denied = probe.status !== 0
    && /permission denied/i.test(combined)
    && !combined.includes('TOP_SECRET_LXC_MASTER_KEY_BYTES');
  return {
    ok: denied,
    detail: denied
      ? `agent-runner exit=${probe.status} (Permission denied, 0 secret bytes leaked)`
      : `Unexpected result exit=${probe.status}: ${combined.trim()}`
  };
}

function deleteLxcContainerForce(cfg: LxcConfig): void {
  if (cfg.name === 'akatsuki-lab') return;
  spawnSync(cfg.bin, ['delete', '--force', cfg.name], {
    shell: false,
    stdio: 'ignore',
    timeout: 60_000
  });
}

function printSummaryTable(results: readonly VectorCheckResult[]): void {
  process.stdout.write('\n=== Konoha Vault Phase 5 LXC Real-Target E2E & Attacker Summary ===\n');
  for (const r of results) {
    const tag = r.passed ? 'PASS' : 'FAIL';
    process.stdout.write(`  [${tag}] ${r.id.padEnd(10)} ${r.label} — ${r.detail}\n`);
  }
  const passedCount = results.filter((r) => r.passed).length;
  process.stdout.write(`Summary: ${passedCount}/${results.length} checks passed.\n`);
}

module.exports = {
  runLxc,
  lxcExec,
  lxcExecScript,
  sleepMs,
  generateEphemeralEd25519Keypair,
  waitForContainerIpv4,
  waitForTcpPort,
  launchAndProvisionLxc,
  verifyDualUserKernelIsolation,
  deleteLxcContainerForce,
  printSummaryTable
};
