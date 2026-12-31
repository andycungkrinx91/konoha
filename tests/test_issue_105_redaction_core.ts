'use strict';

require('./helpers/isolate_db.ts');
const assert = require('node:assert') as typeof import('node:assert');
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts') as typeof import('./helpers/fs_cleanup');
const { writeFakeCli } = require('./helpers/fake_cli.ts') as {
  writeFakeCli: (dir: string, name: string, options?: { nodeScript?: string }) => string;
};

const {
  hmacSha256Hex,
  sanitizeResult,
  sanitizeToolResultFailClosed
} = require('@konoha/primitives') as typeof import('@konoha/primitives');

const {
  clearSessionLeakLatch,
  getSessionLeakLatch,
  latchSessionOnLeak,
  scanArtifactsForLeaks
} = require('@konoha/kernel') as typeof import('@konoha/kernel');

const { createProtocolSession } = require('../dist/src/mcp/protocol.js') as typeof import('../src/mcp/protocol');
const { parseJsonlOutput, sanitizeSubagentPayload } = require('../dist/src/mcp/subagent_output.js') as typeof import('../src/mcp/subagent_output');
const { spawnSubagent } = require('../dist/src/mcp/subagent_spawner.js') as typeof import('../src/mcp/subagent_spawner');
const { saveWorkflowStatus } = require('../dist/src/mcp/workflow_common.js') as typeof import('../src/mcp/workflow_common');

// Synthetic secret generators (never real credentials).
function randAlphaNum(len: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function randHex(len: number): string {
  return crypto.randomBytes(Math.ceil(len / 2)).toString('hex').slice(0, len);
}

function makeSyntheticJwt(): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'synth-user', iat: 1700000000, nonce: randAlphaNum(12) })).toString('base64url');
  const sig = crypto.randomBytes(24).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

function makeSyntheticPem(): string {
  const body = randAlphaNum(48);
  return [
    '-----BEGIN RSA PRIVATE KEY-----',
    body.slice(0, 24),
    body.slice(24),
    '-----END RSA PRIVATE KEY-----'
  ].join('\n');
}

function assertNoRawLeak(haystack: unknown, secrets: readonly string[], label: string): void {
  const serialized = typeof haystack === 'string' ? haystack : JSON.stringify(haystack);
  for (const secret of secrets) {
    assert.ok(!serialized.includes(secret), `${label}: raw secret leaked into output!`);
  }
}

