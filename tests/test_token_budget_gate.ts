#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_token_budget_gate.js — Orchestration payload budget gate.
 *
 * Guards the two payloads Konoha pays for on every dispatch: the assembled
 * subagent prompt and the canonical tool schema surface. Also asserts that
 * repeat dispatches of the same task are byte-identical, because clients
 * cache prompt prefixes and any drift destroys that cache.
 */

const assert = require('assert');
const path = require('path');
const { Tiktoken } = require('js-tiktoken/lite');
const cl100kRanks = require('js-tiktoken/ranks/cl100k_base');
const cl100kEncoder = new Tiktoken(cl100kRanks.default ?? cl100kRanks);
const encode = (text: string): number[] => cl100kEncoder.encode(text, [], []);

const ROOT = path.resolve(__dirname, '..');
const PROMPT_CEILING_BYTES = 8000;
// 60 since `vault_list` and `vault_run` joined the served surface after
// `image_search` (58). This is a deliberate pin: adding a tool must move it here.
const CANONICAL_TOOL_COUNT = 60;
const LIMIT_CANONICAL_SCHEMA_TOKENS = 7600;
const SPAWNABLE = ['genin', 'kage', 'chunin', 'jonin', 'anbu', 'tokubetsu-jonin', 'akatsuki', 'yamanaka'];

const { runMcpAgent } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'memory_subagent_runner'));
const listToolSchemas = require(path.join(ROOT, 'dist', 'src', 'file_tools_router')).listToolSchemas;

console.log('Running test_token_budget_gate.js...');

// Canonical tool surface must not grow.
const schemas = listToolSchemas();
assert.strictEqual(schemas.length, CANONICAL_TOOL_COUNT, `tools/list must stay at ${CANONICAL_TOOL_COUNT} tools`);
const schemaTokens = encode(JSON.stringify(schemas)).length;
assert(
  schemaTokens <= LIMIT_CANONICAL_SCHEMA_TOKENS,
  `tools/list schema surface ${schemaTokens} tokens exceeds ${LIMIT_CANONICAL_SCHEMA_TOKENS}`
);

// Every spawnable agent's prompt stays under the ceiling.
const projectPath = process.cwd();
const built = new Map();
for (const agent of SPAWNABLE) {
  const raw = runMcpAgent(agent, { task: `Budget gate probe for ${agent}`, projectPath });
  const parsed = JSON.parse(raw);
  assert.strictEqual(parsed.status, 'ready', `${agent}: spawn prompt must build (got ${parsed.status})`);
  const bytes = Buffer.byteLength(parsed.instructions, 'utf8');
  assert(bytes <= PROMPT_CEILING_BYTES, `${agent}: prompt ${bytes} bytes exceeds ${PROMPT_CEILING_BYTES}`);
  assert(!Object.prototype.hasOwnProperty.call(parsed, 'tool_block'), `${agent}: dispatch payload must not carry a duplicate tool_block`);
  built.set(agent, parsed.instructions);
}

// Prefix-cache stability: same (agent, task) must render byte-identical.
const repeat = JSON.parse(runMcpAgent('genin', { task: 'Budget gate probe for genin', projectPath })).instructions;
assert.strictEqual(repeat, built.get('genin'), 'repeat dispatch of the same task must be byte-identical for prefix caching');

// Delegation envelope carries no stringified objects and no workflow bookkeeping.
const { buildDelegationEnvelope } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'sannin_router'));
const envelope = buildDelegationEnvelope({ agentName: 'genin', projectPath, prompt: 'map the routing module', routedSkills: [] });
assert(!envelope.text.includes('[object Object]'), 'soul tenets must render, not stringify');
assert(!envelope.recall.some((line) => line.includes('[flow_skill]')), 'workflow bookkeeping rows must not consume recall slots');
assert(encode(envelope.text).length <= 900, `delegation envelope ${encode(envelope.text).length} tokens exceeds 900`);

// Sibling findings must never push a prompt past the ceiling. Agents run
//    close to 8000 bytes, so the block has to shrink (or vanish) instead of
//    letting clampToBytes eat the system prompt.
const sharedContext = require(path.join(ROOT, 'dist', 'src', 'mcp', 'shared_context'));
const { getResolvedTaskDir } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'workflow_common'));
const probeTaskId = 'task-budget-shared-probe';
for (const agent of SPAWNABLE) {
  sharedContext.recordFinding({ agent, taskId: probeTaskId, summary: 'x'.repeat(400), verified: true, projectPath });
}
const probeTaskDir = getResolvedTaskDir(probeTaskId, projectPath);
const findingsReport: unknown[] = [];
for (const agent of SPAWNABLE) {
  const withFindings = JSON.parse(runMcpAgent(agent, { task: `Budget gate probe for ${agent}`, projectPath, taskDir: probeTaskDir }));
  const bytes = Buffer.byteLength(withFindings.instructions, 'utf8');
  assert(bytes <= PROMPT_CEILING_BYTES, `${agent}: prompt with findings ${bytes} bytes exceeds ${PROMPT_CEILING_BYTES}`);
  // The runner reserves the block's bytes before assembling the tail, so every
  //    spawnable agent must receive it. A dropped block means the reservation
  //    regressed, not that the agent ran out of room.
  assert(withFindings.instructions.includes('Shared Task Context'), `${agent}: sibling findings were dropped (${PROMPT_CEILING_BYTES - bytes} bytes free)`);
  findingsReport.push(`${agent}=${bytes}+block`);
}

