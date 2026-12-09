'use strict';

/**
 * Merged Cluster 7 suite: subagent MCP block injection & tool boundaries,
 * spawn name canonicalization across clients, and detached/attached tool policy.
 */

require('./helpers/isolate_db.ts');

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const server = require('../dist/src/server');
const { getDeployableAgentNames, normalizeAgentName } = require('@konoha/kernel');
const {
  CLIENT_SPAWN,
  SPAWNABLE_SUBAGENTS,
  buildSpawnDirective,
  buildParallelSpawnDirective,
  buildAdvisorStartupDirective
} = require('../dist/src/mcp/lazy_subagent');
const contract = require('../dist/src/mcp/subagent_tool_contract');
const { buildSubagentMcpBlock } = require('../dist/src/mcp/memory_subagent_runner');

function runSubagentMcpBlock(): void {
  console.log('\n=== 1. Subagent MCP Block & Tool Boundaries ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent_mcp_block_'));
  const subagents = ['genin', 'chunin', 'kage', 'jonin', 'anbu', 'tokubetsu-jonin'];

  const invoke = (agentName: string): string => {
    if (server.SESSION_TURNS) server.SESSION_TURNS.clear();
    const res = JSON.parse(
      server.runMcpAgent(agentName, 'Analyze this codebase and improve it.', null, null, null, null, null, tmpDir)
    );
    return res.instructions || '';
  };

  try {
    const textKage = invoke('kage');
    const blockIdx = textKage.indexOf('MCP Tools Available To You');
    const taskIdx = textKage.indexOf('## TASK INSTRUCTIONS');
    assert.ok(blockIdx > -1 && taskIdx > -1 && blockIdx < taskIdx, 'MCP block must appear before TASK INSTRUCTIONS');

    for (const a of subagents) {
      const text = invoke(a);
      for (const req of ['mcp__konoha__sannin', 'mcp__konoha__find_skill', 'mcp__konoha__get_skill', 'mcp__konoha__code_search']) {
        assert.ok(text.includes(req), `${a} missing ${req}`);
      }
      assert.ok(!text.includes('mcp__semble__'), `${a} must not reference the retired semble server`);
    }

    for (const role of ['genin', 'kage']) {
      const text = invoke(role);
      const toolsSection = text.slice(text.indexOf('## MCP Tools Available To You'), text.indexOf('### Strict Tool Boundaries'));
      assert.ok(toolsSection.includes('aislop_scan') && toolsSection.includes('aislop_why'), `${role} missing aislop scan/why`);
      assert.ok(!toolsSection.includes('aislop_fix') && !toolsSection.includes('aislop_baseline'), `${role} must not expose fix/baseline`);
    }

    for (const role of ['jonin', 'anbu']) {
      const text = invoke(role);
      const toolsSection = text.slice(text.indexOf('## MCP Tools Available To You'), text.indexOf('### Strict Tool Boundaries'));
      assert.ok(toolsSection.includes('aislop_scan') && toolsSection.includes('aislop_why') && toolsSection.includes('aislop_fix'));
      assert.ok(!toolsSection.includes('aislop_baseline'), `${role} must not have aislop_baseline`);
    }
    console.log('  ✓ MCP block ordering, shared tools, and role boundaries passed');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

function runSubagentSpawnNames(): void {
  console.log('\n=== 2. Subagent Spawn Name Canonicalization ===');
  const CLIENTS = Object.keys(CLIENT_SPAWN);
  const DEPLOYABLE = getDeployableAgentNames() as string[];
  const MCP_STYLE_NAMES = DEPLOYABLE.map((name) => name.replace(/-/g, '_'));
  const cliAgentToken = (directive: string): string | null => {
    const match = directive.match(/run-agent[^\n]*?--agent ([A-Za-z0-9_-]+)/);
    return match ? match[1] : null;
  };

  assert.strictEqual(normalizeAgentName('tokubetsu_jonin'), 'tokubetsu-jonin');
  assert.strictEqual(normalizeAgentName('mcp_tokubetsu_jonin'), 'mcp-tokubetsu-jonin');
  assert.ok(DEPLOYABLE.includes(normalizeAgentName('tokubetsu_jonin')));

  for (const name of MCP_STYLE_NAMES) {
    assert.ok(DEPLOYABLE.includes(normalizeAgentName(name)), `${name} normalizes to non-deployable`);
  }

  for (const client of CLIENTS) {
    const desc = CLIENT_SPAWN[client];
    for (const name of [...DEPLOYABLE, ...MCP_STYLE_NAMES]) {
      const directive = buildSpawnDirective({ client, agent: name, prompt: 'x' });
      assert.ok(!directive.includes('tokubetsujonin'), `${client}/${name} collapsed tokubetsu-jonin`);
      const token = cliAgentToken(directive);
      if (token !== null) assert.ok(DEPLOYABLE.includes(normalizeAgentName(token)), `${client}/${name} invalid CLI --agent ${token}`);
    }
    if (desc?.tool) {
      for (const name of DEPLOYABLE) {
        const expected = name === 'sannin' ? 'kage' : name;
        const nativeCall = buildSpawnDirective({ client, agent: name, prompt: 'x' }).split('(CLI fallback:')[0];
        assert.ok(nativeCall.includes(expected), `${client}/${name} native call omits ${expected}`);
      }
    }
    const advToken = cliAgentToken(buildAdvisorStartupDirective({ client }).cli_fallback || '');
    assert.strictEqual(advToken, 'advisor');
    assert.ok(advToken !== null && DEPLOYABLE.includes(advToken));
  }

  for (const name of SPAWNABLE_SUBAGENTS) {
    assert.ok(DEPLOYABLE.includes(name), `${name} is spawnable but not deployable`);
  }

  const parallel = buildParallelSpawnDirective({
    client: 'omp',
    dispatches: [
      { agent: 'tokubetsu_jonin', task: 'write the docs' },
      { agent: 'anbu', task: 'fix the bug' }
    ]
  });
  assert.ok(!parallel.includes('tokubetsujonin') && parallel.includes('tokubetsu-jonin'));
  const parallelCli = parallel.match(/--agents ([A-Za-z0-9_,-]+)/);
  assert.ok(parallelCli);
  for (const token of parallelCli[1].split(',')) {
    assert.ok(DEPLOYABLE.includes(normalizeAgentName(token)), `parallel agent ${token} not deployable`);
  }
  console.log(`  ✓ Spawn name normalization across ${CLIENTS.length} clients verified`);
}

function runSubagentToolContract(): void {
  console.log('\n=== 3. Subagent Tool Contract & Detached Mode ===');
  const attachedStatus = { mcpKonoha: true, mcpAislop: true };
  const detachedStatus = { mcpKonoha: false, mcpAislop: false };

  const handshakePolicy = contract.resolveSubagentToolPolicy({ client: 'omp', mcpAttached: true });
  assert.strictEqual(handshakePolicy.attached, true);
  assert.strictEqual(handshakePolicy.source, 'dispatch_handshake');
  assert.ok(buildSubagentMcpBlock('omp', 'jonin', { mcpAttached: true, statusResolver: () => detachedStatus }).includes('mcp__konoha__read_file_range'));

  const detached = buildSubagentMcpBlock('cursor', 'jonin', { statusResolver: () => detachedStatus });
  assert.ok(!detached.includes('- `mcp__konoha__') && !detached.includes('- `mcp__semble__'));
  assert.ok(detached.includes('No Konoha MCP server is registered') && Buffer.byteLength(detached, 'utf8') < 400);

  const claudeAnbu = buildSubagentMcpBlock('claude', 'anbu', { statusResolver: () => attachedStatus });
  assert.ok(claudeAnbu.includes('mcp__konoha__read_file_head') && claudeAnbu.includes('mcp__aislop__aislop_fix'));

  assert.strictEqual(contract.resolveSubagentToolPolicy({ client: 'pi', statusResolver: () => ({ installed: true }) }).source, 'unverified');
  assert.strictEqual(
    contract.resolveSubagentToolPolicy({ client: 'codex', statusResolver: () => { throw new Error('config unreadable'); } }).source,
    'status_error'
  );
  assert.strictEqual(contract.resolveSubagentToolPolicy({ client: null, statusResolver: () => detachedStatus }).source, 'unverified');

  const saved = Buffer.byteLength(buildSubagentMcpBlock('omp', 'jonin', { statusResolver: () => attachedStatus }), 'utf8')
    - Buffer.byteLength(buildSubagentMcpBlock('omp', 'jonin', { statusResolver: () => detachedStatus }), 'utf8');
  assert.ok(saved > 1000, `expected >1000 bytes saved, got ${saved}`);
  assert.ok(buildSubagentMcpBlock('omp', 'mystery-ninja', { statusResolver: () => attachedStatus }).includes('mcp__konoha__use_skills'));
  console.log('  ✓ Detached/attached subagent tool contract verified');
}

async function run(): Promise<void> {
  console.log('Running test_subagent_surface merged suite...');
  runSubagentMcpBlock();
  runSubagentSpawnNames();
  runSubagentToolContract();
  console.log('\nAll test_subagent_surface assertions passed cleanly!');
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
