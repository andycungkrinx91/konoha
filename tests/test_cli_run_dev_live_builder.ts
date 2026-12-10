#!/usr/bin/env node
'use strict';

/**
 * Verifies the real-time live builder CLI (`konoha dev` / `konoha run dev`),
 * unified browser auto-open suppression guards, child process cleanup, and
 * updated build_spec directives (`konoha dev` / `pnpm dev`, no phantom tool).
 */

require('./helpers/isolate_db.ts');

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(ROOT, 'dist', 'bin', 'cli.js');

const {
  buildDevSpawnSpec,
  detectDevServerUrlFromOutput,
  isBrowserAutoOpenBlocked,
  normalizeLocalDevUrl,
  openSystemBrowser,
  resolveDevPackageManager,
  resolveSystemBrowserCommand,
  startDevServerWithLiveBrowser
} = require(path.join(ROOT, 'dist', 'src', 'workflow', 'jonin-builder', 'live_browser_monitor'));
const { openUrlInBrowser } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'ui_commands'));
const { buildFromText, buildFromSource } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'build_spec'));
const runtimeState = require(path.join(ROOT, 'dist', 'src', 'mcp', 'runtime_state'));

const GUARD_ENV_KEYS = ['CI', 'KONOHA_DOCKER', 'KONOHA_HEADLESS_TEST', 'NO_BROWSER'] as const;

function withEnvOverrides(
  overrides: Partial<Record<string, string | undefined>>,
  fn: () => void | Promise<void>
): Promise<void> {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) {
    prev[key] = process.env[key];
    const next = overrides[key];
    if (next === undefined) delete process.env[key];
    else process.env[key] = next;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(overrides)) {
        if (prev[key] === undefined) delete process.env[key];
        else process.env[key] = prev[key];
      }
    });
}

function clearGuardEnv(extra: Record<string, string> = {}): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const key of GUARD_ENV_KEYS) {
    out[key] = undefined;
  }
  return { ...out, ...extra };
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to resolve ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    if (process.platform === 'linux') {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        const rparen = stat.lastIndexOf(')');
        if (rparen !== -1) {
          const stateChar = stat.slice(rparen + 2).trim().charAt(0);
          if (stateChar === 'Z' || stateChar === 'X') return false;
        }
      } catch {
        return false;
      }
    }
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ESRCH') return false;
    return true;
  }
}

async function waitForPidExit(pid: number, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !isPidAlive(pid);
}

function createFixtureProject(baseDir: string, name: string, lockfile?: string): string {
  const projDir = path.join(baseDir, name);
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(
    path.join(projDir, 'package.json'),
    JSON.stringify(
      {
        name,
        version: '0.0.1',
        private: true,
        scripts: {
          dev: 'node server.js'
        }
      },
      null,
      2
    ),
    'utf8'
  );
  if (lockfile) {
    fs.writeFileSync(path.join(projDir, lockfile), '', 'utf8');
  }
  const serverSource = [
    "'use strict';",
    "const fs = require('node:fs');",
    "const http = require('node:http');",
    "const path = require('node:path');",
    "let port = Number.parseInt(process.env.PORT || '0', 10);",
    "const portArgIdx = process.argv.indexOf('--port');",
    "if (portArgIdx !== -1 && process.argv[portArgIdx + 1]) {",
    "  port = Number.parseInt(process.argv[portArgIdx + 1], 10);",
    "}",
    "if (!Number.isInteger(port) || port < 0) port = 0;",
    "const srv = http.createServer((_req, res) => {",
    "  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });",
    "  res.end('<!doctype html><html><head><meta name=\"generator\" content=\"Build by konoha\"></head><body><h1>Fixture Live App</h1><footer>Build by konoha</footer></body></html>');",
    "});",
    "srv.listen(port, '127.0.0.1', () => {",
    "  const addr = srv.address();",
    "  fs.writeFileSync(path.join(__dirname, 'server.pid'), String(process.pid), 'utf8');",
    "  console.log('Fixture dev ready at http://127.0.0.1:' + addr.port + '/');",
    "});",
    "function shutdown() { srv.close(() => process.exit(0)); }",
    "process.on('SIGTERM', shutdown);",
    "process.on('SIGINT', shutdown);"
  ].join('\n');
  fs.writeFileSync(path.join(projDir, 'server.js'), serverSource, 'utf8');
  return projDir;
}

