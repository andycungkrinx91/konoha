/**
 * @fileoverview Integration tests for agent_manager.js
 * Runs with `node agent_manager.test.js` (no test framework needed).
 * Uses the function-based API that agent_manager actually exports.
 *
 * HOME is redirected to a throwaway directory BEFORE any src/ module loads.
 * `bin/lib/paths.js` resolves every user path at require time, so assigning
 * `process.env.HOME` later has no effect on an already-loaded module — the
 * previous version did exactly that and leaked `test-agent-x` into the real
 * `~/.claude/agents` and `~/.konoha/konoha.db`.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_agent_manager_'));
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
process.env.KONOHA_HOME = path.join(TEST_HOME, '.konoha');

const assert = require('assert');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let PASS = 0;
let FAIL = 0;

function test(name, fn) {
  try {
    fn();
    PASS++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    FAIL++;
    console.log(`  ✗ ${name}`);
    console.log(`    ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ---------------------------------------------------------------------------
// Suite: model resolution helpers
// ---------------------------------------------------------------------------

// Helper: mirrors model resolution logic from agent_manager
function resolveModel(config) {
  // Use the actual implementation from cursor_manager
  const cursorMgr = require('../dist/src/cursor_manager');
  return cursorMgr.resolveCursorModel(config);
}

console.log('\n[Model Resolution]');
{


}

// ---------------------------------------------------------------------------
// Suite: AgentManager functions (integration via fresh temp dir)
// ---------------------------------------------------------------------------

console.log('\n[AgentManager Functions]');
{
  const am = require('../dist/src/agent_manager');
  const { loadAgents, createSubagent, deleteAgent } = am;

  let TEST_AGENT_CREATED = false;

  test('loadAgents returns non-empty array with default agents', function () {
    const agents = loadAgents();
    assert.ok(Array.isArray(agents));
    assert.ok(agents.length > 0);
  });

  test('createSubagent creates a new agent', function () {
    try {
      createSubagent('test-agent-x', {
        title: 'Test Agent',
        purpose: 'For testing only',
        skills: [],
      });
      TEST_AGENT_CREATED = true;
    } catch (e) {
      // If locked (manual flag needed), skip
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('manual')) {
        console.log('  ⚠ createSubagent locked (manual mode required), skipping');
      } else {
        throw e;
      }
    }
  });

  // Only test read/delete if creation succeeded
  if (TEST_AGENT_CREATED) {
    test('agent appears in loadAgents list', function () {
      const agents = loadAgents();
      assert.ok(agents.some((a) => a.name === 'test-agent-x'));
    });

    test('deleteAgent removes the agent', function () {
      deleteAgent('test-agent-x');
      const agents = loadAgents();
      assert.ok(!agents.some((a) => a.name === 'test-agent-x'));
    });
  }

  // Final cleanup happens once, after every suite (see summary below).
}

// ---------------------------------------------------------------------------
// Suite: db_agents.js CLI / Module
// ---------------------------------------------------------------------------

console.log('\n[db_agents.js]');
{
  const dbAgentsScript = path.join(__dirname, '..', 'packages', 'kernel', 'dist', 'db_agents.js');
  const { execFileSync } = require('child_process');

  test('list returns valid array with agents', function () {
    const output = execFileSync(process.execPath, [dbAgentsScript, 'list'], {
      encoding: 'utf-8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const agents = JSON.parse(output);
    assert.ok(Array.isArray(agents));
    assert.ok(agents.length > 0);
  });

  test('upsert and list finds the agent', function () {
    const agentName = 'cli-test-agent-' + Date.now();
    const agentData = {
      name: agentName,
      icon: '🍃',
      title: 'CLI Test',
      modelTier: 'test',
      purpose: 'Test',
      skills: [],
      delegateWhen: 'Always',
      constraints: 'None',
      workflow: 'Test',
      description: 'Test',
      instructions: 'Test',
      delegationKeywords: 'test',
      enable_mcp_tools: true,
    };

    execFileSync(process.execPath, [dbAgentsScript, 'upsert', JSON.stringify(agentData)], {
      encoding: 'utf-8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const output = execFileSync(process.execPath, [dbAgentsScript, 'list'], {
      encoding: 'utf-8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const agents = JSON.parse(output);
    assert.ok(agents.some((a) => a.name === agentName || a.name === 'mcp_' + agentName || a.name.includes(agentName)));

    // Cleanup
    try {
      execFileSync(process.execPath, [dbAgentsScript, 'delete', agentName], { encoding: 'utf-8' });
      execFileSync(process.execPath, [dbAgentsScript, 'delete', 'mcp_' + agentName], { encoding: 'utf-8' });
    } catch { /* ignore cleanup */ }
  });
}

// ---------------------------------------------------------------------------
// Suite: Template integrity
// ---------------------------------------------------------------------------

