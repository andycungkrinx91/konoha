'use strict';

/**
 * Merged Cluster 7 suite: MCP tool router smoke checks, served tool schema
 * manifest budgets, stdio JSON-RPC protocol integrity, subagent contract
 * parity, and lightweight AGENTS.md parity.
 */

require('./helpers/isolate_db.ts');

const assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const router = require(path.join(ROOT, 'dist', 'src', 'file_tools_router.js'));
const { FILE_TOOLS_LAUNCHER_JS, SERVER_PATH } = require('../dist/bin/lib/paths');

function runMcpE2e(): void {
  console.log('\n=== 1. MCP Router Handler E2E Smoke ===');
  const tools = router.TOOL_HANDLERS;
  let passed = 0;
  let failed = 0;

  const testFile = path.join(ROOT, 'src', 'server.ts');
  const testDir = path.join(ROOT, 'src');
  const dummyTaskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-mcp-e2e-'));
  try {
    const dummyFlowPath = path.join(dummyTaskDir, 'flow.json');
    fs.writeFileSync(dummyFlowPath, JSON.stringify([{ action: 'snapshot' }]));
    const dummyOutPath = path.join(dummyTaskDir, 'flow.spec.js');

    const universalPayload = {
      action: 'status',
      file_path: testFile,
      path: testFile,
      dir: testDir,
      lines: 10,
      start_line: 1,
      end_line: 10,
      query: 'build',
      pattern: 'build',
      task_dir: dummyTaskDir,
      name: 'sannin-skill',
      keyword: 'build',
      description: 'dummy desc',
      framework: 'nuxt',
      source_dir: testDir,
      flow_path: dummyFlowPath,
      out_path: dummyOutPath,
      skip_verification: true,
      mock_report: { suites: [] }
    };

    for (const toolName of Object.keys(tools)) {
      try {
        const handler = tools[toolName];
        if (!handler) throw new Error(`Handler ${toolName} not found`);
        const result = handler(universalPayload);
        if (result.error) throw new Error(result.error);
        if (!result) throw new Error('Empty response');
        passed += 1;
      } catch (err) {
        console.error(`FAIL [${toolName}]: ${err instanceof Error ? err.message : String(err)}`);
        failed += 1;
      }
    }
    assert.strictEqual(failed, 0, `${failed} MCP handler(s) threw or returned errors`);
    console.log(`  ✓ ${passed} MCP handler(s) passed smoke execution`);
  } finally {
    rmSyncWithRetry(dummyTaskDir, { recursive: true, force: true, maxRetries: 10 });
  }
}

function runMcpManifestBudget(): void {
  console.log('\n=== 2. MCP Manifest Schema & Context Budget ===');
  const tools = router.listToolSchemas();
  const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const TOTAL_BUDGET_BYTES = 32000;
  const TOOL_BUDGET_BYTES = 1300;
  const SERVED_TOOL_COUNT = 58;
  const DELEGATION_PREAMBLE = ['task', 'context', 'task_id', 'session_id'];
  const DELEGATION_TOOLS = [
    'sannin', 'kage', 'genin', 'chunin', 'jonin', 'anbu',
    'tokubetsu_jonin', 'akatsuki', 'yamanaka'
  ];

  assert.strictEqual(tools.length, SERVED_TOOL_COUNT);
  const total = bytesOf(tools);
  assert.ok(total <= TOTAL_BUDGET_BYTES, `manifest is ${total} B, budget ${TOTAL_BUDGET_BYTES} B`);

  const over = tools
    .map((t: { name: string }) => [t.name, bytesOf(t)])
    .filter(([, size]: [string, number]) => size > TOOL_BUDGET_BYTES);
  assert.deepStrictEqual(over, [], `over budget: ${JSON.stringify(over)}`);

  const names = tools.map((t: { name: string }) => t.name);
  assert.strictEqual(new Set(names).size, names.length);

  const seenDesc = new Map<string, string>();
  for (const tool of tools) {
    assert.ok(tool.description && tool.description.trim().length > 0, `${tool.name} needs a description`);
    const schema = tool.inputSchema;
    assert.ok(schema, `${tool.name} needs an inputSchema`);
    assert.strictEqual(schema.type, 'object', `${tool.name} schema must be an object`);
    assert.strictEqual(schema.additionalProperties, false, `${tool.name} must reject unknown properties`);
    if (Array.isArray(schema.anyOf)) {
      for (const branch of schema.anyOf) {
        assert.ok(Array.isArray(branch.required) && branch.required.length > 0,
          `${tool.name} anyOf branch lost its required array`);
      }
    }
    const key = tool.description.trim();
    assert.ok(!seenDesc.has(key), `${tool.name} duplicates description of ${seenDesc.get(key)}`);
    seenDesc.set(key, tool.name);
  }
  assert.ok(tools.some((t: { inputSchema: { anyOf?: unknown } }) => Array.isArray(t.inputSchema.anyOf)),
    'expected file tools to declare alias alternatives');

  for (const name of DELEGATION_TOOLS) {
    const tool = tools.find((t: { name: string }) => t.name === name);
    assert.ok(tool, `${name} must be served`);
    for (const key of DELEGATION_PREAMBLE) {
      assert.ok(tool.inputSchema.properties[key], `${name} lost the ${key} parameter`);
    }
  }

  const budgetCheck = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'measure_context_budget.ts'), '--check'], {
    encoding: 'utf8',
    cwd: ROOT
  });
  assert.strictEqual(budgetCheck.status, 0, `measure_context_budget --check failed:\n${budgetCheck.stdout}${budgetCheck.stderr}`);
  console.log(`  ✓ ${tools.length} tools (${total} B) and context budgets verified`);
}

