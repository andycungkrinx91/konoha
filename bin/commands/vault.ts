/**
 * Human-only CLI for the Konoha Zero-Leakage Credential Vault (`konoha vault`).
 *
 * Security invariants:
 *   - Hard-rejects secret CLI argv flags (--secret, --password, --token, --api-key, --private-key, --key, -p).
 *   - `view --reveal` enforces a strict 7-gate anti-exfiltration lock (TTY, no --json, no CI env,
 *     no agent/harness env, no active Konoha workflow session, explicit alias re-type, and
 *     passphrase re-verification in passphrase mode with buffer zeroing).
 */

'use strict';

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  VaultApprovalMode,
  VaultCredentialKind,
  VaultSecretPayload
} from '@konoha/contracts';
import { zeroBuffer, zeroBuffers } from '@konoha/primitives';
import {
  applyVaultSchema,
  createVaultCredential,
  dbFacade,
  decryptVaultCredentialPayload,
  deleteVaultCredential,
  expandUser,
  getKeyFilePath,
  getPassphraseVerifierPath,
  getVaultCredentialMeta,
  getVaultKeyStatus,
  getVaultStoreCounts,
  initializePassphraseMode,
  listVaultAudit,
  listVaultCredentialsMeta,
  listVaultPolicies,
  lockVault,
  recordVaultAudit,
  rekeyVaultCredentials,
  resolveVaultMasterKey,
  rotateVaultCredentialSecret,
  unlockVaultWithPassphrase,
  updateVaultCredentialMetaAndPolicy,
  upsertVaultPolicy
} from '@konoha/kernel';
import { resolveLatestActiveTaskDir } from '@konoha/domain';
import { http as httpAdapters } from '@konoha/adapters';
import { runVaultTui } from './vault_tui';
import { handleCliRun } from './vault_run';

const format = require('../lib/format') as {
  C: Record<string, string>;
  log: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
  success: (msg: string) => void;
};
const promptLib = require('../lib/prompt') as {
  askQuestion: (q: string) => Promise<string>;
  askSecretMasked: (q: string) => Promise<string>;
  confirmPrompt: (q: string, defaultVal?: boolean) => Promise<boolean>;
};

const VALID_KINDS = new Set<VaultCredentialKind>([
  'ak_sk', 'ssh_key', 'token', 'api_key', 'username_password', 'kubeconfig', 'secret'
]);

const FORBIDDEN_SECRET_FLAGS = [
  '--secret', '--password', '--passphrase', '--token', '--api-key',
  '--private-key', '--key', '--secret-key', '--value', '-p'
];

const CI_BLOCK_ENV_VARS = ['CI', 'KONOHA_NON_INTERACTIVE'];
const AGENT_BLOCK_ENV_VARS = [
  'KONOHA_MANAGED_CONTEXT', 'KONOHA_IS_CHILD_WORKER', 'KONOHA_TASK_ID',
  'KONOHA_ACTIVE_SESSION', 'KONOHA_AGENT', 'KONOHA_CLIENT', 'ACTIVE_CLIENT',
  'CLAUDECODE', 'CODEX_SANDBOX'
];

function failCli(message: string): never {
  format.error(message);
  process.exitCode = 1;
  throw new Error(message);
}

function getFlagValue(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function splitCsv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function assertNoSecretCliFlags(args: string[]): void {
  for (const token of args) {
    const lowered = token.toLowerCase();
    if (token.startsWith('-p') && token.length > 2 && !token.startsWith('--')) {
      failCli(
        'SECURITY BLOCK: Passing secrets via CLI flag "-p" is forbidden because argv leaks into shell history and ps. ' +
        'Enter secrets via the interactive masked TTY prompt or pipe JSON with --stdin.'
      );
    }
    for (const forbidden of FORBIDDEN_SECRET_FLAGS) {
      if (lowered === forbidden || lowered.startsWith(`${forbidden}=`)) {
        failCli(
          `SECURITY BLOCK: Passing secrets via CLI flag "${forbidden}" is forbidden because argv leaks into shell history and ps. ` +
          'Enter secrets via the interactive masked TTY prompt or pipe JSON with --stdin.'
        );
      }
    }
  }
}

async function readStdinAll(): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (c: Buffer | string) => {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8'));
    });
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', (err: Error) => reject(err));
    process.stdin.resume();
  });
}

