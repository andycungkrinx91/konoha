#!/usr/bin/env node
'use strict';

/**
 * tests/test_vault_run_cli_parsing.ts — Regression tests for M12 (`konoha vault run` CLI parsing):
 *   1. Secret flag validation per parsed option key (`--arg -p --arg 2222` accepted, `--secret` / `-p` rejected)
 *   2. `--help` / `-h` exits 0 with usage on stdout
 *   3. `--header` trims header name before checking empty (`"  : val"` rejected, `" X-Custom : val "` trimmed)
 *   4. `--json` suppresses interactive TTY HITL confirmation prompts on stdout
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(ROOT, 'dist', 'bin', 'cli.js');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vault-m12-'));
const konohaDir = path.join(tmpRoot, '.konoha');
fs.mkdirSync(konohaDir, { recursive: true });
const prevHome = process.env.HOME;
const prevUserProfile = process.env.USERPROFILE;
const prevKonohaHome = process.env.KONOHA_HOME;
const prevDbPath = process.env.KONOHA_DB_PATH;
const testDbPath = path.join(konohaDir, 'konoha.db');
process.env.HOME = tmpRoot;
process.env.USERPROFILE = tmpRoot;
process.env.KONOHA_HOME = konohaDir;
process.env.KONOHA_DB_PATH = testDbPath;

const { dbFacade: dbMod } = require('@konoha/kernel');
const { handleCliRun } = require('../dist/bin/commands/vault_run');

async function testVaultRunCliParsing(): Promise<void> {

  try {
    // `--help` and `-h` exit 0 cleanly via CLI
    for (const helpFlag of ['--help', '-h']) {
      const helpRun = spawnSync(process.execPath, [CLI_ENTRY, 'vault', 'run', helpFlag], {
        env: { ...process.env, HOME: tmpRoot, USERPROFILE: tmpRoot, KONOHA_HOME: konohaDir },
        encoding: 'utf8'
      });
      assert.strictEqual(helpRun.status, 0, `M12: konoha vault run ${helpFlag} must exit 0, got ${helpRun.status}: ${helpRun.stderr}`);
      assert.ok(helpRun.stdout.includes('Usage: konoha vault run'), `M12: ${helpFlag} must print usage to stdout`);
    }

    // Seed a test credential for handleCliRun tests via CLI
    const cleanCliEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('KONOHA_'))
    );
    cleanCliEnv.HOME = tmpRoot;
    cleanCliEnv.USERPROFILE = tmpRoot;
    cleanCliEnv.KONOHA_HOME = konohaDir;
    cleanCliEnv.KONOHA_DB_PATH = process.env.KONOHA_DB_PATH!;
    const addRes = spawnSync(
      process.execPath,
      [CLI_ENTRY, 'vault', 'add', 'ssh-test', '--kind', 'secret', '--tools', 'custom,http', '--hosts', 'example.com', '--approval', 'always_ask', '--stdin', '--json'],
      { env: cleanCliEnv, input: JSON.stringify({ value: 'm12-secret-value' }), encoding: 'utf8' }
    );
    assert.strictEqual(addRes.status, 0, `vault add failed: ${addRes.stderr} ${addRes.stdout}`);

    const makeDeps = (confirmSpy: { called: boolean }) => ({
      readStdinAll: async () => '',
      assertNoSecretCliFlags: (args: string[]) => {
        for (const tok of args) {
          if (tok === '-p' || tok === '--secret' || tok.startsWith('--secret=')) {
            throw new Error(`SECURITY BLOCK: forbidden flag ${tok}`);
          }
        }
      },
      failCli: (msg: string): never => {
        throw new Error(msg);
      },
      confirmPrompt: async () => {
        confirmSpy.called = true;
        return false;
      },
      logError: () => {},
      ciBlockEnvVars: [],
      agentBlockEnvVars: []
    });

    // `--arg -p --arg 2222` must NOT be falsely rejected by assertNoSecretCliFlags
    const spy1 = { called: false };
    const origExitCode = process.exitCode;
    const origStdoutWrite = process.stdout.write;
    const stdoutBuf: string[] = [];
    process.stdout.write = ((chunk: unknown) => {
      stdoutBuf.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      await handleCliRun(['ssh-test', '--tool', 'custom', '--arg', '-p', '--arg', '2222', '--json', '--', 'git', '--version'], makeDeps(spy1));
    } finally {
      process.stdout.write = origStdoutWrite;
      process.exitCode = origExitCode;
    }
    const parsedJson = JSON.parse(stdoutBuf.join(''));
    assert.strictEqual(typeof parsedJson.ok, 'boolean', 'M12: --arg -p --arg 2222 --json must produce valid JSON output');

    // Standalone `--secret=leak` or `-p` outside `--arg` MUST still be blocked
    await assert.rejects(
      () => handleCliRun(['ssh-test', '--tool', 'custom', '-p', '2222'], makeDeps({ called: false })),
      /SECURITY BLOCK/i,
      'M12: standalone -p flag must still be rejected'
    );
    await assert.rejects(
      () => handleCliRun(['ssh-test', '--tool', 'custom', '--secret=leak'], makeDeps({ called: false })),
      /SECURITY BLOCK/i,
      'M12: standalone --secret=leak must still be rejected'
    );

    // `--header` trims header name before checking colon <= 0
    await assert.rejects(
      () => handleCliRun(['ssh-test', '--tool', 'http', '--header', '   : value', '--json'], makeDeps({ called: false })),
      /Invalid --header/i,
      'M12: whitespace-only header name before ":" must be rejected'
    );

    const hdrOut: string[] = [];
    process.stdout.write = ((chunk: unknown) => {
      hdrOut.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      await handleCliRun(['ssh-test', '--tool', 'http', '--host', 'example.com', '--header', ' X-Custom : val ', '--json'], makeDeps({ called: false }));
    } finally {
      process.stdout.write = origStdoutWrite;
      process.exitCode = origExitCode;
    }
    assert.ok(JSON.parse(hdrOut.join('')), 'M12: trimmed --header name must parse cleanly');

    // `--json` must suppress interactive TTY HITL confirmPrompt even when TTY is true
    const origStdinTty = process.stdin.isTTY;
    const origStdoutTty = process.stdout.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    const ttySpy = { called: false };
    const ttyJsonOut: string[] = [];
    process.stdout.write = ((chunk: unknown) => {
      ttyJsonOut.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      await handleCliRun(['ssh-test', '--tool', 'custom', '--json', '--', 'git', '--version'], makeDeps(ttySpy));
    } finally {
      process.stdout.write = origStdoutWrite;
      process.exitCode = origExitCode;
      Object.defineProperty(process.stdin, 'isTTY', { value: origStdinTty, configurable: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: origStdoutTty, configurable: true });
    }
    assert.strictEqual(ttySpy.called, false, 'M12: --json must never invoke interactive TTY HITL confirmPrompt');
    const ttyParsed = JSON.parse(ttyJsonOut.join(''));
    assert.strictEqual(ttyParsed.ok, false);
    assert.strictEqual(ttyParsed.hitl_required, true, `M12: --json with always_ask must return clean JSON with hitl_required, got ${JSON.stringify(ttyParsed)}`);

    console.log('✓ M12 konoha vault run CLI parsing regression checks passed!');
  } finally {
    dbMod.closePooledConnections(testDbPath);
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    if (prevDbPath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbPath;
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}

testVaultRunCliParsing().catch((err) => {
  console.error('test_vault_run_cli_parsing failed:', err);
  process.exit(1);
});