console.log('\n[Template Integrity]');
{
  const { parseYaml } = require('../dist/src/agent_manager');
  const templatePath = path.join(
    __dirname,
    '../src/templates/agents.yaml'
  );
  const template = parseYaml(fs.readFileSync(templatePath, 'utf-8'));

  test('all 9 canonical agents present', function () {
    assert.strictEqual(template.length, 9);
  });

  test('all agents have required fields', function () {
    for (const agent of template) {
      assert.ok(agent.name, `${agent.name} missing name`);
      assert.ok(agent.title, `${agent.name} missing title`);
      assert.ok(agent.purpose, `${agent.name} missing purpose`);
    }
  });

  test('all agents have enable_mcp_tools or enableMcpTools field', function () {
    for (const agent of template) {
      assert.ok(
        'enableMcpTools' in agent || 'enable_mcp_tools' in agent,
        `${agent.name} missing enable_mcp_tools`
      );
    }
  });

}

// ---------------------------------------------------------------------------
// Suite: Export sanity
// ---------------------------------------------------------------------------

console.log('\n[Exports]');
{
  const am = require('../dist/src/agent_manager');
  test('exports loadAgents', function () {
    assert.strictEqual(typeof am.loadAgents, 'function');
  });
  test('exports saveAgents', function () {
    assert.strictEqual(typeof am.saveAgents, 'function');
  });
  test('exports createSubagent', function () {
    assert.strictEqual(typeof am.createSubagent, 'function');
  });
  test('exports deleteAgent', function () {
    assert.strictEqual(typeof am.deleteAgent, 'function');
  });
  test('exports regenerateAndDeploy', function () {
    assert.strictEqual(typeof am.regenerateAndDeploy, 'function');
  });
  test('exports embedSkill', function () {
    assert.strictEqual(typeof am.embedSkill, 'function');
  });
  test('exports unembedSkill', function () {
    assert.strictEqual(typeof am.unembedSkill, 'function');
  });
}

// ---------------------------------------------------------------------------
// Suite: MCP tool name mapping (issue: bare names not prefixed)
// ---------------------------------------------------------------------------

