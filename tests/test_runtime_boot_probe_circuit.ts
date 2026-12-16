'use strict';

require('./helpers/isolate_db.ts');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const {
  smokeTestKonohaFilesMcp,
  parseSmokeStdout
} = require('../dist/bin/lib/runtime_mcp.js');
const {
  BOOT_CIRCUIT_FILENAME,
  readCircuitState,
  evaluateCircuitBeforeProbe
} = require('../dist/bin/lib/runtime_boot_circuit.js');
const {
  RUNTIME_MCP_BOOT_TIMEOUT_MS,
  WINDOWS_RUNTIME_MCP_BOOT_TIMEOUT_MS,
  MIN_RUNTIME_MCP_TOOLS,
  resolveRuntimeBootTimeoutMs,
  probeRuntimeMcpBoot,
  runtimeMcpBootFailure
} = require('../dist/bin/lib/runtime_boot_probe.js');

function makeTempRuntimeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-boot-circuit-'));
  const srcDir = path.join(dir, 'dist', 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'file_tools_mcp.js'), '// stub\n');
  fs.writeFileSync(path.join(srcDir, 'server.js'), '// stub\n');
  return dir;
}

function makeFakeTools(count: number): Array<{ name: string }> {
  return Array.from({ length: count }, (_, i) => ({ name: `tool_${i}` }));
}

function makeHealthyStdout(crlf = false, toolCount = MIN_RUNTIME_MCP_TOOLS): string {
  const sep = crlf ? '\r\n' : '\n';
  return [
    JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2024-11-05', capabilities: {} } }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: makeFakeTools(toolCount) } }),
    ''
  ].join(sep);
}

function testStageDiagnosticsAndCrlfParsing(): void {
  const tmpDir = makeTempRuntimeDir();
  try {
    const serverPath = path.join(tmpDir, 'dist', 'src', 'file_tools_mcp.js');

    // spawn_error: missing entrypoint
    const missingRes = smokeTestKonohaFilesMcp(false, {
      serverPath: path.join(tmpDir, 'dist', 'src', 'does_not_exist.js')
    });
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.stage, 'spawn_error');
    assert.equal(missingRes.initializeOk, false);

    // spawn_error: child error (ENOENT)
    const enoentErr = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
    const spawnErrRes = smokeTestKonohaFilesMcp(false, {
      serverPath,
      probeRunner: () => ({ status: null, error: enoentErr, stdout: '', stderr: '' })
    });
    assert.equal(spawnErrRes.ok, false);
    assert.equal(spawnErrRes.stage, 'spawn_error');

    // startup_timeout + deterministic timeout cleanup hook
    let killedPid: number | null = null;
    const timeoutErr = Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' });
    const timeoutRes = smokeTestKonohaFilesMcp(false, {
      serverPath,
      timeoutMs: 1234,
      probeRunner: () => ({ status: null, error: timeoutErr, pid: 424242, stdout: '', stderr: '' }),
      killTree: (pid: number) => { killedPid = pid; }
    });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.stage, 'startup_timeout');
    assert.equal(killedPid, 424242, 'timeout must invoke process-tree cleanup hook with child pid');

    // premature_exit
    const exitRes = smokeTestKonohaFilesMcp(false, {
      serverPath,
      probeRunner: () => ({
        status: 1,
        stdout: '',
        stderr: "Error: Cannot find module '@konoha/motion'\r\n    at Object.<anonymous>"
      })
    });
    assert.equal(exitRes.ok, false);
    assert.equal(exitRes.stage, 'premature_exit');
    assert.match(String(exitRes.error), /Cannot find module '@konoha\/motion'/);

    // missing_initialize
    const noInitRes = smokeTestKonohaFilesMcp(false, {
      serverPath,
      probeRunner: () => ({
        status: 0,
        stdout: JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: makeFakeTools(MIN_RUNTIME_MCP_TOOLS) } }) + '\r\n',
        stderr: ''
      })
    });
    assert.equal(noInitRes.ok, false);
    assert.equal(noInitRes.stage, 'missing_initialize');
    assert.equal(noInitRes.initializeOk, false);

    // missing_tools_list
    const noToolsRes = smokeTestKonohaFilesMcp(false, {
      serverPath,
      probeRunner: () => ({
        status: 0,
        stdout: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { capabilities: {} } }) + '\r\n',
        stderr: ''
      })
    });
    assert.equal(noToolsRes.ok, false);
    assert.equal(noToolsRes.stage, 'missing_tools_list');
    assert.equal(noToolsRes.initializeOk, true);

    // insufficient_tools
    const thinRes = smokeTestKonohaFilesMcp(false, {
      serverPath,
      minTools: MIN_RUNTIME_MCP_TOOLS,
      probeRunner: () => ({
        status: 0,
        stdout: makeHealthyStdout(true, 12),
        stderr: ''
      })
    });
    assert.equal(thinRes.ok, false);
    assert.equal(thinRes.stage, 'insufficient_tools');
    assert.equal(thinRes.toolCount, 12);
    assert.equal(thinRes.initializeOk, true);

    // Windows CRLF stdout parsing + durationMs
    const parsedCrlf = parseSmokeStdout(makeHealthyStdout(true, MIN_RUNTIME_MCP_TOOLS));
    assert.equal(parsedCrlf.initializeOk, true);
    assert.equal(parsedCrlf.tools?.length, MIN_RUNTIME_MCP_TOOLS);

    const okRes = smokeTestKonohaFilesMcp(false, {
      serverPath,
      minTools: MIN_RUNTIME_MCP_TOOLS,
      probeRunner: () => ({
        status: 0,
        stdout: makeHealthyStdout(true, MIN_RUNTIME_MCP_TOOLS),
        stderr: ''
      })
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.initializeOk, true);
    assert.equal(okRes.toolCount, MIN_RUNTIME_MCP_TOOLS);
    assert.equal(typeof okRes.durationMs, 'number');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (1) stage-specific diagnostics, CRLF parsing, and timeout cleanup verified');
}

