'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');
const { spawn } = require('child_process');

const { ensureCursorSetup } = require('../dist/src/cursor_manager');
const { ensureOmpSetup, buildOmpMcpServers } = require('../dist/src/omp_manager');
const { FILE_TOOLS_LAUNCHER_JS, SERVER_PATH } = require('../dist/bin/lib/paths');

interface McpStdioResponse {
  id?: number;
  result?: {
    serverInfo?: { name?: string };
    tools?: Array<{ name: string }>;
  };
}

async function runMcpStdioHandshake(
  command: string,
  args: string[],
  env: Record<string, string | undefined>
): Promise<{ responses: McpStdioResponse[]; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdoutBuffer = '';
    let stderrBuffer = '';
    const responses: McpStdioResponse[] = [];

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf-8');
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          responses.push(JSON.parse(line.trim()));
        } catch (e) {
          reject(new Error(`Corrupted JSON-RPC on stdout: ${line} (${e instanceof Error ? e.message : String(e)})`));
        }
      }
      if (responses.length >= 2) {
        child.kill();
        resolve({ responses, stderr: stderrBuffer });
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuffer += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      reject(err);
    });

    child.on('close', (code) => {
      if (responses.length < 2) {
        reject(new Error(`Process closed before completing handshake (exit ${code}). Stderr: ${stderrBuffer}`));
      }
    });

    const initReq = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test-harness', version: '1.0' }
      }
    }) + '\n';

    const toolsReq = JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list'
    }) + '\n';

    child.stdin.write(initReq);
    setTimeout(() => {
      try {
        child.stdin.write(toolsReq);
      } catch (_) { /* ignore */ }
    }, 100);
  });
}