async function promptSecretPayload(kind: VaultCredentialKind): Promise<VaultSecretPayload> {
  if (kind === 'ak_sk') {
    const accessKeyId = (await promptLib.askQuestion('  Access Key ID: ')).trim();
    const secretAccessKey = await promptLib.askSecretMasked('  Secret Access Key: ');
    const region = (await promptLib.askQuestion('  Region (optional, e.g. us-east-1): ')).trim();
    return { accessKeyId, secretAccessKey, ...(region ? { region } : {}) };
  }
  if (kind === 'ssh_key') {
    const username = (await promptLib.askQuestion('  SSH Username: ')).trim();
    const keyPath = (await promptLib.askQuestion('  Path to PEM private key file (will be read & encrypted): ')).trim();
    const privateKeyPem = fs.readFileSync(path.resolve(expandUser(keyPath)), 'utf8');
    const passphrase = await promptLib.askSecretMasked('  Key passphrase (leave empty if none): ');
    return { username, privateKeyPem, ...(passphrase ? { passphrase } : {}) };
  }
  if (kind === 'token') {
    const token = await promptLib.askSecretMasked('  Bearer / PAT Token: ');
    const tokenType = (await promptLib.askQuestion('  Token type [bearer|pat|oauth] (default bearer): ')).trim() || 'bearer';
    return { token, tokenType: tokenType as 'bearer' | 'pat' | 'oauth' };
  }
  if (kind === 'api_key') {
    const apiKey = await promptLib.askSecretMasked('  API Key: ');
    const headerName = (await promptLib.askQuestion('  Header name (default Authorization): ')).trim();
    const baseUrl = (await promptLib.askQuestion('  Base URL (optional): ')).trim();
    return { apiKey, ...(headerName ? { headerName } : {}), ...(baseUrl ? { baseUrl } : {}) };
  }
  if (kind === 'username_password') {
    const username = (await promptLib.askQuestion('  Username: ')).trim();
    const password = await promptLib.askSecretMasked('  Password: ');
    const service = (await promptLib.askQuestion('  Service (optional): ')).trim();
    return { username, password, ...(service ? { service } : {}) };
  }
  if (kind === 'kubeconfig') {
    const kubePath = (await promptLib.askQuestion('  Path to kubeconfig YAML file: ')).trim();
    const kubeconfigYaml = fs.readFileSync(path.resolve(expandUser(kubePath)), 'utf8');
    return { kubeconfigYaml };
  }
  const value = await promptLib.askSecretMasked('  Secret value: ');
  const envVarName = (await promptLib.askQuestion('  Env var name (optional): ')).trim();
  return { value, ...(envVarName ? { envVarName } : {}) };
}

function printVaultHelp(): void {
  format.log([
    'Usage: konoha vault <subcommand> [options]',
    '',
    'Subcommands (human operator CLI):',
    '  (no args on TTY)  Launch interactive Vault TUI',
    '  list              List stored credential metadata [--kind <k>] [--host <h>] [--json]',
    '  run <name>        Execute brokered tool/HTTP call (--tool <t> [--target <h>] [-- <args...>])',
    '  add <name>        Add credential (--kind <k> [--hosts a,b] [--tools t1,t2] [--approval policy] [--stdin])',
    '  view <name>       Show credential metadata & policies [--reveal] [--json]',
    '  delete <name>     Delete credential & policies [--yes]',
    '  import            Import from existing file (--from ssh|kubeconfig|aws <path> --name <alias>)',
    '  rotate <name>     Rotate encrypted secret payload [--stdin]',
    '  rekey             Re-encrypt all credentials with a fresh master key or passphrase',
    '  unlock            Unlock passphrase-mode vault into RAM [--ttl-min <n>] [--init]',
    '  lock              Zero RAM master key and lock vault immediately',
    '  policy set <name> Update hosts/tools/approval or add command rule',
    '  audit             List redacted vault audit log [--limit 50] [--cred <name>] [--json]',
    '  doctor            Inspect vault security posture and file permissions [--json]'
  ].join('\n'));
}

