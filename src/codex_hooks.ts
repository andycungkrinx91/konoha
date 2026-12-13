'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  buildAlwaysOnSecretGuardrailSource,
  buildAlwaysOnSecretFileCheckerSource
} from '@konoha/primitives';
import {
  ensureDir,
  fileExists,
  ensureBackupBeforeModify,
  loadBinLib
} from '@konoha/kernel';
import { writeManagedFileSafe } from '@konoha/domain';

type CodexPathsLib = Record<'HOME' | 'CODEX_DIR' | 'CODEX_RULES_DIR', string>;

export interface CodexHooksOptions {
  home?: string;
  konohaHome?: string;
  silent?: boolean;
  [key: string]: unknown;
}

interface CodexHookCommandEntry {
  type?: string;
  command?: string;
  [key: string]: unknown;
}

interface CodexHookGroup {
  matcher?: string;
  hooks?: CodexHookCommandEntry[];
  [key: string]: unknown;
}

interface CodexHooksConfig {
  hooks?: {
    PreToolUse?: CodexHookGroup[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

const { HOME, CODEX_DIR, CODEX_RULES_DIR } = loadBinLib<CodexPathsLib>('paths');

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Generates the standalone Codex always-on Tier A vault/secret PreToolUse hook
 * (`~/.codex/hooks/konoha-vault-guard.js`).
 */
export function buildCodexVaultGuardHookSource(): string {
  const alwaysOnCmdLiteral = buildAlwaysOnSecretGuardrailSource();
  const alwaysOnFileLiteral = buildAlwaysOnSecretFileCheckerSource();
  return `#!/usr/bin/env node
// Konoha Zero-Leakage Vault Perimeter PreToolUse guard for Codex (auto-managed by konoha codex_hooks).
'use strict';

const fs = require('fs');
const checkAlwaysOnSecretGuardrails = ${alwaysOnCmdLiteral};
const isAlwaysOnSecretFilePath = ${alwaysOnFileLiteral};

let raw = '';
try { raw = fs.readFileSync(0, 'utf-8'); } catch (_) { process.exit(0); }
if (!raw || !raw.trim()) process.exit(0);

let input = null;
try { input = JSON.parse(raw); } catch (_) { process.exit(0); }
if (!input || typeof input !== 'object') process.exit(0);

const ti = (input.tool_input && typeof input.tool_input === 'object')
  ? input.tool_input
  : ((input.input && typeof input.input === 'object')
    ? input.input
    : ((input.arguments && typeof input.arguments === 'object')
      ? input.arguments
      : ((input.args && typeof input.args === 'object') ? input.args : {})));

function emitBlock(reason) {
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason
    }
  }) + '\\n');
  process.exit(0);
}

const cmdCandidates = [
  ti.command, ti.cmd, ti.CommandLine, ti.commandLine,
  input.command, input.cmd, input.CommandLine, input.commandLine
];
for (let i = 0; i < cmdCandidates.length; i++) {
  const cand = cmdCandidates[i];
  if (typeof cand === 'string' && cand.trim()) {
    const violation = checkAlwaysOnSecretGuardrails(cand);
    if (violation) emitBlock(violation.reason);
  } else if (Array.isArray(cand)) {
    const parts = cand.filter((el) => typeof el === 'string' && el.trim());
    if (parts.length > 0) {
      const joinedViolation = checkAlwaysOnSecretGuardrails(parts.join(' '));
      if (joinedViolation) emitBlock(joinedViolation.reason);
      for (let k = 0; k < parts.length; k++) {
        const part = parts[k];
        if (isAlwaysOnSecretFilePath(part)) {
          emitBlock('VAULT / SECRET PERIMETER BLOCKED: Direct access to protected secret or vault path is forbidden: ' + part);
        }
        const elemViolation = checkAlwaysOnSecretGuardrails(part);
        if (elemViolation) emitBlock(elemViolation.reason);
      }
    }
  }
}

const pathCandidates = [
  ti.path, ti.file_path, ti.filePath, ti.filepath, ti.target_file, ti.TargetFile,
  ti.AbsolutePath, ti.file, ti.dir, ti.directory,
  input.path, input.file_path, input.filePath, input.filepath, input.target_file, input.TargetFile, input.AbsolutePath
];
for (let j = 0; j < pathCandidates.length; j++) {
  const p = pathCandidates[j];
  if (typeof p === 'string' && p.trim() && isAlwaysOnSecretFilePath(p)) {
    emitBlock('VAULT / SECRET PERIMETER BLOCKED: Direct access to protected secret or vault path is forbidden: ' + p);
  }
}
`;
}

/**
 * Generates Codex declarative execpolicy rules (`~/.codex/rules/konoha-vault.rules`)
 * forbidding direct secret-reading vault CLI commands and environment dumps.
 */
export function buildCodexVaultExecPolicyRules(): string {
  const vaultActions = [
    'view', 'reveal', 'export', 'dump', 'unlock',
    'rekey', 'policy', 'import', 'add', 'set', 'rotate',
    'delete', 'rm', 'remove', 'init'
  ];
  const lines: string[] = [
    '# Konoha Zero-Leakage Vault Perimeter execpolicy rules (auto-managed by konoha codex_hooks).',
    '# Blocks AI-driven secret reads, vault unlocks, and environment dumps in Codex CLI.',
    ''
  ];

  for (const action of vaultActions) {
    lines.push(
      'prefix_rule(',
      `    pattern = ["konoha", "vault", "${action}"],`,
      '    decision = "forbidden",',
      `    justification = "Konoha Vault '${action}' is restricted to the human operator CLI.",`,
      ')',
      ''
    );
  }

  for (const action of vaultActions) {
    lines.push(
      'prefix_rule(',
      `    pattern = ["rtk", "konoha", "vault", "${action}"],`,
      '    decision = "forbidden",',
      `    justification = "Konoha Vault '${action}' via rtk is restricted to the human operator CLI.",`,
      ')',
      ''
    );
  }

  lines.push(
    'prefix_rule(',
    '    pattern = ["printenv"],',
    '    decision = "forbidden",',
    '    justification = "Dumping environment variables via printenv is forbidden by Konoha Vault Perimeter.",',
    ')',
    ''
  );

  return lines.join('\n');
}

function _mergeCodexHooksJson(
  hooksJsonPath: string,
  hookCommand: string,
  opts: CodexHooksOptions
): { changed: boolean } {
  let config: CodexHooksConfig = {};
  if (fileExists(hooksJsonPath)) {
    ensureBackupBeforeModify(hooksJsonPath, { client: 'codex', scope: 'global', ...opts });
    const raw = fs.readFileSync(hooksJsonPath, 'utf-8').trim();
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        config = parsed as CodexHooksConfig;
      }
    }
  }

  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) {
    config.hooks = {};
  }
  if (!Array.isArray(config.hooks.PreToolUse)) {
    config.hooks.PreToolUse = [];
  }