async function runSuite() {
  process.stdout.write('Running fresh install MCP configuration & handshake verification...\n');

  const testSandbox = path.join(os.tmpdir(), `konoha_fresh_test_${Date.now()}`);
  fs.mkdirSync(testSandbox, { recursive: true });

  try {
    const cursorHome = path.join(testSandbox, 'cursor_home');
    const ompHome = path.join(testSandbox, 'omp_home');
    const projectDir = path.join(testSandbox, 'test_project');
    fs.mkdirSync(cursorHome, { recursive: true });
    fs.mkdirSync(ompHome, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });

    /* Cursor fresh setup verification */
    const cursorRes = ensureCursorSetup({
      home: cursorHome,
      projectRoot: projectDir,
      deployProject: true,
      appendProject: true,
      silent: true
    });
    assert.strictEqual(cursorRes.ok, true, 'Cursor setup should succeed');

    const cursorGlobalMcp = path.join(cursorHome, '.cursor', 'mcp.json');
    assert.strictEqual(fs.existsSync(cursorGlobalMcp), true, 'Cursor global mcp.json must exist');
    const cursorGlobalData = JSON.parse(fs.readFileSync(cursorGlobalMcp, 'utf-8'));

    assert.ok(cursorGlobalData.mcpServers.konoha, 'Cursor global config must contain konoha');
    assert.ok(cursorGlobalData.mcpServers.konoha.args[0], 'Launcher arg must exist');
    assert.strictEqual(
      cursorGlobalData.mcpServers.konoha.args[0].includes('${userHome}'),
      false,
      'Cursor launcher argument must NOT contain literal ${userHome}'
    );
    assert.ok(cursorGlobalData.mcpServers.konoha.env?.PATH, 'Cursor konoha must have env.PATH');

    assert.ok(!cursorGlobalData.mcpServers.semble, 'Cursor must not register the retired semble server');
    assert.ok(cursorGlobalData.mcpServers.aislop, 'Cursor global config must contain aislop');
    assert.strictEqual(cursorGlobalData.mcpServers.aislop.env?.AISLOP_NO_HISTORY, '1', 'Cursor aislop MCP must set AISLOP_NO_HISTORY=1');
    assert.strictEqual(
      cursorGlobalData.mcpServers.aislop.env?.AISLOP_CONFIG_PATH,
      path.join(cursorHome, '.cursor', 'aislop', 'config.yml'),
      'Cursor aislop MCP must resolve config from global Cursor harness dir'
    );

    const cursorProjMcp = path.join(projectDir, '.cursor', 'mcp.json');
    assert.strictEqual(fs.existsSync(cursorProjMcp), false, 'Cursor project mcp.json must NOT be injected into workspace');
    assert.strictEqual(fs.existsSync(path.join(projectDir, '.cursor')), false, 'Cursor setup must NOT create .cursor in workspace');

    /* OMP fresh setup verification */
    const ompRes = ensureOmpSetup({
      home: ompHome,
      projectRoot: projectDir,
      deployProject: true,
      silent: true
    });
    assert.strictEqual(ompRes.ok, true, 'OMP setup should succeed');
    assert.strictEqual(fs.existsSync(path.join(projectDir, '.omp')), false, 'OMP setup must NOT create .omp in workspace');

    const ompGlobalMcp = path.join(ompHome, '.omp', 'agent', 'mcp.json');
    assert.strictEqual(fs.existsSync(ompGlobalMcp), true, 'OMP agent mcp.json must exist');
    const ompGlobalData = JSON.parse(fs.readFileSync(ompGlobalMcp, 'utf-8'));

    assert.ok(ompGlobalData.mcpServers.konoha, 'OMP config must contain konoha');
    const ompLauncherPath = ompGlobalData.mcpServers.konoha.args[0];
    assert.ok(ompLauncherPath, 'OMP launcher arg must exist');
    assert.strictEqual(
      fs.existsSync(ompLauncherPath),
      true,
      `OMP launcher must point to a real file, got ${ompLauncherPath}`
    );
    assert.ok(ompGlobalData.mcpServers.konoha.env?.PATH, 'OMP konoha must have env.PATH');
    assert.ok(ompGlobalData.mcpServers.aislop, 'OMP global config must contain aislop');
    assert.strictEqual(ompGlobalData.mcpServers.aislop.env?.AISLOP_NO_HISTORY, '1', 'OMP aislop MCP must set AISLOP_NO_HISTORY=1');
    assert.strictEqual(
      ompGlobalData.mcpServers.aislop.env?.AISLOP_CONFIG_PATH,
      path.join(ompHome, '.omp', 'agent', 'aislop', 'config.yml'),
      'OMP aislop MCP must resolve config from global OMP harness dir'
    );

    assert.ok(!ompGlobalData.mcpServers.semble, 'OMP must not register the retired semble server');

    /* Stdio JSON-RPC Handshake verification */
    const targetLauncher = fs.existsSync(FILE_TOOLS_LAUNCHER_JS) ? FILE_TOOLS_LAUNCHER_JS : SERVER_PATH;
    const { responses, stderr } = await runMcpStdioHandshake(
      process.execPath,
      [targetLauncher],
      { ACTIVE_CLIENT: 'omp', KONOHA_CLIENT: 'omp' }
    );

    assert.strictEqual(responses.length >= 2, true, 'Must receive at least 2 JSON-RPC responses');
    const initResp = responses[0];
    assert.strictEqual(initResp.id, 1, 'First response ID must be 1');
    assert.strictEqual(initResp.result?.serverInfo?.name, 'konoha', 'Server name must be konoha');

    const toolsResp = responses[1];
    assert.strictEqual(toolsResp.id, 2, 'Second response ID must be 2');
    const discoveredTools = toolsResp.result?.tools;
    if (!Array.isArray(discoveredTools)) throw new Error('Tools must be an array');
    const toolNames = new Set(discoveredTools.map(t => t.name));
    assert.ok(toolNames.has('read_file_head'), 'Must expose read_file_head');
    assert.ok(toolNames.has('sannin'), 'Must expose sannin');
    assert.ok(toolNames.has('kage'), 'Must expose kage');

    process.stdout.write(`  ✓ Cursor MCP fresh config: PASS (no unexpanded variables, valid PATH)\n`);
    process.stdout.write(`  ✓ OMP MCP fresh config: PASS (valid launcher, schema, valid PATH)\n`);
    process.stdout.write(`  ✓ Stdio JSON-RPC initialize & tools/list: PASS (${discoveredTools.length} tools discovered)\n`);
    process.stdout.write('ALL FRESH INSTALL MCP CHECKS PASSED.\n');
  } finally {
    try {
      fs.rmSync(testSandbox, { recursive: true, force: true });
    } catch (_) { /* ignore */ }
  }
}

runSuite().catch((err) => {
  process.stderr.write(`FAIL: ${err.message}\n${err.stack}\n`);
  process.exit(1);
});