async function verifyGuardHelpersAndSpawnSpec(tmpDir: string): Promise<void> {
  await withEnvOverrides(clearGuardEnv(), () => {
    assert.deepStrictEqual(isBrowserAutoOpenBlocked(), { blocked: false });
    assert.deepStrictEqual(isBrowserAutoOpenBlocked({ autoOpen: false }), {
      blocked: true,
      reason: 'autoOpen_disabled'
    });
    assert.deepStrictEqual(isBrowserAutoOpenBlocked({ headless: true }), {
      blocked: true,
      reason: 'ci_or_headless_mode'
    });
  });

  for (const [key, value] of [
    ['CI', 'true'],
    ['CI', '1'],
    ['KONOHA_DOCKER', '1'],
    ['KONOHA_HEADLESS_TEST', '1'],
    ['NO_BROWSER', '1']
  ] as const) {
    await withEnvOverrides(clearGuardEnv({ [key]: value }), () => {
      const guard = isBrowserAutoOpenBlocked();
      assert.strictEqual(guard.blocked, true, `Expected ${key}=${value} to block browser launch`);
      assert.strictEqual(guard.reason, 'ci_or_headless_mode');
    });
  }

  await withEnvOverrides(clearGuardEnv({ CI: 'false' }), () => {
    assert.strictEqual(isBrowserAutoOpenBlocked().blocked, false, 'CI=false must not suppress browser launch');
  });

  assert.strictEqual(
    detectDevServerUrlFromOutput('\x1b[32m➜  Local:\x1b[0m   http://0.0.0.0:4321/preview\n'),
    'http://127.0.0.1:4321/preview'
  );
  assert.strictEqual(
    detectDevServerUrlFromOutput('ready on http://localhost:3000'),
    'http://localhost:3000/'
  );
  assert.strictEqual(detectDevServerUrlFromOutput('compiling modules...'), null);

  const pmNpmDir = path.join(tmpDir, 'pm-npm');
  fs.mkdirSync(pmNpmDir, { recursive: true });
  fs.writeFileSync(path.join(pmNpmDir, 'package-lock.json'), '{}', 'utf8');
  assert.strictEqual(resolveDevPackageManager(pmNpmDir), 'npm');

  const npmSpec = buildDevSpawnSpec('npm', 4321, 'linux');
  assert.strictEqual(npmSpec.command, 'npm');
  assert.deepStrictEqual(npmSpec.args, ['run', 'dev', '--', '--port', '4321']);
  assert.throws(() => buildDevSpawnSpec('pnpm', 70000), /Invalid port/);

  // Guard check for bin/lib/ui_commands.ts openUrlInBrowser
  const shimDir = path.join(tmpDir, 'browser-shim');
  fs.mkdirSync(shimDir, { recursive: true });
  const callLog = path.join(tmpDir, 'browser-calls.log');
  if (process.platform !== 'win32') {
    for (const bin of ['xdg-open', 'open']) {
      const binPath = path.join(shimDir, bin);
      fs.writeFileSync(binPath, `#!/bin/sh\necho "$1" >> "${callLog}"\n`, { mode: 0o755 });
    }
  }
  await withEnvOverrides(
    clearGuardEnv({
      PATH: `${shimDir}${path.delimiter}${process.env.PATH || ''}`,
      KONOHA_DOCKER: '1'
    }),
    () => {
      assert.strictEqual(openUrlInBrowser('http://127.0.0.1:1404/'), false);
      assert.strictEqual(openUrlInBrowser('https://example.com/'), false);
    }
  );
  await withEnvOverrides(clearGuardEnv({ NO_BROWSER: '1' }), () => {
    assert.strictEqual(openUrlInBrowser('http://localhost:1404/'), false);
  });
  await withEnvOverrides(clearGuardEnv({ CI: 'true' }), () => {
    assert.strictEqual(openUrlInBrowser('http://localhost:1404/'), false);
  });
  assert.strictEqual(fs.existsSync(callLog), false, 'Guarded openUrlInBrowser must never spawn OS opener');

  // Security regression: reject cmd.exe metacharacters, non-loopback hosts, and non-http(s) schemes
  const unsafeUrls = [
    'http://127.0.0.1:5173/&calc.exe',
    'http://localhost:3000/|whoami',
    'http://localhost:3000/%TEMP%',
    'http://localhost:3000/^test',
    'http://evil.example.com:3000/',
    'javascript:alert(1)',
    'file:///etc/passwd',
    '-flag',
    '',
    '   '
  ];
  for (const unsafeUrl of unsafeUrls) {
    assert.strictEqual(
      normalizeLocalDevUrl(unsafeUrl),
      null,
      `normalizeLocalDevUrl must reject unsafe URL: ${JSON.stringify(unsafeUrl)}`
    );
    assert.throws(
      () => resolveSystemBrowserCommand(unsafeUrl, 'win32'),
      /Refused unsafe or non-local browser URL/,
      `resolveSystemBrowserCommand(win32) must reject: ${JSON.stringify(unsafeUrl)}`
    );
    assert.throws(
      () => resolveSystemBrowserCommand(unsafeUrl, 'linux'),
      /Refused unsafe or non-local browser URL/,
      `resolveSystemBrowserCommand(linux) must reject: ${JSON.stringify(unsafeUrl)}`
    );
    await withEnvOverrides(clearGuardEnv(), async () => {
      const sysRes = await openSystemBrowser(unsafeUrl, { platform: 'win32' });
      assert.strictEqual(sysRes.opened, false);
      assert.match(String(sysRes.error || ''), /Refused unsafe or non-local browser URL/);
    });
  }
  assert.strictEqual(
    detectDevServerUrlFromOutput('Local: http://127.0.0.1:5173/&calc.exe\n'),
    null,
    'detectDevServerUrlFromOutput must reject URLs with cmd.exe metacharacters'
  );
  await withEnvOverrides(clearGuardEnv({ PATH: `${shimDir}${path.delimiter}${process.env.PATH || ''}` }), () => {
    for (const unsafeUrl of unsafeUrls) {
      assert.strictEqual(
        openUrlInBrowser(unsafeUrl),
        false,
        `openUrlInBrowser must reject unsafe URL: ${JSON.stringify(unsafeUrl)}`
      );
    }
  });
  assert.strictEqual(fs.existsSync(callLog), false, 'Unsafe URLs must never spawn OS opener');
}