  const needle = 'konoha-vault-guard.js';
  const list = config.hooks.PreToolUse;
  let existingEntry: CodexHookCommandEntry | null = null;
  let duplicateCount = 0;

  for (const group of list) {
    if (!group || !Array.isArray(group.hooks)) continue;
    for (const entry of group.hooks) {
      if (typeof entry?.command === 'string' && entry.command.includes(needle)) {
        if (!existingEntry) existingEntry = entry;
        duplicateCount += 1;
      }
    }
  }

  if (existingEntry && duplicateCount === 1 && existingEntry.command === hookCommand) {
    return { changed: false };
  }

  // Strip any stale/duplicate konoha-vault-guard entries while preserving all user hooks untouched.
  const preserved: CodexHookGroup[] = [];
  for (const group of list) {
    if (!group || !Array.isArray(group.hooks)) {
      preserved.push(group);
      continue;
    }
    const keptHooks = group.hooks.filter(
      (entry) => !(typeof entry?.command === 'string' && entry.command.includes(needle))
    );
    if (keptHooks.length === group.hooks.length) {
      preserved.push(group);
    } else if (keptHooks.length > 0) {
      preserved.push({ ...group, hooks: keptHooks });
    }
  }

  preserved.push({
    matcher: '.*',
    hooks: [{ type: 'command', command: hookCommand }]
  });
  config.hooks.PreToolUse = preserved;

  ensureDir(path.dirname(hooksJsonPath));
  fs.writeFileSync(hooksJsonPath, JSON.stringify(config, null, 2) + '\n', 'utf-8');
  return { changed: true };
}

/**
 * Deploys Codex always-on Tier A vault guard hook (`~/.codex/hooks/konoha-vault-guard.js`),
 * append-merges `~/.codex/hooks.json`, and writes `~/.codex/rules/konoha-vault.rules`.
 */
export function deployCodexHooks(
  silent: boolean | CodexHooksOptions = true,
  options: CodexHooksOptions = {}
): {
  ok: true;
  hookScriptPath: string;
  hooksJsonPath: string;
  vaultRulesPath: string;
  hooksJsonChanged: boolean;
  rulesStatus: string;
} | { ok: false; reason: string; error: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = opts.home || HOME;
  const codexDir = opts.home ? path.join(home, '.codex') : CODEX_DIR;
  const hooksDir = path.join(codexDir, 'hooks');
  const rulesDir = opts.home ? path.join(codexDir, 'rules') : CODEX_RULES_DIR;
  const hookScriptPath = path.join(hooksDir, 'konoha-vault-guard.js');
  const hooksJsonPath = path.join(codexDir, 'hooks.json');
  const vaultRulesPath = path.join(rulesDir, 'konoha-vault.rules');

  try {
    ensureDir(hooksDir);
    ensureDir(rulesDir);

    const scriptContent = buildCodexVaultGuardHookSource();
    const existingScript = fileExists(hookScriptPath) ? fs.readFileSync(hookScriptPath, 'utf-8') : null;
    if (existingScript !== scriptContent) {
      fs.writeFileSync(hookScriptPath, scriptContent, { encoding: 'utf-8', mode: 0o755 });
    }

    const hookCommand = `"${process.execPath}" "${hookScriptPath}"`;
    const { changed: hooksJsonChanged } = _mergeCodexHooksJson(hooksJsonPath, hookCommand, opts);

    const rulesRes = writeManagedFileSafe(
      vaultRulesPath,
      buildCodexVaultExecPolicyRules(),
      { silent: isSilent }
    );

    if (!isSilent) {
      process.stderr.write(`  ✓ Deployed Codex Tier A vault guard hook & execpolicy rules to ${codexDir}\n`);
    }

    return {
      ok: true,
      hookScriptPath,
      hooksJsonPath,
      vaultRulesPath,
      hooksJsonChanged,
      rulesStatus: rulesRes.status
    };
  } catch (error) {
    const msg = errMessage(error);
    if (/backup/i.test(msg)) throw error;
    return { ok: false, reason: 'codex-hooks-deploy-failed', error: msg };
  }
}