function handleCliList(args: string[]): void {
  const kind = getFlagValue(args, '--kind');
  const host = getFlagValue(args, '--host');
  if (kind && !VALID_KINDS.has(kind as VaultCredentialKind)) {
    failCli(`Invalid --kind "${kind}".`);
  }
  const filter: { kind?: VaultCredentialKind; host?: string } = {};
  if (kind) filter.kind = kind as VaultCredentialKind;
  if (host) filter.host = host;
  const creds = listVaultCredentialsMeta(null, filter);
  const status = getVaultKeyStatus();
  if (hasFlag(args, '--json')) {
    process.stdout.write(`${JSON.stringify({ ok: true, locked: status.locked, mode: status.mode, credentials: creds }, null, 2)}\n`);
    return;
  }
  if (creds.length === 0) {
    format.log('No credentials stored in vault.');
    return;
  }
  for (const c of creds) {
    format.log(`${c.name}  [${c.kind}]  approval=${c.approvalMode}  tools=${c.allowedTools.join(',') || '*'}  hosts=${c.allowedHosts.join(',') || '*'}`);
  }
}

async function handleCliAdd(args: string[]): Promise<void> {
  assertNoSecretCliFlags(args);
  const name = args[0] && !args[0].startsWith('-') ? args[0] : (await promptLib.askQuestion('  Credential alias: ')).trim();
  const rawKind = getFlagValue(args, '--kind') || (await promptLib.askQuestion('  Kind [ak_sk|ssh_key|token|api_key|username_password|kubeconfig|secret]: ')).trim();
  if (!VALID_KINDS.has(rawKind as VaultCredentialKind)) {
    failCli(`Invalid credential kind "${rawKind}".`);
  }
  const kind = rawKind as VaultCredentialKind;
  let payload: VaultSecretPayload;
  let description = getFlagValue(args, '--description') || '';
  let allowedHosts = splitCsv(getFlagValue(args, '--hosts'));
  let allowedTools = splitCsv(getFlagValue(args, '--tools'));
  let approvalMode = (getFlagValue(args, '--approval') || 'policy') as VaultApprovalMode;

  if (hasFlag(args, '--stdin')) {
    const stdinText = (await readStdinAll()).trim();
    if (!stdinText) failCli('No JSON payload received on stdin.');
    const parsed = JSON.parse(stdinText) as Record<string, unknown>;
    payload = (parsed.payload && typeof parsed.payload === 'object' ? parsed.payload : parsed) as VaultSecretPayload;
    if (!description && typeof parsed.description === 'string') description = parsed.description;
    if (allowedHosts.length === 0 && Array.isArray(parsed.allowedHosts)) allowedHosts = parsed.allowedHosts.map(String);
    if (allowedTools.length === 0 && Array.isArray(parsed.allowedTools)) allowedTools = parsed.allowedTools.map(String);
    if (typeof parsed.approvalMode === 'string') approvalMode = parsed.approvalMode as VaultApprovalMode;
  } else {
    payload = await promptSecretPayload(kind);
  }

  const meta = createVaultCredential(null, {
    name,
    kind,
    description,
    payload,
    approvalMode,
    allowedHosts,
    allowedTools
  });
  if (hasFlag(args, '--json')) {
    process.stdout.write(`${JSON.stringify({ ok: true, credential: meta }, null, 2)}\n`);
    return;
  }
  format.success(`Stored encrypted credential "${meta.name}" (${meta.kind}, v${meta.keyVersion}).`);
}

function assertHumanOperatorContext(subcommand: string): void {
  for (const key of AGENT_BLOCK_ENV_VARS) {
    if (process.env[key]) {
      const msg = `VAULT_CLI_DENIED: "konoha vault ${subcommand}" is refused inside AI agent/harness environment (${key}).`;
      recordVaultAudit(null, {
        credentialName: '',
        kind: '',
        toolName: `cli_${subcommand}`,
        commandSummary: `konoha vault ${subcommand}`,
        actorClient: 'cli',
        actorAgent: process.env.KONOHA_AGENT || 'unknown',
        decision: 'denied',
        errorSummary: msg
      });
      failCli(msg);
    }
  }
  const activeTaskDir = resolveLatestActiveTaskDir({ projectPath: process.cwd() });
  if (activeTaskDir) {
    const msg = `VAULT_CLI_DENIED: "konoha vault ${subcommand}" is refused while an active Konoha workflow session exists for this workspace.`;
    recordVaultAudit(null, {
      credentialName: '',
      kind: '',
      toolName: `cli_${subcommand}`,
      commandSummary: `konoha vault ${subcommand}`,
      actorClient: 'cli',
      actorAgent: process.env.KONOHA_AGENT || 'unknown',
      decision: 'denied',
      errorSummary: msg
    });
    failCli(msg);
  }
}