console.log(`  prompt bytes: ${SPAWNABLE.map((a) => `${a}=${Buffer.byteLength(built.get(a), 'utf8')}`).join(' ')}`);
console.log(`  canonical schemas: ${schemas.length} tools, ${schemaTokens} tokens`);
console.log(`  with findings: ${findingsReport.join(' ')}`);

// Additional baseline documentation, external Aislop catalog check, and memory payload budgets
{
  const fs = require('fs');
  const os = require('os');
  const { spawnSync } = require('child_process');
  const BASELINE_DOC = path.join(ROOT, 'docs', 'architecture', 'TOKEN-BASELINE.md');
  assert(fs.existsSync(BASELINE_DOC), 'TOKEN-BASELINE.md must exist');
  const baselineText = fs.readFileSync(BASELINE_DOC, 'utf-8');
  assert(baselineText.includes('code-intelligence'), 'TOKEN-BASELINE.md must document native code intelligence');
  assert(baselineText.includes('Aislop MCP'), 'TOKEN-BASELINE.md must document Aislop MCP');

  const LIMIT_AISLOP = 350;
  const aislopDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'mcp', 'aislop');
  if (fs.existsSync(aislopDir)) {
    const files = fs.readdirSync(aislopDir).filter((n: string) => n.endsWith('.json')).sort();
    if (files.length > 0) {
      const parsed = files.map((n: string) => JSON.parse(fs.readFileSync(path.join(aislopDir, n), 'utf-8')));
      const tokens = encode(JSON.stringify(parsed)).length;
      if (tokens <= LIMIT_AISLOP) console.log(`  ✓ Aislop MCP schema tokens: ${tokens} <= ${LIMIT_AISLOP}`);
      else console.warn(`  ! Aislop MCP schema tokens: ${tokens} > ${LIMIT_AISLOP} (external package surface)`);
    }
  } else {
    console.log('  - Aislop MCP schema not deployed on this host; external surface skipped.');
  }

  const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
  const probeDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-token-probe-'));
  const memoryProbe = `
require('./tests/helpers/isolate_db.ts');
const { executeToolSync } = require('./dist/src/mcp/tool_dispatch');
const qp = executeToolSync('query_persona_memory', { query: 'test' }, 'sannin');
const lp = executeToolSync('list_persona_memories', {}, 'sannin');
const qproj = executeToolSync('query_project_memory', { query: 'test' }, 'sannin');
console.log(JSON.stringify({
  qp: typeof qp === 'string' ? qp : JSON.stringify(qp),
  lp: typeof lp === 'string' ? lp : JSON.stringify(lp),
  qproj: typeof qproj === 'string' ? qproj : JSON.stringify(qproj)
}));
`;
  let payloads: { qp: string; lp: string; qproj: string };
  try {
    const probe = spawnSync(process.execPath, ['-e', memoryProbe], {
      encoding: 'utf-8',
      cwd: ROOT,
      env: { ...process.env, KONOHA_DB_PATH: path.join(probeDbDir, 'probe.db') }
    });
    if (probe.status !== 0) {
      console.error(probe.stderr || probe.stdout);
      process.exit(1);
    }
    payloads = JSON.parse(probe.stdout.trim().split('\n').pop()!);
  } finally {
    tryRmSyncWithRetry(probeDbDir, { label: 'token_probe_db' });
  }
  const tokenCount = (t: unknown) => encode(String(t)).length;
  assert(tokenCount(payloads.qp) <= 200, `query_persona_memory regressed: ${tokenCount(payloads.qp)} > 200`);
  assert(tokenCount(payloads.lp) <= 350, `list_persona_memories regressed: ${tokenCount(payloads.lp)} > 350`);
  assert(tokenCount(payloads.qproj) <= 400, `query_project_memory regressed: ${tokenCount(payloads.qproj)} > 400`);
  console.log('  ✓ Memory tool payload token budgets verified');
}

console.log('PASS test_token_budget_gate.js');
