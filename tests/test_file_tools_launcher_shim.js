'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

function runMcpHandshake(entryPath, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entryPath], {
      cwd: cwd || REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let done = false;
    const responses = [];

    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill('SIGTERM');
      reject(new Error(`Timeout waiting for MCP response from ${entryPath}. stderr=${stderr}`));
    }, 10000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      const lines = stdout.split('\n');
      stdout = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          responses.push(JSON.parse(line));
        } catch (err) {
          if (!done) {
            done = true;
            clearTimeout(timer);
            child.kill('SIGTERM');
            reject(new Error(`Invalid JSON line from ${entryPath}: ${line} (${err.message})`));
          }
          return;
        }
      }
      if (responses.length >= 2 && !done) {
        done = true;
        clearTimeout(timer);
        child.kill('SIGTERM');
        resolve(responses);
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('exit', (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        reject(new Error(`${entryPath} exited prematurely with code ${code}; stderr=${stderr}`));
      }
    });

    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'shim-regression-test', version: '1.0' }
      }
    }) + '\n');

    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {}
    }) + '\n');
  });
}

async function main() {
  console.log('Testing launcher & server compiled-output shims...');

  const launcherPath = path.join(REPO_ROOT, 'src', 'file_tools_launcher.js');
  const directResponses = await runMcpHandshake(launcherPath, REPO_ROOT);
  const initResp = directResponses.find((r) => r.id === 1);
  const listResp = directResponses.find((r) => r.id === 2);
  assert(initResp && initResp.result && initResp.result.serverInfo, 'Expected initialize serverInfo from src/file_tools_launcher.js');
  assert(listResp && listResp.result && Array.isArray(listResp.result.tools), 'Expected tools array from src/file_tools_launcher.js');
  assert(listResp.result.tools.length >= 30, `Expected >= 30 tools, got ${listResp.result.tools.length}`);
  console.log(`  ok   direct src/file_tools_launcher.js (${listResp.result.tools.length} tools)`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_launcher_shim_'));
  try {
    const symlinkLauncher = path.join(tmpRoot, 'file_tools_launcher.js');
    const symlinkMcp = path.join(tmpRoot, 'file_tools_mcp.js');
    fs.symlinkSync(launcherPath, symlinkLauncher);
    fs.symlinkSync(path.join(REPO_ROOT, 'src', 'file_tools_mcp.js'), symlinkMcp);
    fs.writeFileSync(path.join(tmpRoot, '.node_exec_path'), process.execPath + '\n', 'utf8');

    const symlinkResponses = await runMcpHandshake(symlinkLauncher, tmpRoot);
    const symlinkList = symlinkResponses.find((r) => r.id === 2);
    assert(symlinkList && symlinkList.result && Array.isArray(symlinkList.result.tools));
    assert(symlinkList.result.tools.length >= 30, 'Expected tools/list via symlinked runtime dir');
    console.log(`  ok   symlinked launcher + .node_exec_path (${symlinkList.result.tools.length} tools)`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const serverPath = path.join(REPO_ROOT, 'src', 'server.js');
  const cliOk = spawnSync(process.execPath, [serverPath, '--tool', 'file_info', JSON.stringify({ path: 'package.json' })], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  });
  assert.strictEqual(cliOk.status, 0, `src/server.js --tool file_info failed: ${cliOk.stderr} stdout=${cliOk.stdout}`);
  const parsed = JSON.parse((cliOk.stdout || '').trim());
  assert.strictEqual(parsed.basename, 'package.json', 'Expected package.json metadata from src/server.js CLI');
  assert(parsed.size_bytes > 0, 'Expected positive file size from src/server.js CLI');

  const cliBadJson = spawnSync(process.execPath, [serverPath, '--tool', 'file_info', '{bad'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  });
  assert.notStrictEqual(cliBadJson.status, 0, 'Expected non-zero exit for invalid --args JSON');
  console.log('  ok   src/server.js CLI forwarding');
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