async function runTests(): Promise<void> {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-issue105-'));
  try {
    // Pure-TS HMAC-SHA256 parity with node:crypto
    {
      const key = `synth-hmac-key-${randHex(16)}`;
      const msg = `synth-message-${randAlphaNum(24)}`;
      const expected = crypto.createHmac('sha256', key).update(msg).digest('hex');
      assert.strictEqual(hmacSha256Hex(key, msg), expected, 'Pure HMAC-SHA256 must match node:crypto byte-for-byte');
      const longKey = 'k'.repeat(96);
      const expectedLong = crypto.createHmac('sha256', longKey).update(msg).digest('hex');
      assert.strictEqual(hmacSha256Hex(longKey, msg), expectedLong, 'HMAC-SHA256 with >64-byte key must match node:crypto');
      console.log('  ✓ 1. Pure-TS HMAC-SHA256 matches node:crypto');
    }

    // T-01: Sibling name/value, key/val, field/value, env/value pairs
    {
      const s1 = `synthVal_${randAlphaNum(18)}`;
      const s2 = `synthDbPass_${randAlphaNum(16)}`;
      const s3 = `synthClientSec_${randAlphaNum(16)}`;
      const s4 = `synthBotTok_${randAlphaNum(16)}`;
      const input = {
        envList: [
          { name: 'API_SECRET', value: s1 },
          { key: 'db_password', val: s2 },
          { field: 'client_secret', value: s3 },
          { env: 'TELEGRAM_BOT_TOKEN', value: s4 },
          { name: 'NODE_ENV', value: 'production' }
        ]
      };
      const out = sanitizeResult(input, { fingerprintKey: 'test-key-1' });
      assert.strictEqual(out.redacted, true);
      assert.strictEqual(out.totalHits, 4);
      assertNoRawLeak(out.sanitized, [s1, s2, s3, s4], 'T-01 sibling pairs');
      assertNoRawLeak(out.findings, [s1, s2, s3, s4], 'T-01 findings');
      assert.strictEqual(out.sanitized.envList[4].value, 'production', 'Benign sibling pair must remain untouched');
      console.log('  ✓ 2. T-01 sibling name/value, key/val, field/value, env/value pairs');
    }

    // T-02: Escaped and nested JSON strings
    {
      const sNested = `nestedSec_${randAlphaNum(18)}`;
      const sDouble = `doubleSec_${randAlphaNum(18)}`;
      const sEscaped = `escapedSec_${randAlphaNum(18)}`;
      const sInline = `inlineObjSec_${randAlphaNum(18)}`;

      const nestedJsonStr = JSON.stringify({ outer: { name: 'WEBHOOK_SECRET', value: sNested } });
      const doubleJsonStr = JSON.stringify(JSON.stringify({ api_key: sDouble }));
      const escapedInLog = `upstream payload="{\\"api_key\\":\\"${sEscaped}\\",\\"ok\\":true}"`;
      const inlineObjInLog = `stdout: {"name":"SIGNING_SECRET","value":"${sInline}"} done`;

      const out1 = sanitizeResult(nestedJsonStr, { fingerprintKey: 'test-key-2' });
      const out2 = sanitizeResult(doubleJsonStr, { fingerprintKey: 'test-key-2' });
      const out3 = sanitizeResult(escapedInLog, { fingerprintKey: 'test-key-2' });
      const out4 = sanitizeResult(inlineObjInLog, { fingerprintKey: 'test-key-2' });

      assertNoRawLeak(out1.sanitized, [sNested], 'T-02 nested JSON');
      assertNoRawLeak(out2.sanitized, [sDouble], 'T-02 double-encoded JSON');
      assertNoRawLeak(out3.sanitized, [sEscaped], 'T-02 escaped JSON substring');
      assertNoRawLeak(out4.sanitized, [sInline], 'T-02 inline JSON object');
      assert.strictEqual(out1.redacted && out2.redacted && out3.redacted && out4.redacted, true);
      console.log('  ✓ 3. T-02 escaped and nested JSON strings');
    }

    // T-03 & T-04: JWTs and provider-specific prefixes
    {
      const jwt = makeSyntheticJwt();
      const providers = [
        `sk-${randAlphaNum(28)}`,
        `sk-proj-${randAlphaNum(28)}`,
        `sk-ant-${randAlphaNum(28)}`,
        `AIza${randAlphaNum(30)}`,
        `ghp_${randAlphaNum(32)}`,
        `github_pat_${randAlphaNum(26)}_${randAlphaNum(18)}`,
        `glpat-${randAlphaNum(22)}`,
        `xoxb-${randAlphaNum(12)}-${randAlphaNum(12)}`,
        `AKIA${randAlphaNum(16).toUpperCase()}`,
        `ASIA${randAlphaNum(16).toUpperCase()}`,
        `ABIA${randAlphaNum(16).toUpperCase()}`,
        `ACCA${randAlphaNum(16).toUpperCase()}`,
        `npm_${randAlphaNum(32)}`,
        `pypi-${randAlphaNum(32)}`,
        `hf_${randAlphaNum(30)}`,
        `sbp_${randAlphaNum(30)}`,
        `sb_secret_${randAlphaNum(24)}`,
        `SG.${randAlphaNum(22)}.${randAlphaNum(28)}`,
        `whsec_${randAlphaNum(28)}`,
        `sk_live_${randAlphaNum(24)}`,
        `rk_live_${randAlphaNum(24)}`,
        `sq0csp-${randAlphaNum(26)}`,
        `dop_v1_${randHex(40)}`,
        `shpat_${randHex(32)}`,
        `shpca_${randHex(32)}`,
        `shppa_${randHex(32)}`,
        `lin_api_${randAlphaNum(28)}`,
        `dapi${randHex(32)}`
      ];

      const allSecrets = [jwt, ...providers];
      const text = allSecrets.map((s, idx) => `item_${idx}=${s}`).join('\n');
      const out = sanitizeResult(text, { fingerprintKey: 'test-key-3' });
      assert.strictEqual(out.redacted, true);
      assertNoRawLeak(out.sanitized, allSecrets, 'T-03/T-04 JWT & provider tokens');
      assertNoRawLeak(out.findings, allSecrets, 'T-03/T-04 findings');
      assert.ok(out.findings.some((f) => f.type === 'jwt'), 'JWT finding type expected');
      assert.ok(out.findings.some((f) => f.type === 'provider_token'), 'Provider token finding type expected');
      console.log(`  ✓ 4. T-03/T-04 JWT + ${providers.length} provider token prefixes`);
    }

    // T-05..T-10: ID-delimited tokens, URL creds, query params, PEM keys, auth/cookie headers, env KV
    {
      const tgBot = `123456789:AA${randAlphaNum(34)}`;
      const genericIdTok = `acct_9821:${randAlphaNum(12)}_${randAlphaNum(12)}`;
      const urlPass = `uPass_${randAlphaNum(14)}`;
      const qToken = `qTok_${randAlphaNum(16)}`;
      const qSig = `qSig_${randAlphaNum(16)}`;
      const pem = makeSyntheticPem();
      const bearerVal = `brTok_${randAlphaNum(24)}`;
      const cookieVal = `sid_${randAlphaNum(24)}`;
      const envSec = `envSec_${randAlphaNum(20)}`;

      const blob = [
        `telegram=${tgBot}`,
        `pair=${genericIdTok}`,
        `db=postgres://svc_admin:${urlPass}@db.internal.example:5432/app`,
        `url=https://api.example.com/v1/export?token=${qToken}&sig=${qSig}&page=2`,
        pem,
        `Authorization: Bearer ${bearerVal}`,
        `Set-Cookie: session=${cookieVal}; HttpOnly; Secure`,
        `STRIPE_API_KEY=${envSec}`
      ].join('\n');

      const out = sanitizeResult(blob, { fingerprintKey: 'test-key-4' });
      assertNoRawLeak(out.sanitized, [tgBot, genericIdTok, urlPass, qToken, qSig, pem, bearerVal, cookieVal, envSec], 'T-05..T-10');
      assertNoRawLeak(out.findings, [tgBot, genericIdTok, urlPass, qToken, qSig, pem, bearerVal, cookieVal, envSec], 'T-05..T-10 findings');
      assert.ok(out.sanitized.includes('[REDACTED_PRIVATE_KEY]'), 'PEM private key marker expected');
      assert.ok(out.sanitized.includes('page=2'), 'Benign query param must be preserved');
      console.log('  ✓ 5. T-05..T-10 ID-delimited tokens, URL creds, query params, PEM, headers, env KV');
    }

    // T-11 & T-12: Cycle protection, max-depth protection, keyed HMAC fingerprints
    {
      const cyclic: Record<string, unknown> = { ok: true, api_key: `cycSec_${randAlphaNum(18)}` };
      cyclic.self = cyclic;
      const cycOut = sanitizeResult(cyclic, { fingerprintKey: 'key-A' });
      assert.strictEqual(cycOut.redacted, true);
      assert.strictEqual(cycOut.sanitized.self, '[CIRCULAR]');
      assertNoRawLeak(cycOut.sanitized, [String(cyclic.api_key)], 'T-11 cycle');

      // Deep secret beyond maxDepth
      const deepSecret = `sk-proj-${randAlphaNum(28)}`;
      let deep: Record<string, unknown> = { leaf: deepSecret };
      for (let i = 0; i < 12; i += 1) deep = { child: deep };
      const deepOut = sanitizeResult(deep, { maxDepth: 4, fingerprintKey: 'key-A' });
      assert.strictEqual(deepOut.redacted, true);
      assertNoRawLeak(deepOut.sanitized, [deepSecret], 'T-11 deep secret');

      // Keyed HMAC determinism & key separation
      const fpSecret = `ghp_${randAlphaNum(32)}`;
      const rA1 = sanitizeResult(fpSecret, { fingerprintKey: 'key-A', timestamp: '2026-01-01T00:00:00.000Z' });
      const rA2 = sanitizeResult(fpSecret, { fingerprintKey: 'key-A', timestamp: '2026-01-01T00:00:00.000Z' });
      const rB = sanitizeResult(fpSecret, { fingerprintKey: 'key-B', timestamp: '2026-01-01T00:00:00.000Z' });
      assert.strictEqual(rA1.findings[0].fingerprint, rA2.findings[0].fingerprint);
      assert.notStrictEqual(rA1.findings[0].fingerprint, rB.findings[0].fingerprint);
      assert.ok(rA1.findings[0].fingerprint.startsWith('hmac-sha256:'));
      console.log('  ✓ 6. T-11/T-12 cycles, max-depth defense, keyed HMAC-SHA256 fingerprints');
    }

    // T-13: Opt-in PII masking (OFF by default, ON when maskPii: true)
    {
      const piiPayload = {
        email: 'jane.doe@example.org',
        phone: '+1-555-867-5309',
        bank_account: 'DE89370400440532013000',
        payee_name: 'Acme Holdings LLC',
        note: 'Contact jane.doe@example.org or +1-555-867-5309; payee: Acme Holdings LLC'
      };
      const defaultOut = sanitizeResult(piiPayload);
      assert.strictEqual(defaultOut.redacted, false, 'PII masking MUST be OFF by default');
      assert.deepStrictEqual(defaultOut.sanitized, piiPayload);

      const piiOut = sanitizeResult(piiPayload, { maskPii: true, fingerprintKey: 'pii-key' });
      assert.strictEqual(piiOut.redacted, true);
      assertNoRawLeak(piiOut.sanitized, ['jane.doe@example.org', '+1-555-867-5309', 'DE89370400440532013000', 'Acme Holdings LLC'], 'T-13 opt-in PII');
      assertNoRawLeak(piiOut.findings, ['jane.doe@example.org', '+1-555-867-5309', 'DE89370400440532013000', 'Acme Holdings LLC'], 'T-13 PII findings');
      console.log('  ✓ 7. T-13 opt-in PII masking (default OFF, explicit ON)');
    }

    // T-14 & T-15: Benign Controls (ZERO false positives)
    {
      const benign = {
        commit: '8705e330204eaa9cae7381681896141261af02a0',
        imageDigest: 'ghcr.io/andycungkrinx91/konoha@sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        rawDigest: 'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
        uuid: '550e8400-e29b-41d4-a716-446655440000',
        request_id: 'req_01J9XK2M8P4Q7R9V3W5Z',
        trace_id: 'trace_8f3a2c1d9e4b7a60',
        span_id: 'span_44ab12cd90ef',
        unixPath: '/home/dev/workspace/packages/primitives/src/result_sanitizer.ts',
        winPath: 'C:\\Users\\dev\\konoha\\src\\mcp\\protocol.ts',
        tokens_saved: 4200,
        token_budget: 8192,
        tokenizer: 'tiktoken',
        auth_mode: 'local',
        already_redacted_token: '[REDACTED]',
        vault_marker: '[VAULT_REDACTED]',
        jqCmd1: `jq '.items[] | {name, id, status}' data.json`,
        jqCmd2: `jq -r '.results[] | select(.ok == true) | .path' report.json`,
        jqCmd3: `jq --arg env prod '.config.env = $env' config.json`,
        onnxLog: '[E:onnxruntime:onnxruntime-node, provider_bridge_ort.cc:2146] custompkg:kebab-case-package-name',
        hitlPickerUrl: 'http://127.0.0.1:1405/api/v1/hitl/picker?task_dir=%2Ftmp%2Ftask_1&sig=825ceabd61162f78dcfffa53f0e49e50',
        prose: 'Token optimization and Basic authentication architecture guide for Konoha MCP.'
      };
      const out = sanitizeResult(benign);
      assert.strictEqual(out.redacted, false, `Benign T-14/T-15 controls triggered false positive: ${JSON.stringify(out.findings)}`);
      assert.deepStrictEqual(out.sanitized, benign);
      console.log('  ✓ 8. T-14/T-15 benign controls (zero false positives)');
    }

    // Fail-closed wrapper tests (disabled, throw, timeout, malformed JSON, corrupt wrapper, invalid replacement)
    {
      const rawLeak = `raw_secret_payload_sk-proj-${randAlphaNum(28)}`;

      const fcDisabled = sanitizeToolResultFailClosed(rawLeak, { enabled: false, toolName: 'demo_tool' });
      assert.strictEqual(fcDisabled.failClosed, true);
      assert.strictEqual(fcDisabled.reason, 'sanitizer_disabled');
      assertNoRawLeak(fcDisabled.value, [rawLeak], 'fail-closed disabled');
      assert.strictEqual((fcDisabled.value as { fail_closed?: boolean }).fail_closed, true);

      const fcThrow = sanitizeToolResultFailClosed(rawLeak, {
        toolName: 'demo_tool',
        sanitizerImpl: () => { throw new Error(`boom ${rawLeak}`); }
      });
      assert.strictEqual(fcThrow.failClosed, true);
      assert.strictEqual(fcThrow.reason, 'sanitizer_threw');
      assertNoRawLeak(fcThrow.value, [rawLeak], 'fail-closed throw');

      const fcTimeout = sanitizeToolResultFailClosed(rawLeak, { timeoutMs: 0, toolName: 'demo_tool' });
      assert.strictEqual(fcTimeout.failClosed, true);
      assert.strictEqual(fcTimeout.reason, 'sanitizer_timeout');
      assertNoRawLeak(fcTimeout.value, [rawLeak], 'fail-closed timeout');

      const fcSlow = sanitizeToolResultFailClosed(rawLeak, {
        timeoutMs: 5,
        sanitizerImpl: (v) => {
          const end = Date.now() + 20;
          while (Date.now() < end) { /* busy wait past deadline */ }
          return { sanitized: v, redacted: false, totalHits: 0, findings: [] };
        }
      });
      assert.strictEqual(fcSlow.failClosed, true);
      assert.strictEqual(fcSlow.reason, 'sanitizer_timeout');
      assertNoRawLeak(fcSlow.value, [rawLeak], 'fail-closed slow');

      const fcMalformed = sanitizeToolResultFailClosed(`{"broken": "${rawLeak}"`, { strictJsonString: true });
      assert.strictEqual(fcMalformed.failClosed, true);
      assert.strictEqual(fcMalformed.reason, 'unparseable_wrapper_shape');
      assertNoRawLeak(fcMalformed.value, [rawLeak], 'fail-closed malformed JSON');

      const fcCorruptWrapper = sanitizeToolResultFailClosed({ content: rawLeak }, { expectedShape: 'mcp_content' });
      assert.strictEqual(fcCorruptWrapper.failClosed, true);
      assert.strictEqual(fcCorruptWrapper.reason, 'corrupt_wrapper_shape');
      assertNoRawLeak(fcCorruptWrapper.value, [rawLeak], 'fail-closed corrupt MCP wrapper');

      const fcBadShape = sanitizeToolResultFailClosed(rawLeak, {
        sanitizerImpl: () => ({ sanitized: 12345, redacted: false, totalHits: 0, findings: [] })
      });
      assert.strictEqual(fcBadShape.failClosed, true);
      assert.strictEqual(fcBadShape.reason, 'invalid_replacement_shape');
      assertNoRawLeak(fcBadShape.value, [rawLeak], 'fail-closed invalid replacement shape');

      const fcMissingFindings = sanitizeToolResultFailClosed(rawLeak, {
        sanitizerImpl: () => ({ sanitized: '[REDACTED]', redacted: true, totalHits: 1, findings: [] })
      });
      assert.strictEqual(fcMissingFindings.failClosed, true);
      assert.strictEqual(fcMissingFindings.reason, 'invalid_replacement_shape');
      console.log('  ✓ 9. Fail-closed wrapper (disabled, throw, timeout, malformed JSON, corrupt wrapper, bad replacement)');
    }

    // Session quarantine latch + corrupt latch fail-closed
    {
      const latchDir = path.join(tmpBase, 'latches');
      const secretToken = `ghp_${randAlphaNum(32)}`;
      const outcome = sanitizeResult(secretToken, { fingerprintKey: 'latch-test-key' });
      const rec = latchSessionOnLeak({
        sessionId: 'sess_issue105_unit',
        toolName: 'read_file_range',
        findings: outcome.findings,
        latchDir
      });
      assert.strictEqual(rec.sessionId, 'sess_issue105_unit');
      assert.strictEqual(rec.findings.length, 1);

      const diskFiles = fs.readdirSync(latchDir).filter((f) => f.startsWith('latch_'));
      assert.strictEqual(diskFiles.length, 1);
      const rawLatchJson = fs.readFileSync(path.join(latchDir, diskFiles[0]), 'utf8');
      assertNoRawLeak(rawLatchJson, [secretToken], 'session latch disk persistence');

      const loaded = getSessionLeakLatch('sess_issue105_unit', { latchDir });
      assert.ok(loaded && loaded.sessionId === 'sess_issue105_unit');

      // Corrupt latch file fails closed (still quarantined!)
      fs.writeFileSync(path.join(latchDir, diskFiles[0]), '{corrupt json', 'utf8');
      const corruptRead = getSessionLeakLatch('sess_issue105_unit', { latchDir });
      assert.ok(corruptRead && corruptRead.reason === 'corrupt_latch_file', 'Corrupt latch must fail closed');

      const cleared = clearSessionLeakLatch('sess_issue105_unit', { latchDir });
      assert.strictEqual(cleared.cleared, 1);
      assert.strictEqual(getSessionLeakLatch('sess_issue105_unit', { latchDir }), null);
      console.log('  ✓ 10. Session quarantine latch persistence, corrupt fail-closed, and operator clear');
    }

    // Local artifact leak scanner + `konoha leak-check` CLI
    {
      const scanDir = path.join(tmpBase, 'artifacts');
      const latchDir = path.join(tmpBase, 'cli-latches');
      fs.mkdirSync(scanDir, { recursive: true });
      const leakedKey = `sk-ant-${randAlphaNum(30)}`;
      fs.writeFileSync(path.join(scanDir, 'clean.json'), JSON.stringify({ commit: '8705e330204eaa9cae7381681896141261af02a0', ok: true }), 'utf8');
      fs.writeFileSync(path.join(scanDir, 'dirty.log'), `captured header token=${leakedKey}\n`, 'utf8');

      const report = scanArtifactsForLeaks({ targetPath: scanDir, latchDir });
      assert.strictEqual(report.ok, false);
      assert.strictEqual(report.filesScanned, 2);
      assert.strictEqual(report.filesWithFindings, 1);
      assert.strictEqual(report.findings.length, 1);
      assert.strictEqual(report.findings[0].file, 'dirty.log');
      assert.ok(report.findings[0].fingerprint.startsWith('hmac-sha256:'));
      assertNoRawLeak(report, [leakedKey], 'scanArtifactsForLeaks report');

      // CLI `konoha leak-check --path <scanDir> --json`
      const cliBin = path.resolve(__dirname, '..', 'dist', 'bin', 'cli.js');
      const cliRes = spawnSync(process.execPath, [cliBin, 'leak-check', '--path', scanDir, '--latch-dir', latchDir, '--json'], {
        encoding: 'utf8',
        env: { ...process.env, KONOHA_NO_STAR_BANNER: '1' }
      });
      assert.strictEqual(cliRes.status, 1, `Expected exit 1 on leaked artifact, got ${cliRes.status}: ${cliRes.stderr}`);
      assertNoRawLeak(cliRes.stdout + cliRes.stderr, [leakedKey], 'konoha leak-check CLI output');
      const cliJson = JSON.parse(cliRes.stdout) as { ok: boolean; findings: Array<{ file: string; fingerprint: string }> };
      assert.strictEqual(cliJson.ok, false);
      assert.strictEqual(cliJson.findings[0].file, 'dirty.log');

      // CLI `--clear-latch`
      latchSessionOnLeak({
        sessionId: 'sess_cli_clear_test',
        toolName: 'find_files_clean',
        findings: report.findings.map(({ type, count, timestamp, fingerprint }) => ({ type, count, timestamp, fingerprint })),
        latchDir
      });
      const clearRes = spawnSync(process.execPath, [cliBin, 'leak-check', '--clear-latch', 'sess_cli_clear_test', '--latch-dir', latchDir, '--json'], {
        encoding: 'utf8',
        env: { ...process.env, KONOHA_NO_STAR_BANNER: '1' }
      });
      assert.strictEqual(clearRes.status, 0);
      const clearJson = JSON.parse(clearRes.stdout) as { ok: boolean; cleared: number };
      assert.strictEqual(clearJson.ok, true);
      assert.strictEqual(clearJson.cleared, 1);
      assert.strictEqual(getSessionLeakLatch('sess_cli_clear_test', { latchDir }), null);
      console.log('  ✓ 11. Local artifact leak scanner + konoha leak-check CLI');
    }

    // MCP Protocol success, error, quarantine latch, operator clear, and fail-closed boundaries
    {
      const latchDir = path.join(tmpBase, 'mcp-latches');
      const mcpSecret = `sk-proj-${randAlphaNum(30)}`;
      const errSecret = `ghp_${randAlphaNum(32)}`;
      let execCalls = 0;
      let mode: 'clean' | 'leak' | 'throw_leak' = 'clean';

      const session = createProtocolSession({
        syncGlobals: false,
        latchDir,
        executeToolOverride: async () => {
          execCalls += 1;
          if (mode === 'leak') return JSON.stringify({ status: 'ok', api_key: mcpSecret });
          if (mode === 'throw_leak') throw new Error(`upstream rejected token ${errSecret}`);
          return JSON.stringify({ ok: true, commit: '8705e330204eaa9cae7381681896141261af02a0', tokens_saved: 120 });
        }
      });

      await session.handleRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'codex' } } });
      const sessId = session.getSessionId() as string;
      assert.ok(sessId);

      // Clean pass-through
      const cleanResp = await session.handleRequest({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_soul', arguments: {} } });
      assert.strictEqual(cleanResp?.result?.isError, false);
      assert.ok(cleanResp?.result?.content?.[0]?.text.includes('8705e330204eaa9cae7381681896141261af02a0'));

      // Leak on tool success -> safe incident notice + latched session
      mode = 'leak';
      const leakResp = await session.handleRequest({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_soul', arguments: {} } });
      assert.strictEqual(leakResp?.result?.isError, true);
      assertNoRawLeak(leakResp, [mcpSecret], 'MCP success boundary');
      const leakNotice = JSON.parse(leakResp?.result?.content?.[0]?.text) as { fail_closed: boolean; quarantined: boolean; findings: unknown[] };
      assert.strictEqual(leakNotice.fail_closed, true);
      assert.strictEqual(leakNotice.quarantined, true);
      assert.ok(leakNotice.findings.length >= 1);

      // Next call in same session is blocked WITHOUT invoking tool handler!
      const callsBeforeBlock = execCalls;
      mode = 'clean';
      const blockedResp = await session.handleRequest({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_soul', arguments: {} } });
      assert.strictEqual(execCalls, callsBeforeBlock, 'Latched session must block tool execution');
      assert.strictEqual(blockedResp?.result?.isError, true);
      const blockedNotice = JSON.parse(blockedResp?.result?.content?.[0]?.text) as { reason: string };
      assert.strictEqual(blockedNotice.reason, 'session_quarantined');

      // Operator clears latch -> clean call works again
      clearSessionLeakLatch(sessId, { latchDir });
      const resumedResp = await session.handleRequest({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_soul', arguments: {} } });
      assert.strictEqual(resumedResp?.result?.isError, false);

      // Thrown error containing secret -> sanitized & latched, zero raw secret
      mode = 'throw_leak';
      const errResp = await session.handleRequest({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_soul', arguments: {} } });
      assert.strictEqual(errResp?.result?.isError, true);
      assertNoRawLeak(errResp, [errSecret], 'MCP thrown error boundary');
      clearSessionLeakLatch(sessId, { latchDir });

      // Disabled sanitizer -> fails closed with zero raw output
      const fcSession = createProtocolSession({
        syncGlobals: false,
        latchDir,
        sanitizerEnabled: false,
        executeToolOverride: async () => JSON.stringify({ secret_note: `sensitive_unredacted_${randAlphaNum(16)}` })
      });
      await fcSession.handleRequest({ jsonrpc: '2.0', id: 7, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'codex' } } });
      const fcResp = await fcSession.handleRequest({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'get_soul', arguments: {} } });
      assert.strictEqual(fcResp?.result?.isError, true);
      const fcNotice = JSON.parse(fcResp?.result?.content?.[0]?.text) as { fail_closed: boolean; reason: string };
      assert.strictEqual(fcNotice.fail_closed, true);
      assert.strictEqual(fcNotice.reason, 'sanitizer_disabled');
      assert.ok(!JSON.stringify(fcResp).includes('sensitive_unredacted_'));
      console.log('  ✓ 12. MCP protocol success, error, quarantine latch, clear, and fail-closed boundaries');
    }

    // Subagent output & real child spawner boundaries + workflow status disk persistence
    {
      const outSec = `sk_live_${randAlphaNum(28)}`;
      const errSec = `xoxb-${randAlphaNum(12)}-${randAlphaNum(14)}`;
      const nestedSec = `nestedSub_${randAlphaNum(18)}`;

      // Direct parseJsonlOutput scrubbing + fail-closed
      const rawJsonl = [
        JSON.stringify({ type: 'log', output: `key=${outSec}` }),
        JSON.stringify({ ok: true, nested: { name: 'DB_PASSWORD', value: nestedSec } })
      ].join('\n');
      const parsedJsonl = parseJsonlOutput(rawJsonl);
      assertNoRawLeak(parsedJsonl, [outSec, nestedSec], 'parseJsonlOutput scrubbing');
      const fcJsonl = parseJsonlOutput(rawJsonl, { enabled: false });
      assert.strictEqual(fcJsonl.events.length, 0);
      assert.strictEqual(fcJsonl.last.fail_closed, true);
      assertNoRawLeak(fcJsonl, [outSec, nestedSec], 'parseJsonlOutput fail-closed');

      // sanitizeSubagentPayload fail-closed
      const fcSubPayload = sanitizeSubagentPayload({ ok: true, raw_stdout: outSec, raw_stderr: errSec }, { enabled: false });
      assert.strictEqual(fcSubPayload.fail_closed, true);
      assertNoRawLeak(fcSubPayload, [outSec, errSec], 'sanitizeSubagentPayload fail-closed');

      // End-to-end spawnSubagent with a synthetic headless harness script emitting secrets
      const fakeHarness = writeFakeCli(tmpBase, 'fake-claude', {
        nodeScript: [
          `const outLine = JSON.stringify({ ok: true, output: "done " + process.env.SYNTH_OUT_SEC, envPair: { name: "API_SECRET", value: process.env.SYNTH_NESTED_SEC } });`,
          `process.stdout.write(outLine + "\\n");`,
          `process.stderr.write("diag Authorization: Bearer " + process.env.SYNTH_ERR_SEC + "\\n");`
        ].join('\n')
      });

      const prevOut = process.env.SYNTH_OUT_SEC;
      const prevErr = process.env.SYNTH_ERR_SEC;
      const prevNested = process.env.SYNTH_NESTED_SEC;
      process.env.SYNTH_OUT_SEC = outSec;
      process.env.SYNTH_ERR_SEC = errSec;
      process.env.SYNTH_NESTED_SEC = nestedSec;
      try {
        const spawnRes = await spawnSubagent({
          agent: 'genin',
          client: 'claude',
          task: 'Synthetic redaction check',
          projectPath: tmpBase,
          cwd: tmpBase,
          execute: true,
          harnessBin: fakeHarness,
          timeoutMs: 10_000
        });
        assertNoRawLeak(spawnRes, [outSec, errSec, nestedSec], 'spawnSubagent end-to-end');
        assert.strictEqual(spawnRes.leak_detected, true);
        assert.ok(Array.isArray(spawnRes.redaction_findings) && spawnRes.redaction_findings.length >= 2);
      } finally {
        if (prevOut === undefined) delete process.env.SYNTH_OUT_SEC; else process.env.SYNTH_OUT_SEC = prevOut;
        if (prevErr === undefined) delete process.env.SYNTH_ERR_SEC; else process.env.SYNTH_ERR_SEC = prevErr;
        if (prevNested === undefined) delete process.env.SYNTH_NESTED_SEC; else process.env.SYNTH_NESTED_SEC = prevNested;
      }

      // Disk persistence: saveWorkflowStatus scrubs secrets before writing status.json
      const taskDir = path.join(tmpBase, 'task_status_scrub');
      const statusSecret = `github_pat_${randAlphaNum(24)}_${randAlphaNum(16)}`;
      saveWorkflowStatus(taskDir, {
        schema_version: 2,
        phase: 'execute',
        assigned_agent: 'anbu',
        dispatch_results: { d1: { output: `leaked ${statusSecret}` } },
        tasks: [],
        history: []
      });
      const writtenStatus = fs.readFileSync(path.join(taskDir, 'status.json'), 'utf8');
      assertNoRawLeak(writtenStatus, [statusSecret], 'saveWorkflowStatus disk persistence');
      console.log('  ✓ 13. Subagent output, real child spawner, and workflow status disk boundaries');
    }

    console.log('\nALL ISSUE #105 PHASE 1 REDACTION CORE TESTS PASSED');
  } finally {
    rmSyncWithRetry(tmpBase, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