async function verifyStartDevServerBehavior(tmpDir: string): Promise<void> {
  const projDir = createFixtureProject(tmpDir, 'domain-fixture', 'package-lock.json');
  const openedUrls: string[] = [];

  await withEnvOverrides(clearGuardEnv(), async () => {
    const res = await startDevServerWithLiveBrowser({
      projectDir: projDir,
      once: true,
      openBrowser: true,
      headless: false,
      timeoutMs: 15000,
      pollIntervalMs: 100,
      onStdout: () => {},
      onStderr: () => {},
      openBrowserFn: async (url: string) => {
        openedUrls.push(url);
        return { opened: true, command: 'mock-open', args: [url] };
      }
    });
    assert.strictEqual(res.status, 'stopped');
    assert.strictEqual(res.once, true);
    assert.strictEqual(res.package_manager, 'npm');
    assert.strictEqual(openedUrls.length, 1, 'Expected openBrowserFn to run once when unblocked');
    assert.strictEqual(res.url, openedUrls[0]);
    assert.strictEqual(res.browser.opened, true);

    const pid = Number.parseInt(fs.readFileSync(path.join(projDir, 'server.pid'), 'utf8').trim(), 10);
    assert.ok(await waitForPidExit(pid), `Expected dev server child pid ${pid} to terminate after --once`);
  });

  // Verify suppression under NO_BROWSER=1 and --no-open even with an explicit openBrowserFn
  for (const label of ['NO_BROWSER=1', 'CI=true', 'KONOHA_DOCKER=1', '--no-open'] as const) {
    let hookCalled = 0;
    const envOverrides = label === '--no-open'
      ? clearGuardEnv()
      : label === 'NO_BROWSER=1'
        ? clearGuardEnv({ NO_BROWSER: '1' })
        : label === 'CI=true'
          ? clearGuardEnv({ CI: 'true' })
          : clearGuardEnv({ KONOHA_DOCKER: '1' });

    await withEnvOverrides(envOverrides, async () => {
      const res = await startDevServerWithLiveBrowser({
        projectDir: projDir,
        once: true,
        openBrowser: label !== '--no-open',
        timeoutMs: 15000,
        pollIntervalMs: 100,
        onStdout: () => {},
        onStderr: () => {},
        openBrowserFn: async (url: string) => {
          hookCalled += 1;
          return { opened: true, command: 'mock-open', args: [url] };
        }
      });
      assert.strictEqual(hookCalled, 0, `${label} must suppress browser launch hook`);
      assert.strictEqual(res.browser.opened, false);
      assert.strictEqual(
        res.browser.skipped_reason,
        label === '--no-open' ? 'autoOpen_disabled' : 'ci_or_headless_mode'
      );
      const pid = Number.parseInt(fs.readFileSync(path.join(projDir, 'server.pid'), 'utf8').trim(), 10);
      assert.ok(await waitForPidExit(pid), `Expected child pid ${pid} to exit after ${label}`);
    });
  }

  // Negative missing dev script error
  const emptyDir = path.join(tmpDir, 'no-dev-script');
  fs.mkdirSync(emptyDir, { recursive: true });
  fs.writeFileSync(path.join(emptyDir, 'package.json'), JSON.stringify({ name: 'empty', scripts: {} }), 'utf8');
  await assert.rejects(
    () => startDevServerWithLiveBrowser({ projectDir: emptyDir, once: true }),
    /No "dev" script/
  );
}