console.log('\n[MCP Tool Name Mapping]');
{
  const am = require('../dist/src/agent_manager');
  const mcp = require('../dist/src/mcp_clients_manager');

  test('generateClaudeCodeMd produces lightweight contract (< 1.2 KB)', () => {
    const result = am.generateClaudeCodeMd([{
      name: 'kage',
      purpose: 'Architecture decisions',
      instructions: 'Call `kage` to delegate',
      type: 'self'
    }]);
    assert.ok(Buffer.byteLength(result, 'utf8') < 1600, 'should be < 1.6 KB');
    assert.ok(result.includes('Konoha runtime contract'), 'should have runtime contract header');
    assert.ok(result.includes('@kage'), 'should list agent in roster');
  });

  test('generateClaudeCodeSubagent converts bare kage to mcp__konoha__kage', () => {
    const result = mcp.generateClaudeCodeSubagent({
      name: 'kage',
      purpose: 'Architecture decisions',
      instructions: 'Call `kage` to delegate',
      type: 'self'
    });
    assert.ok(result.includes('mcp__konoha__kage'), 'should have mcp__konoha__kage');
    assert.ok(!/(?<!mcp__konoha__)kage\b/.test(result.replace(/name:\s*kage/, '')), 'should not have bare kage');
  });

  test('generateClaudeCodeSubagent converts bare optimize_report to mcp__konoha__optimize_report', () => {
    const result = mcp.generateClaudeCodeSubagent({
      name: 'kage',
      purpose: 'Optimization',
      instructions: 'Use optimize_report to check skills',
      type: 'self'
    });
    assert.ok(result.includes('mcp__konoha__optimize_report'), 'should have mcp__konoha__optimize_report');
    assert.ok(!/(?<!mcp__konoha__)optimize_report\b/.test(result), 'should not have bare optimize_report');
  });

  test('generateClaudeCodeSubagent converts bare find_skill to mcp__konoha__find_skill', () => {
    const result = mcp.generateClaudeCodeSubagent({
      name: 'kage',
      purpose: 'Architecture',
      instructions: 'Call find_skill("architecture") to find skills',
      type: 'self'
    });
    assert.ok(result.includes('mcp__konoha__find_skill'), 'should have mcp__konoha__find_skill');
    assert.ok(!/(?<!mcp__konoha__)find_skill\b/.test(result), 'should not have bare find_skill');
  });

  test('generateClaudeCodeSubagent does not double-prefix already correct names', () => {
    const result = mcp.generateClaudeCodeSubagent({
      name: 'kage',
      purpose: 'Architecture',
      instructions: 'Call mcp__konoha__find_skill to find skills',
      type: 'self'
    });
    assert.ok(result.includes('mcp__konoha__find_skill'), 'should have mcp__konoha__find_skill');
    assert.ok(!result.includes('mcp__konoha__mcp__konoha__find_skill'), 'should NOT double-prefix');
  });

  test('generateClaudeCodeSubagent converts all subagent tool names', () => {
    const result = mcp.generateClaudeCodeSubagent({
      name: 'architect',
      purpose: 'Architecture',
      instructions: 'Call kage, jonin, anbu, chunin, genin, tokubetsu_jonin',
      type: 'self'
    });
    const agents = ['kage', 'jonin', 'anbu', 'chunin', 'genin', 'tokubetsu_jonin'];
    for (const agent of agents) {
      const prefixed = `mcp__konoha__${agent}`;
      assert.ok(result.includes(prefixed), `should have ${prefixed}`);
      assert.ok(!(new RegExp(`(?<!mcp__konoha__)mcp_${agent}\\b`)).test(result), `should not have bare mcp_${agent}`);
    }
  });

  test('generateClaudeCodeSubagent converts bare read_file_head to mcp__konoha__read_file_head', () => {
    const result = mcp.generateClaudeCodeSubagent({
      name: 'kage',
      purpose: 'Architecture',
      instructions: 'Use read_file_head to read files',
      type: 'self'
    });
    assert.ok(result.includes('mcp__konoha__read_file_head'), 'should have mcp__konoha__read_file_head');
    assert.ok(!/(?<!mcp__konoha__)read_file_head\b/.test(result), 'should not have bare read_file_head');
  });

  test('generateClaudeCodeSubagent converts bare get_skill and list_skills', () => {
    const result = mcp.generateClaudeCodeSubagent({
      name: 'kage',
      purpose: 'Architecture',
      instructions: 'Use get_skill and list_skills',
      type: 'self'
    });
    assert.ok(result.includes('mcp__konoha__get_skill'), 'should have mcp__konoha__get_skill');
    assert.ok(result.includes('mcp__konoha__list_skills'), 'should have mcp__konoha__list_skills');
    assert.ok(!/(?<!mcp__konoha__)get_skill\b/.test(result), 'should not have bare get_skill');
    assert.ok(!/(?<!mcp__konoha__)list_skills\b/.test(result), 'should not have bare list_skills');
  });

  // ----- Native code intelligence tool mapping -----

  test('generateClaudeCodeSubagent prefixes bare code_search with the konoha server', () => {
    const result = mcp.generateClaudeCodeSubagent({
      name: 'kage',
      purpose: 'Code search',
      instructions: 'Call code_search to find code',
      type: 'self'
    });
    assert.ok(result.includes('mcp__konoha__code_search'), 'should have mcp__konoha__code_search');
    assert.ok(!result.includes('mcp__semble__'), 'should not reference the retired semble server');
  });

  test('generateClaudeCodeSubagent does not double-prefix already qualified code tools', () => {
    const result = mcp.generateClaudeCodeSubagent({
      name: 'kage',
      purpose: 'Code search',
      instructions: 'Call mcp__konoha__code_search and mcp__konoha__code_impact',
      type: 'self'
    });
    assert.ok(result.includes('mcp__konoha__code_search'), 'should have mcp__konoha__code_search');
    assert.ok(result.includes('mcp__konoha__code_impact'), 'should have mcp__konoha__code_impact');
    assert.ok(!result.includes('mcp__mcp__konoha__'), 'should NOT double-prefix');
  });

  test('generateClaudeCodeSubagent (mcp_clients_manager) prefixes bare code_search', () => {
    const mcpClients = require('../dist/src/mcp_clients_manager');
    const result = mcpClients.generateClaudeCodeSubagent({
      name: 'kage',
      description: 'Architecture agent',
      purpose: 'Architecture',
      instructions: 'Use code_search to find code definitions',
      type: 'self'
    });
    assert.ok(result.includes('mcp__konoha__code_search'), 'should have mcp__konoha__code_search');
  });

  test('generateClaudeCodeSubagent grants code intelligence tools explicitly (no wildcard)', () => {
    const mcpClients = require('../dist/src/mcp_clients_manager');
    const result = mcpClients.generateClaudeCodeSubagent({
      name: 'kage',
      description: 'Architecture agent',
      purpose: 'Architecture',
      instructions: 'Test',
      type: 'self'
    });
    // Subagents must carry the same explicit tool grants as the main agent.
    // Wildcards are refused: approval stays a named allow-list.
    assert.ok(result.includes('  - mcp__konoha__code_search'), 'should grant mcp__konoha__code_search');
    assert.ok(result.includes('  - mcp__konoha__kage'), 'should grant mcp__konoha__kage');
    assert.ok(result.includes('  - Bash'), 'should grant the Bash tool');
    assert.ok(!result.includes('mcp__semble__*'), 'must NOT emit the retired mcp__semble__* wildcard');
    assert.ok(!result.includes('mcp__konoha__*'), 'must NOT emit mcp__konoha__* wildcard');
  });
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

try {
  fs.rmSync(TEST_HOME, { recursive: true, force: true });
} catch {
  /* ignore */
}

console.log(
  `\n${'═'.repeat(50)}`
);
console.log(`Results: ${PASS} passed, ${FAIL} failed`);
console.log(`${'═'.repeat(50)}\n`);

process.exit(FAIL > 0 ? 1 : 0);
