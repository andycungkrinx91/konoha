/**
 * Interactive Terminal UI (TUI) for human-only Konoha Vault management (`konoha vault`).
 *
 * Uses raw TTY menu navigation + masked secret input (zero external dependencies)
 * and delegates all vault mutations through the canonical CLI command handlers.
 */

'use strict';

import {
  getVaultKeyStatus,
  getVaultStoreCounts,
  listVaultAudit,
  listVaultCredentialsMeta
} from '@konoha/kernel';

const format = require('../lib/format') as {
  C: Record<string, string>;
  log: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
  getStarFooterText?: () => string;
};
const promptLib = require('../lib/prompt') as {
  askQuestion: (q: string) => Promise<string>;
};

export interface VaultTuiHandlers {
  onAdd: () => Promise<void>;
  onView: (name: string) => Promise<void>;
  onDelete: (name: string) => Promise<void>;
  onPolicy: (name: string) => Promise<void>;
  onUnlock: () => Promise<void>;
  onLock: () => Promise<void>;
}

function pad(text: string, width: number): string {
  const s = text.length > width ? `${text.slice(0, Math.max(1, width - 1))}…` : text;
  return s.padEnd(width, ' ');
}

function renderVaultHeader(): { locked: boolean } {
  const { C } = format;
  const status = getVaultKeyStatus();
  const counts = getVaultStoreCounts(null);
  const lockBadge = status.locked
    ? `${C.red}LOCKED${C.reset}`
    : `${C.green}UNLOCKED${C.reset}`;
  const expiryText = status.lockExpiresAt ? ` (expires ${status.lockExpiresAt})` : '';

  format.log('');
  format.log(`${C.cyan}╔════════════════════════════════════════════════════════════════════════╗${C.reset}`);
  format.log(`${C.cyan}║${C.reset}  Konoha Zero-Leakage Credential Vault   Status: ${lockBadge}  Mode: ${status.mode}${expiryText}`);
  format.log(`${C.cyan}║${C.reset}  Credentials: ${counts.credentialCount}   Policies: ${counts.policyCount}   Audit Events: ${counts.auditCount}`);
  format.log(`${C.cyan}╚════════════════════════════════════════════════════════════════════════╝${C.reset}`);
  return { locked: status.locked };
}

function renderCredentialTable(): void {
  const { C } = format;
  const creds = listVaultCredentialsMeta(null);
  if (creds.length === 0) {
    format.log(`  ${C.dim || ''}(No credentials stored yet. Press [a] to add one.)${C.reset}`);
    return;
  }
  format.log(`  ${pad('ALIAS', 22)} ${pad('KIND', 18)} ${pad('APPROVAL', 13)} ${pad('TOOLS', 20)} HOSTS`);
  format.log(`  ${'-'.repeat(22)} ${'-'.repeat(18)} ${'-'.repeat(13)} ${'-'.repeat(20)} ${'-'.repeat(18)}`);
  for (const c of creds) {
    const tools = c.allowedTools.join(',') || '*';
    const hosts = c.allowedHosts.join(',') || '*';
    format.log(`  ${pad(c.name, 22)} ${pad(c.kind, 18)} ${pad(c.approvalMode, 13)} ${pad(tools, 20)} ${hosts}`);
  }
}

function renderRecentAudit(): void {
  const entries = listVaultAudit(null, { limit: 15 });
  format.log('');
  if (entries.length === 0) {
    format.log('  No vault audit entries recorded yet.');
    return;
  }
  format.log(`  ${pad('TIMESTAMP', 25)} ${pad('CREDENTIAL', 18)} ${pad('TOOL', 10)} ${pad('DECISION', 14)} SUMMARY`);
  format.log(`  ${'-'.repeat(25)} ${'-'.repeat(18)} ${'-'.repeat(10)} ${'-'.repeat(14)} ${'-'.repeat(24)}`);
  for (const e of entries) {
    format.log(`  ${pad(e.timestamp, 25)} ${pad(e.credentialName, 18)} ${pad(e.toolName, 10)} ${pad(e.decision, 14)} ${e.commandSummary || e.errorSummary}`);
  }
}

async function dispatchMenuChoice(
  choice: string,
  locked: boolean,
  handlers: VaultTuiHandlers
): Promise<'continue' | 'quit'> {
  const key = choice.trim().toLowerCase();
  if (key === 'q' || key === 'quit' || key === 'esc') {
    return 'quit';
  }
  if (key === 'a' || key === 'add') {
    await handlers.onAdd();
    return 'continue';
  }
  if (key === 'v' || key === 'view') {
    const alias = (await promptLib.askQuestion('  Credential alias to view: ')).trim();
    if (alias && alias !== 'ESC') await handlers.onView(alias);
    return 'continue';
  }
  if (key === 'd' || key === 'delete') {
    const alias = (await promptLib.askQuestion('  Credential alias to delete: ')).trim();
    if (alias && alias !== 'ESC') await handlers.onDelete(alias);
    return 'continue';
  }
  if (key === 'p' || key === 'policy') {
    const alias = (await promptLib.askQuestion('  Credential alias to edit policy: ')).trim();
    if (alias && alias !== 'ESC') await handlers.onPolicy(alias);
    return 'continue';
  }
  if (key === 'u' || key === 'unlock') {
    await handlers.onUnlock();
    return 'continue';
  }
  if (key === 'l' || key === 'lock') {
    await handlers.onLock();
    return 'continue';
  }
  if (key === 't' || key === 'audit') {
    renderRecentAudit();
    return 'continue';
  }
  if (key !== '') {
    format.warn(`Unknown vault menu option "${choice}" (locked=${locked}).`);
  }
  return 'continue';
}

export async function runVaultTui(handlers: VaultTuiHandlers): Promise<void> {
  if (!process.stdin?.isTTY || !process.stdout?.isTTY) {
    format.warn('Interactive Vault TUI requires a TTY. Run "konoha vault --help" for CLI commands.');
    return;
  }
  while (true) {
    const { locked } = renderVaultHeader();
    renderCredentialTable();
    format.log('');
    const lockAction = locked ? '[u]nlock' : '[l]ock';
    format.log(`  Actions: [a]dd  [v]iew  [d]elete  [p]olicy  ${lockAction}  [t] audit  [q]uit`);
    if (typeof format.getStarFooterText === 'function') {
      format.log(`  ${format.getStarFooterText()}`);
    }
    const choice = await promptLib.askQuestion('  vault> ');
    try {
      const outcome = await dispatchMenuChoice(choice, locked, handlers);
      if (outcome === 'quit') break;
    } catch (err) {
      format.error(err instanceof Error ? err.message : String(err));
    }
  }
}