async function runMcpProtocolIntegrity(): Promise<void> {
  console.log('\n=== 3. Stdio MCP Protocol Integrity ===');
  const launcher = fs.existsSync(FILE_TOOLS_LAUNCHER_JS) ? FILE_TOOLS_LAUNCHER_JS : SERVER_PATH;
  const child = spawn(process.execPath, [launcher], {
    env: { ...process.env, ACTIVE_CLIENT: 'omp', KONOHA_CLIENT: 'omp' },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  let stdoutBuffer = '';
  let stderrBuffer = '';
  const responses: Array<{ id?: number; error?: unknown; result?: Record<string, unknown> }> = [];

  const donePromise = new Promise<{ responses: typeof responses }>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          responses.push(JSON.parse(line.trim()));
        } catch (e) {
          reject(new Error(`Corrupted JSON-RPC line on stdout: ${line} (${e instanceof Error ? e.message : String(e)})`));
        }
      }
      if (responses.length >= 3) {
        child.kill();
        resolve({ responses });
      }
    });
    child.stderr.on('data', (chunk: Buffer) => { stderrBuffer += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code: number | null) => {
      if (responses.length < 3) {
        reject(new Error(`Process terminated prematurely (code ${code}). Stderr: ${stderrBuffer}`));
      }
    });
  });

  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 101,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'omp-tester', version: '2.2.18' } }
  }) + '\n');

  setTimeout(() => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 102, method: 'tools/list' }) + '\n');
  }, 50);

  setTimeout(() => {
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 103,
      method: 'tools/call',
      params: { name: 'read_file_head', arguments: { file_path: 'package.json', max_lines: 5 } }
    }) + '\n');
  }, 100);

  const { responses: resps } = await donePromise;
  assert.ok(resps.length >= 3, 'Expected at least 3 responses');
  const r1 = resps.find((r) => r.id === 101);
  assert.ok(r1?.result && (r1.result.serverInfo as { name?: string })?.name === 'konoha', 'Server name must be konoha');
  const r2 = resps.find((r) => r.id === 102);
  const r2ToolCount = r2?.result && Array.isArray(r2.result.tools) ? (r2.result.tools as unknown[]).length : 0;
  assert.ok(r2ToolCount >= 20, 'Should expose canonical tools');
  const r3 = resps.find((r) => r.id === 103);
  assert.ok(r3?.result && !r3.error, 'tools/call read_file_head must succeed');
  console.log(`  ✓ Handshake, discovery (${r2ToolCount} tools), and JSON-RPC execution passed`);
}

function runMcpSubagentAndTableParity(): void {
  console.log('\n=== 4. Subagent Contract & AGENTS Template Parity ===');
  const source = path.join(ROOT, 'src/templates/skills/konoha/references/mcp-tools-block.md');
  const deployed = path.join(ROOT, '.agents/skills/konoha/references/mcp-tools-block.md');
  if (!fs.existsSync(deployed) && fs.existsSync(source)) {
    fs.mkdirSync(path.dirname(deployed), { recursive: true });
    fs.copyFileSync(source, deployed);
  }
  assert.ok(fs.existsSync(source) && fs.existsSync(deployed), 'MCP tool block files must exist');
  assert.ok(fs.readFileSync(source).equals(fs.readFileSync(deployed)), 'canonical and deployed MCP tool blocks differ');

  const blockContent = fs.readFileSync(source, 'utf8');
  for (const phrase of [
    'Konoha is mandatory',
    'Code intelligence is mandatory',
    'RTK is mandatory',
    'Resume safety',
    'mcp__konoha__code_search',
    'mcp__konoha__find_skill'
  ]) {
    assert.ok(blockContent.includes(phrase), `MCP subagent contract missing: ${phrase}`);
  }

  const amContent = fs.readFileSync(path.join(ROOT, 'src/agent_manager.ts'), 'utf8');
  const tmContent = fs.readFileSync(path.join(ROOT, 'src/templates/AGENTS.md'), 'utf8');
  assert.doesNotMatch(amContent, /cloudrun|cloud-run/i, 'src/agent_manager.ts must not contain cloudrun hint');
  assert.doesNotMatch(tmContent, /cloudrun|cloud-run/i, 'src/templates/AGENTS.md must not contain cloudrun hint');
  assert.ok(tmContent.includes('Konoha is mandatory') && tmContent.includes('Code intelligence is mandatory'));
  assert.ok(Buffer.byteLength(tmContent, 'utf8') < 1600, 'template must be lightweight (< 1.6KB)');
  console.log('  ✓ MCP subagent contract and template parity passed');
}

async function run(): Promise<void> {
  console.log('Running test_mcp_surface merged suite...');
  runMcpE2e();
  runMcpManifestBudget();
  await runMcpProtocolIntegrity();
  runMcpSubagentAndTableParity();
  console.log('\nAll test_mcp_surface assertions passed cleanly!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