function checkRevealEnvAndSessionGates(isJson: boolean): string | null {
  if (!process.stdin?.isTTY || !process.stdout?.isTTY) {
    return 'VAULT_REVEAL_DENIED (Gate 1): --reveal requires an interactive TTY on both stdin and stdout.';
  }
  if (isJson) {
    return 'VAULT_REVEAL_DENIED (Gate 2): --reveal cannot be combined with --json.';
  }
  for (const key of CI_BLOCK_ENV_VARS) {
    const val = process.env[key];
    if (val && val !== '0' && val.toLowerCase() !== 'false') {
      return `VAULT_REVEAL_DENIED (Gate 3): Refused under non-interactive/CI environment variable ${key}.`;
    }
  }
  for (const key of AGENT_BLOCK_ENV_VARS) {
    if (process.env[key]) {
      return `VAULT_REVEAL_DENIED (Gate 4): Refused inside AI agent/harness environment (${key}).`;
    }
  }
  const activeTaskDir = resolveLatestActiveTaskDir({ projectPath: process.cwd() });
  if (activeTaskDir) {
    return 'VAULT_REVEAL_DENIED (Gate 5): Refused while an active Konoha workflow session exists for this workspace.';
  }
  return null;
}

async function handleCliView(args: string[]): Promise<void> {
  const name = args[0] && !args[0].startsWith('-') ? args[0] : '';
  if (!name) failCli('Usage: konoha vault view <name> [--reveal] [--json]');
  const wantReveal = hasFlag(args, '--reveal');
  const wantJson = hasFlag(args, '--json');

  if (wantReveal) {
    const gateError = checkRevealEnvAndSessionGates(wantJson);
    if (gateError) {
      recordVaultAudit(null, {
        credentialName: name,
        kind: '',
        toolName: 'cli_view_reveal',
        commandSummary: `konoha vault view ${name} --reveal`,
        actorClient: 'cli',
        actorAgent: process.env.KONOHA_AGENT || 'unknown',
        decision: 'denied',
        errorSummary: gateError
      });
      failCli(gateError);
    }
  }

  const meta = getVaultCredentialMeta(null, name);
  if (!meta) failCli(`VAULT_NOT_FOUND: credential "${name}" does not exist.`);
  const policies = listVaultPolicies(null, meta.name);

  if (!wantReveal) {
    if (wantJson) {
      process.stdout.write(`${JSON.stringify({ ok: true, credential: meta, policies }, null, 2)}\n`);
      return;
    }
    format.log(`Alias: ${meta.name} (${meta.kind}, key v${meta.keyVersion})`);
    format.log(`Description: ${meta.description || '-'}`);
    format.log(`Approval: ${meta.approvalMode} | Tools: ${meta.allowedTools.join(', ') || '*'} | Hosts: ${meta.allowedHosts.join(', ') || '*'}`);
    format.log(`Metadata: ${JSON.stringify(meta.metadata)}`);
    format.log(`Last Used: ${meta.lastUsedAt || 'never'} | Expires: ${meta.expiresAt || 'never'} | Policies: ${policies.length}`);
    return;
  }

  const typed = (await promptLib.askQuestion(`Type the credential alias "${meta.name}" to reveal: `)).trim();
  if (typed !== meta.name) {
    recordVaultAudit(null, {
      credentialName: meta.name,
      kind: meta.kind,
      toolName: 'cli_view_reveal',
      commandSummary: `konoha vault view ${meta.name} --reveal`,
      actorClient: 'cli',
      actorAgent: 'human',
      decision: 'denied',
      errorSummary: 'VAULT_REVEAL_DENIED (Gate 6): Alias confirmation did not match.'
    });
    failCli('VAULT_REVEAL_DENIED (Gate 6): Alias confirmation did not match.');
  }
  const status = getVaultKeyStatus();
  if (status.mode === 'passphrase') {
    const pass = await promptLib.askSecretMasked('Re-enter vault master passphrase to confirm reveal: ');
    unlockVaultWithPassphrase(pass);
  }
  const decrypted = decryptVaultCredentialPayload(null, meta.name);
  const serialized = Buffer.from(JSON.stringify(decrypted.payload, null, 2), 'utf8');
  try {
    process.stdout.write(`${serialized.toString('utf8')}\n`);
    recordVaultAudit(null, {
      credentialName: meta.name,
      kind: meta.kind,
      toolName: 'cli_view_reveal',
      commandSummary: `konoha vault view ${meta.name} --reveal`,
      actorClient: 'cli',
      actorAgent: 'human',
      decision: 'allowed'
    });
  } finally {
    zeroBuffer(serialized);
  }
}