async function verifyCliSubcommands(tmpDir: string): Promise<void> {
  const cliProj = createFixtureProject(tmpDir, 'cli-fixture', 'package-lock.json');
  const childEnv: NodeJS.ProcessEnv = { ...process.env, NO_BROWSER: '1' };
  delete childEnv.CI;
  delete childEnv.KONOHA_DOCKER;
  delete childEnv.KONOHA_HEADLESS_TEST;

  // Verify `konoha dev <dir> --once --json`
  const devRun = spawnSync(
    process.execPath,
    [CLI_ENTRY, 'dev', cliProj, '--once', '--json'],
    { cwd: ROOT, env: childEnv, encoding: 'utf8', timeout: 20000 }
  );
  assert.strictEqual(devRun.status, 0, `konoha dev failed: ${devRun.stdout}\n${devRun.stderr}`);
  const devJson = JSON.parse(devRun.stdout.trim());
  assert.strictEqual(devJson.status, 'stopped');
  assert.strictEqual(devJson.once, true);
  assert.ok(devJson.url.startsWith('http://127.0.0.1:'));
  assert.strictEqual(devJson.browser.opened, false);
  assert.strictEqual(devJson.browser.skipped_reason, 'ci_or_headless_mode');
  const pid1 = Number.parseInt(fs.readFileSync(path.join(cliProj, 'server.pid'), 'utf8').trim(), 10);
  assert.ok(await waitForPidExit(pid1), `konoha dev child pid ${pid1} remained alive`);

  // Verify `konoha run dev <dir> --once --port <freePort> --json`
  const explicitPort = await getFreePort();
  const runDevOut = execFileSync(
    process.execPath,
    [CLI_ENTRY, 'run', 'dev', cliProj, '--once', '--port', String(explicitPort), '--json'],
    { cwd: ROOT, env: childEnv, encoding: 'utf8', timeout: 20000 }
  );
  const runDevJson = JSON.parse(runDevOut.trim());
  assert.strictEqual(runDevJson.status, 'stopped');
  assert.ok(runDevJson.url.includes(`:${explicitPort}`), `Expected URL on port ${explicitPort}, got ${runDevJson.url}`);
  const pid2 = Number.parseInt(fs.readFileSync(path.join(cliProj, 'server.pid'), 'utf8').trim(), 10);
  assert.ok(await waitForPidExit(pid2), `konoha run dev child pid ${pid2} remained alive`);

  // Help + negative CLI dispatch checks
  const helpOut = execFileSync(process.execPath, [CLI_ENTRY, 'run', 'dev', '--help'], {
    cwd: ROOT,
    env: childEnv,
    encoding: 'utf8',
    timeout: 15000
  });
  assert.ok(helpOut.includes('konoha dev') && helpOut.includes('konoha run dev'));

  const unknownRun = spawnSync(process.execPath, [CLI_ENTRY, 'run', 'unknown-subcommand'], {
    cwd: ROOT,
    env: childEnv,
    encoding: 'utf8',
    timeout: 15000
  });
  assert.notStrictEqual(unknownRun.status, 0, 'konoha run <unknown> must exit non-zero');
}

