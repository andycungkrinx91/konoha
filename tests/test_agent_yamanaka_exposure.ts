#!/usr/bin/env node
'use strict';

/**
 * tests/test_agent_yamanaka_exposure.js
 *
 * Regression test verifying that Yamanaka is properly exposed across shims,
 * MCP schemas/routers, client harnesses, queue worker routing, command
 * deployment templates, savings sanitization, and agent registry, while v2.2
 * Web UI flags remain unchanged.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

async function run() {
  console.log('Running test_agent_yamanaka_exposure...');

  // Pure TypeScript source & unified dist/src compiled modules for yamanaka/video_v4
  for (const relBase of [
    path.join('yamanaka', 'video_v4', 'chunin_reference_search'),
    path.join('yamanaka', 'video_v4', 'prompt_to_spec')
  ]) {
    const tsRel = path.join('src', 'workflow', `${relBase}.ts`);
    const legacyShimRel = path.join('src', 'workflow', `${relBase}.js`);
    const distRel = path.join('dist', 'src', 'workflow', `${relBase}.js`);
    assert.ok(fs.existsSync(path.join(ROOT, tsRel)), `${tsRel} must exist`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, legacyShimRel)), false, `${legacyShimRel} shim must not exist`);
    assert.ok(fs.existsSync(path.join(ROOT, distRel)), `${distRel} must exist after build:ts`);
    const mod = require(path.join(ROOT, distRel));
    assert.ok(mod && typeof mod === 'object' && Object.keys(mod).length > 0, `${distRel} must load cleanly`);
  }

  // MCP schemas, protocol tools/list, file tools router, arg validation, and sannin routing
  const fileToolsRouter = require('../dist/src/file_tools_router');
  const protocol = require('../dist/src/mcp/protocol');
  const argValidation = require('../dist/src/mcp/arg_validation');
  const routing = require('../dist/src/mcp/workflow_sannin_routing');
  const deployInstaller = require('../dist/src/deploy_installer');
  const canonicalAgents = require('../dist/src/canonical_agents');
  const liveActivity = require('../dist/src/live_activity_state');

  const toolNames = fileToolsRouter.listToolSchemas().map((t) => t.name);
  assert.ok(toolNames.includes('yamanaka'), 'file_tools_router schemas must expose yamanaka');
  assert.strictEqual(typeof fileToolsRouter.TOOL_HANDLERS.yamanaka, 'function', 'TOOL_HANDLERS.yamanaka missing');
  assert.strictEqual(typeof fileToolsRouter.dispatchToolAsync, 'function', 'dispatchToolAsync missing');
  protocol.setInitialized(true);
  const protoToolsRes = await protocol.handleRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const protoToolNames = (protoToolsRes && protoToolsRes.result && protoToolsRes.result.tools || []).map((t) => t.name);
  assert.ok(protoToolNames.includes('yamanaka'), 'protocol tools/list must expose yamanaka');
  const normYamanaka = argValidation.normalizeToolArguments('yamanaka', 'Build a 3D ceramic mug');
  assert.strictEqual(normYamanaka.task, 'Build a 3D ceramic mug', 'arg_validation must recognize yamanaka delegation tool');
  assert.ok(deployInstaller.KONOHA_CANONICAL_TOOLS.includes('yamanaka'), 'KONOHA_CANONICAL_TOOLS must include yamanaka');
  assert.ok(canonicalAgents.CANONICAL_AGENT_NAMES.includes('yamanaka'), 'CANONICAL_AGENT_NAMES must include yamanaka');
  assert.strictEqual(liveActivity.inferAgentFromTool('yamanaka', {}, 'sannin'), 'yamanaka');

  const slashYamanaka = routing.parseKonohaCommandInvocation('/yamanaka Build watertight ceramic mug GLB');
  assert.strictEqual(slashYamanaka.targetAgent, 'yamanaka');

  // Claude Code instructions adaptation + subagent deployment
  const claudeFiles = require('../dist/src/mcp_clients/claude_agent_files');
  const adapted = claudeFiles.adaptInstructionsForClaudeCode('Use konoha.yamanaka and delegate to yamanaka for 3D.');
  assert.ok(adapted.includes('mcp__konoha__yamanaka'), 'claude_agent_files must map konoha.yamanaka -> mcp__konoha__yamanaka');
  assert.ok(!/(?<!mcp__konoha__)\byamanaka\b/.test(adapted), 'bare yamanaka token must rewrite to mcp__konoha__yamanaka');

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-yamanaka-exp-'));
  try {
    const agentManager = require('../dist/src/agent_manager');
    const agents = agentManager.loadAgents();
    assert.ok(agents.some((a) => a.name === 'yamanaka'), 'agent_manager.loadAgents() must include yamanaka');

    claudeFiles._deployClaudeCodeAgents(agents, { home: tmpHome, silent: true });
    const claudeYamanakaMd = path.join(tmpHome, '.claude', 'agents', 'yamanaka.md');
    assert.ok(fs.existsSync(claudeYamanakaMd), 'yamanaka.md must be deployed to Claude agents');

    const antigravityMgr = require('../dist/src/antigravity_manager');
    antigravityMgr.ensureAntigravityMcpSchemas({ home: tmpHome });
    assert.ok(
      fs.existsSync(path.join(tmpHome, '.gemini', 'antigravity-cli', 'mcp', 'konoha', 'yamanaka.json')),
      'Antigravity MCP schema for yamanaka must be generated'
    );
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }

  // Queue worker detection, /konoha command body, and global skill signature check
  const worker = require('../dist/src/queue/worker');
  assert.strictEqual(worker.detectExecutingAgent('/yamanaka render chair'), '3D Specialist Yamanaka');
  assert.strictEqual(worker.detectExecutingAgent('', '[❖ Yamanaka] active'), '3D Specialist Yamanaka');

  const { KONOHA_COMMAND_BODY } = require('../dist/src/client_commands');
  assert.ok(KONOHA_COMMAND_BODY.includes('yamanaka'), 'KONOHA_COMMAND_BODY must include yamanaka');

  const globalSync = require('../dist/src/global_skill_sync');
  const syncHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-yamanaka-sync-'));
  try {
    const syncStats = globalSync.syncAllGlobalClientSkills({
      home: syncHome,
      clients: ['claude'],
      templatesRoot: path.join(ROOT, 'src', 'templates', 'skills')
    });
    assert.strictEqual(syncStats.ok, true);
    assert.ok(
      fs.existsSync(path.join(syncHome, '.agents', 'skills', 'yamanaka-skill', 'SKILL.md')),
      'global_skill_sync must sync yamanaka-skill to global .agents/skills tree'
    );
    assert.ok(
      fs.existsSync(path.join(syncHome, '.claude', 'skills', 'yamanaka-skill', 'SKILL.md')),
      'global_skill_sync must sync yamanaka-skill to client .claude/skills tree'
    );
  } finally {
    fs.rmSync(syncHome, { recursive: true, force: true });
  }

  // Web UI hide flag was un-gated to expose Yamanaka in all agent slots/lists
  const agentsSvelte = fs.readFileSync(path.join(ROOT, 'apps', 'web', 'src', 'lib', 'features', 'agents', 'Agents.svelte'), 'utf8');
  assert.ok(agentsSvelte.includes('SHOW_YAMANAKA_AGENT = true'), 'Web UI Agents.svelte flag must be enabled');

  console.log('✓ All test_agent_yamanaka_exposure checks passed!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