async function handleCliDelete(args: string[]): Promise<void> {
  const name = args[0] && !args[0].startsWith('-') ? args[0] : '';
  if (!name) failCli('Usage: konoha vault delete <name> [--yes]');
  const existing = getVaultCredentialMeta(null, name);
  if (!existing) failCli(`VAULT_NOT_FOUND: credential "${name}" does not exist.`);
  if (!hasFlag(args, '--yes')) {
    const ok = await promptLib.confirmPrompt(`Delete credential "${existing.name}" and its policies?`, false);
    if (!ok) {
      format.warn('Deletion cancelled.');
      return;
    }
  }
  deleteVaultCredential(null, existing.name);
  recordVaultAudit(null, {
    credentialName: existing.name,
    kind: existing.kind,
    toolName: 'cli_delete',
    commandSummary: `konoha vault delete ${existing.name}`,
    actorClient: 'cli',
    actorAgent: 'human',
    decision: 'allowed'
  });
  format.success(`Deleted credential "${existing.name}".`);
}

function handleCliImport(args: string[]): void {
  assertNoSecretCliFlags(args);
  const source = getFlagValue(args, '--from') || '';
  const name = getFlagValue(args, '--name') || '';
  const filePath = args.find((a, idx) => {
    if (a.startsWith('-')) return false;
    const prev = idx > 0 ? args[idx - 1] : '';
    return !['--from', '--name', '--username', '--profile', '--region', '--hosts', '--tools', '--approval', '--description'].includes(prev);
  }) || '';
  if (!source || !name || !filePath) {
    failCli('Usage: konoha vault import --from ssh|kubeconfig|aws <path> --name <alias>');
  }
  const expanded = path.resolve(expandUser(filePath));
  if (!fs.existsSync(expanded)) failCli(`Import file not found: ${filePath}`);
  const rawContent = fs.readFileSync(expanded, 'utf8');
  const parsed = httpAdapters.web.controllers.vaultController.parseVaultImportPayload(source, rawContent, {
    username: getFlagValue(args, '--username'),
    profile: getFlagValue(args, '--profile'),
    region: getFlagValue(args, '--region')
  });
  const meta = createVaultCredential(null, {
    name,
    kind: parsed.kind,
    description: getFlagValue(args, '--description') || `Imported from ${source}`,
    payload: parsed.payload,
    approvalMode: (getFlagValue(args, '--approval') || 'policy') as VaultApprovalMode,
    allowedHosts: splitCsv(getFlagValue(args, '--hosts')),
    allowedTools: splitCsv(getFlagValue(args, '--tools')).length > 0
      ? splitCsv(getFlagValue(args, '--tools'))
      : parsed.defaultTools
  });
  format.success(`Imported "${meta.name}" (${meta.kind}) into encrypted vault.`);
}

async function handleCliRotate(args: string[]): Promise<void> {
  assertNoSecretCliFlags(args);
  const name = args[0] && !args[0].startsWith('-') ? args[0] : '';
  if (!name) failCli('Usage: konoha vault rotate <name> [--stdin]');
  const existing = getVaultCredentialMeta(null, name);
  if (!existing) failCli(`VAULT_NOT_FOUND: credential "${name}" does not exist.`);
  let newPayload: VaultSecretPayload;
  if (hasFlag(args, '--stdin')) {
    const raw = (await readStdinAll()).trim();
    if (!raw) failCli('No JSON payload received on stdin.');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    newPayload = (parsed.payload && typeof parsed.payload === 'object' ? parsed.payload : parsed) as VaultSecretPayload;
  } else {
    newPayload = await promptSecretPayload(existing.kind);
  }
  const updated = rotateVaultCredentialSecret(null, existing.name, newPayload);
  format.success(`Rotated "${updated.name}" to key version v${updated.keyVersion}.`);
}