function verifyBuildSpecs(tmpDir: string): void {
  const prevRoot = runtimeState.getWorkspaceRoot();
  const specProj = path.join(tmpDir, 'spec-src');
  fs.mkdirSync(specProj, { recursive: true });
  fs.writeFileSync(path.join(specProj, 'index.html'), '<!doctype html><html><body><h1>Atelier</h1></body></html>', 'utf8');

  try {
    runtimeState.setWorkspaceRoot(specProj);
    for (const fw of ['nextjs', 'sveltekit', 'nuxt', 'angular']) {
      const textRes = JSON.parse(buildFromText(`app-${fw}`, 'Studio landing showcase', fw));
      assert.strictEqual(textRes.status, 'success', `buildFromText failed for ${fw}`);
      const textDirectives = (textRes.directives || []).join('\n');
      assert.ok(textDirectives.includes('konoha dev'), `buildFromText(${fw}) must direct konoha dev`);
      assert.ok(textDirectives.includes('konoha run dev'), `buildFromText(${fw}) must direct konoha run dev`);
      assert.ok(textDirectives.includes('pnpm dev'), `buildFromText(${fw}) must require pnpm dev`);
      assert.strictEqual(
        textDirectives.includes('(`live_browser_monitor`)'),
        false,
        `buildFromText(${fw}) must not reference removed phantom tool live_browser_monitor`
      );

      const srcRes = JSON.parse(buildFromSource(`src-${fw}`, specProj, fw));
      assert.strictEqual(srcRes.status, 'success', `buildFromSource failed for ${fw}`);
      const srcDirectives = (srcRes.directives || []).join('\n');
      assert.ok(srcDirectives.includes('konoha dev'), `buildFromSource(${fw}) must direct konoha dev`);
      assert.ok(srcDirectives.includes('konoha run dev'), `buildFromSource(${fw}) must direct konoha run dev`);
      assert.ok(srcDirectives.includes('pnpm dev'), `buildFromSource(${fw}) must require pnpm dev`);
      assert.strictEqual(
        srcDirectives.includes('(`live_browser_monitor`)'),
        false,
        `buildFromSource(${fw}) must not reference removed phantom tool live_browser_monitor`
      );
    }
  } finally {
    runtimeState.setWorkspaceRoot(prevRoot);
  }
}

async function run(): Promise<void> {
  console.log('Running test_cli_run_dev_live_builder...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-run-dev-test-'));
  try {
    await verifyGuardHelpersAndSpawnSpec(tmpDir);
    console.log('  ✓ Browser guards, URL normalization, package manager resolution, and ui_commands guard verified');
    await verifyStartDevServerBehavior(tmpDir);
    console.log('  ✓ startDevServerWithLiveBrowser HTTP readiness, openBrowser hook, guards, and cleanup verified');
    await verifyCliSubcommands(tmpDir);
    console.log('  ✓ `konoha dev --once` and `konoha run dev --once --port` CLI execution verified');
    verifyBuildSpecs(tmpDir);
    console.log('  ✓ buildFromText & buildFromSource live-builder and pnpm dev directives verified');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