function testTimeoutStrategyAndWindowsColdStart(): void {
  assert.equal(RUNTIME_MCP_BOOT_TIMEOUT_MS, 15000);
  assert.equal(WINDOWS_RUNTIME_MCP_BOOT_TIMEOUT_MS, 30000);
  assert.equal(resolveRuntimeBootTimeoutMs({ platform: 'win32', env: {} }), 30000);
  assert.equal(resolveRuntimeBootTimeoutMs({ platform: 'linux', env: {} }), 15000);
  assert.equal(resolveRuntimeBootTimeoutMs({ platform: 'win32', env: { KONOHA_MCP_BOOT_TIMEOUT_MS: '45000' } }), 45000);
  assert.equal(resolveRuntimeBootTimeoutMs({ timeoutMs: 22000, platform: 'win32', env: { KONOHA_MCP_BOOT_TIMEOUT_MS: '45000' } }), 22000);

  const tmpDir = makeTempRuntimeDir();
  try {
    let observedTimeoutMs = 0;
    const coldWinRes = probeRuntimeMcpBoot(tmpDir, {
      platform: 'win32',
      env: {},
      probeRunner: (_cmd: string, _args: string[], opts: Record<string, unknown>) => {
        observedTimeoutMs = Number(opts.timeout || 0);
        // Simulate a slow-but-valid Windows cold-start response (>15s, <30s)
        return {
          status: 0,
          stdout: makeHealthyStdout(true, MIN_RUNTIME_MCP_TOOLS),
          stderr: ''
        };
      }
    });
    assert.equal(coldWinRes.ok, true);
    assert.equal(observedTimeoutMs, 30000, 'Windows probe must pass 30000ms timeout to child');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (2) timeout strategy & Windows 30s cold-start verified');
}

function testTransientRetryVsPermanentFailure(): void {
  const tmpDir = makeTempRuntimeDir();
  try {
    // Transient startup_timeout retries up to 2 times (3 total attempts) and recovers on 3rd
    let transientCalls = 0;
    const sleepCalls: number[] = [];
    const recovered = probeRuntimeMcpBoot(tmpDir, {
      retryBackoffMs: 10,
      sleepSync: (ms: number) => sleepCalls.push(ms),
      smokeTest: (_useLauncher: boolean, opts: { serverPath?: string }) => {
        if (String(opts.serverPath).endsWith('file_tools_mcp.js')) {
          transientCalls += 1;
          if (transientCalls < 3) {
            return { ok: false, stage: 'startup_timeout', error: 'no initialize/tools/list answer within 15000ms' };
          }
        }
        return { ok: true, toolCount: MIN_RUNTIME_MCP_TOOLS, initializeOk: true };
      }
    });
    assert.equal(recovered.ok, true);
    assert.equal(transientCalls, 3, 'transient startup_timeout must retry up to max 2 retries');
    assert.deepEqual(sleepCalls, [10, 20], 'transient retries must use bounded backoff');

    // EBUSY also retries
    let ebusyCalls = 0;
    const ebusyRecovered = probeRuntimeMcpBoot(tmpDir, {
      retryBackoffMs: 1,
      sleepSync: () => {},
      smokeTest: (_useLauncher: boolean, opts: { serverPath?: string }) => {
        if (String(opts.serverPath).endsWith('server.js')) {
          ebusyCalls += 1;
          if (ebusyCalls === 1) {
            return { ok: false, stage: 'spawn_error', error: 'EBUSY: resource busy or locked' };
          }
        }
        return { ok: true, toolCount: MIN_RUNTIME_MCP_TOOLS, initializeOk: true };
      }
    });
    assert.equal(ebusyRecovered.ok, true);
    assert.equal(ebusyCalls, 2);

    // Permanent failure (Cannot find module / insufficient_tools / premature_exit) must NOT retry
    for (const permCase of [
      { stage: 'premature_exit', error: "Cannot find module '@konoha/motion'" },
      { stage: 'insufficient_tools', error: 'tools/list returned 12 tools', toolCount: 12 },
      { stage: 'spawn_error', error: 'ENOENT: no such file or directory' }
    ]) {
      const permDir = makeTempRuntimeDir();
      try {
        let permCalls = 0;
        const permRes = probeRuntimeMcpBoot(permDir, {
          retryBackoffMs: 5,
          sleepSync: () => { throw new Error('sleepSync must not be called for permanent failure'); },
          smokeTest: (_useLauncher: boolean, opts: { serverPath?: string }) => {
            if (String(opts.serverPath).endsWith('file_tools_mcp.js')) {
              permCalls += 1;
              return { ok: false, ...permCase };
            }
            return { ok: true, toolCount: MIN_RUNTIME_MCP_TOOLS, initializeOk: true };
          }
        });
        assert.equal(permRes.ok, false);
        assert.equal(permCalls, 1, `permanent failure (${permCase.error}) must fail with zero retries`);
      } finally {
        rmSyncWithRetry(permDir, { recursive: true, force: true });
      }
    }
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (3) bounded transient retry vs immediate permanent failure verified');
}

function testIndependentEntrypointDiagnostics(): void {
  const tmpDir = makeTempRuntimeDir();
  try {
    const visited: string[] = [];
    const res = probeRuntimeMcpBoot(tmpDir, {
      smokeTest: (_useLauncher: boolean, opts: { serverPath?: string }) => {
        const sp = String(opts.serverPath);
        visited.push(path.basename(sp));
        if (sp.endsWith('file_tools_mcp.js')) {
          return { ok: false, stage: 'premature_exit', error: "Cannot find module '@konoha/kernel'", initializeOk: false };
        }
        return { ok: true, toolCount: MIN_RUNTIME_MCP_TOOLS, initializeOk: true };
      }
    });
    assert.deepEqual(visited, ['file_tools_mcp.js', 'server.js'], 'server.js must still be probed when file_tools_mcp.js fails');
    assert.equal(res.ok, false);
    assert.equal(res.entrypoints?.file_tools_mcp.ok, false);
    assert.equal(res.entrypoints?.file_tools_mcp.stage, 'premature_exit');
    assert.equal(res.entrypoints?.server.ok, true);
    assert.equal(res.entrypoints?.server.toolCount, MIN_RUNTIME_MCP_TOOLS);

    const failureMsg = runtimeMcpBootFailure(tmpDir, { probe: () => res });
    assert.match(String(failureMsg), /^Runtime MCP server failed to boot: Cannot find module '@konoha\/kernel' \(stage: premature_exit\)$/);
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (4) independent entrypoint diagnostics verified');
}

function testCircuitBreakerStateMachine(): void {
  const tmpDir = makeTempRuntimeDir();
  try {
    const circuitPath = path.join(tmpDir, BOOT_CIRCUIT_FILENAME);
    const failSmoke = () => ({ ok: false, stage: 'premature_exit', error: 'boom' });
    const passSmoke = () => ({ ok: true, toolCount: MIN_RUNTIME_MCP_TOOLS, initializeOk: true });

    // Initial state is closed
    assert.equal(readCircuitState(tmpDir).state, 'closed');

    // Failures 1 and 2 keep circuit closed
    const r1 = probeRuntimeMcpBoot(tmpDir, { smokeTest: failSmoke, nowMs: 1000 });
    assert.equal(r1.ok, false);
    assert.equal(r1.circuitState?.state, 'closed');
    assert.equal(r1.circuitState?.consecutiveFailures, 1);

    const r2 = probeRuntimeMcpBoot(tmpDir, { smokeTest: failSmoke, nowMs: 2000 });
    assert.equal(r2.ok, false);
    assert.equal(r2.circuitState?.state, 'closed');
    assert.equal(r2.circuitState?.consecutiveFailures, 2);

    // Failure 3 opens the circuit and persists .boot_probe_circuit.json
    const r3 = probeRuntimeMcpBoot(tmpDir, { smokeTest: failSmoke, nowMs: 3000 });
    assert.equal(r3.ok, false);
    assert.equal(r3.circuitState?.state, 'open');
    assert.equal(r3.circuitState?.consecutiveFailures, 3);
    assert.ok(fs.existsSync(circuitPath), '.boot_probe_circuit.json must be persisted');
    const persisted = JSON.parse(fs.readFileSync(circuitPath, 'utf8'));
    assert.equal(persisted.state, 'open');
    assert.equal(persisted.consecutiveFailures, 3);

    // Automatic attempt while open is blocked without spawning smokeTest
    let blockedCalls = 0;
    const blocked = probeRuntimeMcpBoot(tmpDir, {
      nowMs: 4000,
      cooldownMs: 60000,
      smokeTest: () => { blockedCalls += 1; return passSmoke(); }
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.circuitOpen, true);
    assert.equal(blocked.stage, 'circuit_open');
    assert.equal(blockedCalls, 0, 'open circuit must block automatic probe attempts');

    // Explicit recovery transitions open -> half-open, and a failed probe returns to open
    const evalHalfOpen = evaluateCircuitBeforeProbe(tmpDir, { explicitRecovery: true, nowMs: 5000 });
    assert.equal(evalHalfOpen.allowed, true);
    assert.equal(evalHalfOpen.state.state, 'half-open');
    const failedRecovery = probeRuntimeMcpBoot(tmpDir, {
      explicitRecovery: true,
      nowMs: 5000,
      smokeTest: failSmoke
    });
    assert.equal(failedRecovery.ok, false);
    assert.equal(failedRecovery.circuitState?.state, 'open');

    // Explicit recovery with complete healthy probe resets half-open -> closed
    const recovered = probeRuntimeMcpBoot(tmpDir, {
      explicitRecovery: true,
      nowMs: 6000,
      smokeTest: passSmoke
    });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.circuitState?.state, 'closed');
    assert.equal(recovered.circuitState?.consecutiveFailures, 0);
    assert.equal(readCircuitState(tmpDir).state, 'closed');

    // Cooldown expiry also transitions open -> half-open -> closed
    for (let i = 0; i < 3; i += 1) {
      probeRuntimeMcpBoot(tmpDir, { smokeTest: failSmoke, nowMs: 10000 + i * 100 });
    }
    assert.equal(readCircuitState(tmpDir).state, 'open');
    const afterCooldown = probeRuntimeMcpBoot(tmpDir, {
      nowMs: 10000 + 60200,
      cooldownMs: 60000,
      smokeTest: passSmoke
    });
    assert.equal(afterCooldown.ok, true);
    assert.equal(afterCooldown.circuitState?.state, 'closed');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (5) circuit breaker closed -> open -> half-open -> closed transitions verified');
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
  if (process.platform === 'linux') {
    try {
      const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      if (/^State:\s+Z\b/m.test(status)) return false;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    }
  }
  return true;
}

function testProcessTreeCleanupOnRealTimeout(): void {
  const tmpDir = makeTempRuntimeDir();
  let grandchildPid = 0;
  try {
    const serverPath = path.join(tmpDir, 'dist', 'src', 'file_tools_mcp.js');
    const grandchildPidFile = path.join(tmpDir, 'grandchild.pid');
    const stubScript = [
      'const fs = require("fs");',
      'const { spawn } = require("child_process");',
      `const child = spawn(${JSON.stringify(process.execPath)}, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });`,
      `fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(child.pid), "utf8");`,
      'setInterval(() => {}, 1000);'
    ].join('\n');
    fs.writeFileSync(serverPath, stubScript, 'utf8');

    const res = smokeTestKonohaFilesMcp(false, {
      serverPath,
      timeoutMs: 1000
    });
    assert.equal(res.ok, false);
    assert.equal(res.stage, 'startup_timeout');
    assert.ok(fs.existsSync(grandchildPidFile), 'child must have spawned grandchild before timeout');
    grandchildPid = Number(fs.readFileSync(grandchildPidFile, 'utf8').trim());
    assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0, 'grandchild pid must be valid');

    const deadline = Date.now() + 1000;
    let alive = true;
    while (Date.now() < deadline) {
      if (!isProcessAlive(grandchildPid)) {
        alive = false;
        break;
      }
      const arr = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(arr, 0, 0, 25);
    }
    assert.equal(alive, false, `grandchild process ${grandchildPid} must be terminated on timeout`);
    grandchildPid = 0;
  } finally {
    if (grandchildPid > 0) {
      try { process.kill(grandchildPid, 'SIGKILL'); } catch (err) { void err; }
    }
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (6) process-tree cleanup terminates grandchild on real timeout verified');
}

function testHalfOpenSingleProbeAndAtomicCircuitWrite(): void {
  const tmpDir = makeTempRuntimeDir();
  try {
    const failSmoke = () => ({ ok: false, stage: 'premature_exit', error: 'boom' });
    for (let i = 0; i < 3; i += 1) {
      probeRuntimeMcpBoot(tmpDir, { smokeTest: failSmoke, nowMs: 1000 + i * 100 });
    }
    assert.equal(readCircuitState(tmpDir).state, 'open');

    const probeCounts: Record<string, number> = { 'file_tools_mcp.js': 0, 'server.js': 0 };
    const recoveryRes = probeRuntimeMcpBoot(tmpDir, {
      explicitRecovery: true,
      nowMs: 5000,
      maxRetries: 2,
      retryBackoffMs: 1,
      smokeTest: (_useLauncher: boolean, opts: { serverPath?: string }) => {
        const name = path.basename(String(opts.serverPath));
        probeCounts[name] = (probeCounts[name] || 0) + 1;
        return { ok: false, stage: 'startup_timeout', error: 'timed out' };
      }
    });

    assert.equal(recoveryRes.ok, false);
    assert.equal(recoveryRes.circuitState?.state, 'open');
    assert.equal(probeCounts['file_tools_mcp.js'], 1, 'half-open must run only 1 probe for file_tools_mcp.js');
    assert.equal(probeCounts['server.js'], 1, 'half-open must run only 1 probe for server.js');

    const tmpFiles = fs.readdirSync(tmpDir).filter((f: string) => f.endsWith('.tmp'));
    assert.deepEqual(tmpFiles, [], 'atomic circuit state write must leave no .tmp files behind');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
  console.log('  ok   (7) half-open single-probe recovery and atomic circuit write verified');
}

function main(): void {
  console.log('Running test_runtime_boot_probe_circuit...');
  testStageDiagnosticsAndCrlfParsing();
  testTimeoutStrategyAndWindowsColdStart();
  testTransientRetryVsPermanentFailure();
  testIndependentEntrypointDiagnostics();
  testCircuitBreakerStateMachine();
  testProcessTreeCleanupOnRealTimeout();
  testHalfOpenSingleProbeAndAtomicCircuitWrite();
  console.log('\nAll test_runtime_boot_probe_circuit checks passed!');
}

main();