async function handleCliRekey(): Promise<void> {
  if (process.env.KONOHA_MASTER_KEY && process.env.KONOHA_MASTER_KEY.trim().length > 0) {
    failCli('VAULT_REKEY_FORBIDDEN: Cannot rekey vault while KONOHA_MASTER_KEY is set; environment owns the master key.');
  }
  const status = getVaultKeyStatus();
  const oldKey = resolveVaultMasterKey();
  let newKey: Buffer | null = null;
  try {
    if (status.mode === 'passphrase') {
      const nextPass = await promptLib.askSecretMasked('Enter new vault master passphrase: ');
      const confirmPass = await promptLib.askSecretMasked('Confirm new vault master passphrase: ');
      if (!nextPass) failCli('Vault passphrase must be a non-empty string.');
      if (nextPass !== confirmPass) failCli('Passphrases do not match.');
      const { rekeyedCount } = rekeyVaultCredentials(null, oldKey, null, {
        mode: 'passphrase',
        newPassphrase: nextPass
      });
      format.success(`Atomically rekeyed ${rekeyedCount} credential(s).`);
      return;
    }
    newKey = crypto.randomBytes(32);
    const { rekeyedCount } = rekeyVaultCredentials(null, oldKey, newKey, {
      mode: status.mode
    });
    format.success(`Atomically rekeyed ${rekeyedCount} credential(s).`);
  } finally {
    zeroBuffers(oldKey, newKey);
  }
}

async function handleCliUnlock(args: string[]): Promise<void> {
  assertNoSecretCliFlags(args);
  const ttlMinRaw = getFlagValue(args, '--ttl-min');
  const ttlMs = ttlMinRaw !== undefined ? Number(ttlMinRaw) * 60_000 : undefined;
  if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
    failCli('Invalid --ttl-min value: must be a positive number.');
  }
  const passphrase = await promptLib.askSecretMasked('Enter vault master passphrase: ');
  try {
    const status = hasFlag(args, '--init') || !getVaultKeyStatus().initialized
      ? initializePassphraseMode(passphrase, { ttlMs })
      : unlockVaultWithPassphrase(passphrase, { ttlMs });
    format.success(`Vault unlocked (mode=${status.mode}, expires=${status.lockExpiresAt || 'n/a'}).`);
  } catch (err) {
    failCli(err instanceof Error ? err.message : String(err));
  }
}

function handleCliPolicy(args: string[]): void {
  if (args[0] !== 'set' || !args[1]) {
    failCli('Usage: konoha vault policy set <name> [--hosts a,b] [--tools ssh,scp] [--approval always_allow|policy|always_ask]');
  }
  const name = args[1];
  const hostsRaw = getFlagValue(args, '--hosts');
  const toolsRaw = getFlagValue(args, '--tools');
  const approvalRaw = getFlagValue(args, '--approval');
  const updated = updateVaultCredentialMetaAndPolicy(null, name, {
    ...(hostsRaw !== undefined ? { allowedHosts: splitCsv(hostsRaw) } : {}),
    ...(toolsRaw !== undefined ? { allowedTools: splitCsv(toolsRaw) } : {}),
    ...(approvalRaw !== undefined ? { approvalMode: approvalRaw as VaultApprovalMode } : {})
  });
  const ruleTool = getFlagValue(args, '--rule-tool');
  if (ruleTool) {
    const ttlRaw = getFlagValue(args, '--max-ttl');
    upsertVaultPolicy(null, {
      credentialName: updated.name,
      toolName: ruleTool,
      commandPattern: getFlagValue(args, '--pattern') || '*',
      requireHitl: hasFlag(args, '--require-hitl'),
      maxTtlSeconds: ttlRaw ? Number(ttlRaw) : 300
    });
  }
  if (hasFlag(args, '--json')) {
    process.stdout.write(`${JSON.stringify({ ok: true, credential: updated, policies: listVaultPolicies(null, updated.name) }, null, 2)}\n`);
    return;
  }
  format.success(`Updated policy for "${updated.name}" (approval=${updated.approvalMode}, tools=${updated.allowedTools.join(',') || '*'}, hosts=${updated.allowedHosts.join(',') || '*'}).`);
}

