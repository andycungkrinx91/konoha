#!/usr/bin/env node
'use strict';

/**
 * Unit and contract tests for Phase P5 Svelte /vault UI fixes (M5, M17, L12):
 *   - M5: Timezone-safe UTC ISO <-> datetime-local round-trip & invalid date guards
 *   - M17: VAULT_DEFAULT_TOOLS_BY_KIND parity with policy.ts, importSource tool defaults, expiresAt import payload
 *   - L12: Unlock modal unlockInitialize reset & explicit empty api_key prefix
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const REPO_ROOT = path.resolve(__dirname, '..');
const VAULT_HELPERS_PATH = path.join(REPO_ROOT, 'apps/web/src/lib/features/vault/vaultHelpers.ts');
const POLICY_PATH = path.join(REPO_ROOT, 'packages/domain/src/vault/policy.ts');
const DRAWER_PATH = path.join(REPO_ROOT, 'apps/web/src/lib/features/vault/VaultDetailDrawer.svelte');
const FORM_PATH = path.join(REPO_ROOT, 'apps/web/src/lib/features/vault/VaultCredentialForm.svelte');
const VAULT_PAGE_PATH = path.join(REPO_ROOT, 'apps/web/src/lib/features/vault/Vault.svelte');

function extractPolicyDefaultTools(): Record<string, string[]> {
  const src = fs.readFileSync(POLICY_PATH, 'utf8');
  const blockMatch = src.match(
    /const DEFAULT_TOOLS_BY_KIND:\s*Record<[^>]+>\s*=\s*\{([\s\S]*?)\};/
  );
  assert.ok(blockMatch, 'Could not locate DEFAULT_TOOLS_BY_KIND in packages/domain/src/vault/policy.ts');
  const out: Record<string, string[]> = {};
  const entryRe = /([a-z_]+)\s*:\s*\[([^\]]*)\]/g;
  let match: RegExpExecArray | null;
  while ((match = entryRe.exec(blockMatch[1])) !== null) {
    const key = match[1];
    const items = Array.from(match[2].matchAll(/'([^']+)'/g)).map((m) => m[1]);
    out[key] = items;
  }
  return out;
}

function runInTimezone(tz: string, utcIso: string): { localStr: string; roundTripUtc: string | null } {
  const helpersUrl = pathToFileURL(VAULT_HELPERS_PATH).href;
  const script = `
    const { formatUtcIsoToDatetimeLocal, parseDatetimeLocalToUtcIso } = await import(${JSON.stringify(helpersUrl)});
    const localStr = formatUtcIsoToDatetimeLocal(${JSON.stringify(utcIso)});
    const roundTripUtc = parseDatetimeLocalToUtcIso(localStr);
    process.stdout.write(JSON.stringify({ localStr, roundTripUtc }));
  `;
  const res = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, TZ: tz },
      encoding: 'utf8',
      timeout: 10000
    }
  );
  assert.equal(
    res.status,
    0,
    `Timezone child process failed for TZ=${tz}: ${res.stderr || res.stdout}`
  );
  return JSON.parse(res.stdout) as { localStr: string; roundTripUtc: string | null };
}

async function main(): Promise<void> {
  const helpers = await import(pathToFileURL(VAULT_HELPERS_PATH).href);

  // M5: Non-UTC timezone round-trips (Asia/Jakarta UTC+7, America/Los_Angeles PST/PDT, UTC)
  const winterUtc = '2026-12-13T14:14:00.000Z';
  const jakartaWinter = runInTimezone('Asia/Jakarta', winterUtc);
  assert.equal(jakartaWinter.localStr, '2026-12-13T21:14');
  assert.equal(jakartaWinter.roundTripUtc, winterUtc);

  const laWinter = runInTimezone('America/Los_Angeles', winterUtc);
  assert.equal(laWinter.localStr, '2026-12-13T06:14');
  assert.equal(laWinter.roundTripUtc, winterUtc);

  const summerUtc = '2026-07-15T14:14:00.000Z';
  const laSummer = runInTimezone('America/Los_Angeles', summerUtc);
  assert.equal(laSummer.localStr, '2026-07-15T07:14');
  assert.equal(laSummer.roundTripUtc, summerUtc);

  const utcSame = runInTimezone('UTC', winterUtc);
  assert.equal(utcSame.localStr, '2026-12-13T14:14');
  assert.equal(utcSame.roundTripUtc, winterUtc);

  // M5: Invalid & empty date guards (must never throw RangeError)
  for (const invalid of ['', '   ', null, undefined, 'not-a-date', '2026-02-30T10:00', '2026-13-01T00:00', '2026-01-01T25:00']) {
    assert.equal(helpers.formatUtcIsoToDatetimeLocal(invalid), '', `Expected empty format for ${String(invalid)}`);
    assert.equal(helpers.parseDatetimeLocalToUtcIso(invalid), null, `Expected null parse for ${String(invalid)}`);
  }

  // M5: Drawer wiring check
  const drawerSrc = fs.readFileSync(DRAWER_PATH, 'utf8');
  assert.ok(drawerSrc.includes('formatUtcIsoToDatetimeLocal(res.credential.expiresAt)'));
  assert.ok(drawerSrc.includes('parseDatetimeLocalToUtcIso(expiresAt)'));
  assert.ok(!drawerSrc.includes('.expiresAt.slice(0, 16)'));
  assert.ok(!drawerSrc.includes('new Date(expiresAt).toISOString()'));

  // M17: Exact parity between VAULT_DEFAULT_TOOLS_BY_KIND and domain policy.ts
  const policyDefaults = extractPolicyDefaultTools();
  assert.deepEqual(
    Object.keys(helpers.VAULT_DEFAULT_TOOLS_BY_KIND).sort(),
    Object.keys(policyDefaults).sort(),
    'Credential kinds in VAULT_DEFAULT_TOOLS_BY_KIND must match policy.ts'
  );
  for (const [kind, tools] of Object.entries(policyDefaults)) {
    assert.deepEqual(
      [...helpers.VAULT_DEFAULT_TOOLS_BY_KIND[kind]],
      tools,
      `VAULT_DEFAULT_TOOLS_BY_KIND.${kind} drifted from packages/domain/src/vault/policy.ts`
    );
  }

  // M17: importSource default tools & defensive copying
  const sshImportTools = helpers.getDefaultToolsForImportSource('ssh');
  assert.deepEqual(sshImportTools, ['ssh', 'scp', 'sftp', 'rsync']);
  sshImportTools.push('mutated');
  assert.deepEqual(helpers.getDefaultToolsForImportSource('ssh'), ['ssh', 'scp', 'sftp', 'rsync']);
  assert.deepEqual(helpers.getDefaultToolsForImportSource('kubeconfig'), ['kubectl', 'helm']);
  assert.deepEqual(helpers.getDefaultToolsForImportSource('aws'), ['aws', 'terraform', 's3']);

  // M17: importCredential payload carries expiresAt and omits stale ssh username on non-ssh sources
  const importWithExpiry = helpers.buildVaultImportPayload({
    source: 'aws',
    name: 'aws-prod',
    rawContent: '[default]\naws_access_key_id=AKIA\n',
    username: 'stale-ssh-user',
    approvalMode: 'policy',
    allowedHosts: ['s3.amazonaws.com'],
    allowedTools: helpers.getDefaultToolsForImportSource('aws'),
    description: '  Prod AWS  ',
    expiresAt: '2027-01-01T00:00:00.000Z'
  });
  assert.equal(importWithExpiry.expiresAt, '2027-01-01T00:00:00.000Z');
  assert.equal(importWithExpiry.username, undefined);
  assert.equal(importWithExpiry.description, 'Prod AWS');
  assert.deepEqual(importWithExpiry.allowedTools, ['aws', 'terraform', 's3']);

  const importNullExpiry = helpers.buildVaultImportPayload({
    source: 'ssh',
    name: 'bastion',
    filePath: '~/.ssh/id_ed25519',
    username: ' deploy ',
    approvalMode: 'always_ask',
    allowedHosts: [],
    allowedTools: helpers.getDefaultToolsForImportSource('ssh'),
    expiresAt: null
  });
  assert.equal(importNullExpiry.expiresAt, null);
  assert.equal(importNullExpiry.username, 'deploy');

  const formSrc = fs.readFileSync(FORM_PATH, 'utf8');
  assert.ok(formSrc.includes('handleImportSourceChange'));
  assert.ok(formSrc.includes('getDefaultToolsForImportSource'));
  assert.ok(formSrc.includes('buildVaultImportPayload'));
  assert.ok(formSrc.includes('parseDatetimeLocalToUtcIso(expiresAt)'));
  assert.ok(!formSrc.includes('new Date(expiresAt).toISOString()'));

  // L12: api_key explicit prefix (empty string preserved instead of omitted)
  const emptyPrefixDraft = helpers.createEmptySecretDraft();
  emptyPrefixDraft.apiKey = 'sk-live-12345';
  emptyPrefixDraft.prefix = '';
  const emptyPrefixResult = helpers.buildKindSecretPayload('api_key', emptyPrefixDraft);
  assert.equal(emptyPrefixResult.ok, true);
  assert.equal('prefix' in emptyPrefixResult.payload, true);
  assert.equal(emptyPrefixResult.payload.prefix, '');

  const wsPrefixDraft = helpers.createEmptySecretDraft();
  wsPrefixDraft.apiKey = 'sk-live-12345';
  wsPrefixDraft.prefix = '   ';
  const wsPrefixResult = helpers.buildKindSecretPayload('api_key', wsPrefixDraft);
  assert.equal(wsPrefixResult.ok, true);
  assert.equal('prefix' in wsPrefixResult.payload, true);
  assert.equal(wsPrefixResult.payload.prefix, '');

  const customPrefixDraft = helpers.createEmptySecretDraft();
  customPrefixDraft.apiKey = 'sk-live-12345';
  customPrefixDraft.prefix = ' Token ';
  const customPrefixResult = helpers.buildKindSecretPayload('api_key', customPrefixDraft);
  assert.equal(customPrefixResult.ok, true);
  assert.equal(customPrefixResult.payload.prefix, 'Token');

  // L12: Vault.svelte resets unlockInitialize in closeUnlockModal and captures wasInitializing before closing
  const vaultSrc = fs.readFileSync(VAULT_PAGE_PATH, 'utf8');
  const closeFnMatch = vaultSrc.match(/function closeUnlockModal\(\)\s*\{([\s\S]*?)\}/);
  assert.ok(closeFnMatch, 'closeUnlockModal() not found in Vault.svelte');
  assert.ok(
    /unlockInitialize\s*=\s*false/.test(closeFnMatch[1]),
    'closeUnlockModal() must reset unlockInitialize = false'
  );
  assert.ok(
    vaultSrc.includes('const wasInitializing = unlockInitialize;'),
    'handleUnlockSubmit() should snapshot unlockInitialize before closeUnlockModal() resets it'
  );

  console.log('PASS: P5 Svelte /vault UI tests (M5, M17, L12)');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