function handleCliAudit(args: string[]): void {
  const cred = getFlagValue(args, '--cred');
  const limitRaw = Number.parseInt(getFlagValue(args, '--limit') || '50', 10);
  const entries = listVaultAudit(null, {
    ...(cred ? { credentialName: cred } : {}),
    limit: Number.isFinite(limitRaw) ? limitRaw : 50
  });
  if (hasFlag(args, '--json')) {
    process.stdout.write(`${JSON.stringify({ ok: true, entries }, null, 2)}\n`);
    return;
  }
  if (entries.length === 0) {
    format.log('No vault audit entries found.');
    return;
  }
  for (const e of entries) {
    format.log(`${e.timestamp}  ${e.credentialName}  [${e.toolName}]  ${e.decision}  redactions=${e.redactionHits}  ${e.commandSummary || e.errorSummary}`);
  }
}

function handleCliDoctor(args: string[]): void {
  const status = getVaultKeyStatus();
  const counts = getVaultStoreCounts(null);
  const keyPath = getKeyFilePath();
  const verifierPath = getPassphraseVerifierPath();
  const report = {
    ok: true,
    mode: status.mode,
    locked: status.locked,
    initialized: status.initialized,
    keychainAvailable: status.keychainAvailable,
    counts,
    keyFileExists: fs.existsSync(keyPath),
    verifierExists: fs.existsSync(verifierPath)
  };
  if (hasFlag(args, '--json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  format.log(`Vault Doctor: mode=${report.mode}, locked=${report.locked}, initialized=${report.initialized}, keychain=${report.keychainAvailable}`);
  format.log(`Counts: credentials=${counts.credentialCount}, policies=${counts.policyCount}, audit=${counts.auditCount}`);
}

export async function cmdVault(args: string[] = []): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub !== 'help' && sub !== '--help' && sub !== '-h') {
    applyVaultSchema(dbFacade.getConnection(null, false));
  }

  if (!sub) {
    if (process.stdin?.isTTY && process.stdout?.isTTY) {
      await runVaultTui({
        onAdd: () => handleCliAdd([]),
        onView: (name) => handleCliView([name]),
        onDelete: (name) => handleCliDelete([name]),
        onPolicy: async (name) => {
          const approval = (await promptLib.askQuestion('  Approval [always_allow|policy|always_ask]: ')).trim();
          const hosts = (await promptLib.askQuestion('  Allowed hosts (comma-separated): ')).trim();
          const tools = (await promptLib.askQuestion('  Allowed tools (comma-separated): ')).trim();
          const pArgs = ['set', name];
          if (approval) pArgs.push('--approval', approval);
          if (hosts) pArgs.push('--hosts', hosts);
          if (tools) pArgs.push('--tools', tools);
          handleCliPolicy(pArgs);
        },
        onUnlock: () => handleCliUnlock([]),
        onLock: async () => { lockVault(); format.success('Vault locked.'); }
      });
      return;
    }
    printVaultHelp();
    return;
  }

  if (sub === 'help' || sub === '--help' || sub === '-h') { printVaultHelp(); return; }
  if (sub === 'list') { handleCliList(rest); return; }
  if (sub === 'run') {
    await handleCliRun(rest, {
      readStdinAll,
      assertNoSecretCliFlags,
      failCli,
      confirmPrompt: promptLib.confirmPrompt,
      logError: format.error,
      ciBlockEnvVars: CI_BLOCK_ENV_VARS,
      agentBlockEnvVars: AGENT_BLOCK_ENV_VARS
    });
    return;
  }
  if (sub === 'add') { assertHumanOperatorContext('add'); await handleCliAdd(rest); return; }
  if (sub === 'view') { await handleCliView(rest); return; }
  if (sub === 'delete') { assertHumanOperatorContext('delete'); await handleCliDelete(rest); return; }
  if (sub === 'import') { assertHumanOperatorContext('import'); handleCliImport(rest); return; }
  if (sub === 'rotate') { assertHumanOperatorContext('rotate'); await handleCliRotate(rest); return; }
  if (sub === 'rekey') { assertHumanOperatorContext('rekey'); await handleCliRekey(); return; }
  if (sub === 'unlock') { assertHumanOperatorContext('unlock'); await handleCliUnlock(rest); return; }
  if (sub === 'lock') { lockVault(); format.success('Vault locked and RAM key zeroed.'); return; }
  if (sub === 'policy') { assertHumanOperatorContext('policy'); handleCliPolicy(rest); return; }
  if (sub === 'audit') { handleCliAudit(rest); return; }
  if (sub === 'doctor') { handleCliDoctor(rest); return; }
  failCli(`Unknown vault subcommand "${sub}". Run "konoha vault --help" for usage.`);
}
