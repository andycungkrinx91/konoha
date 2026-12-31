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
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LEGACY_BLENDER_RE = /\b(?:blender|dcc-mcp-blender)\b/i;

function extractSection(text, heading) {
  const start = text.indexOf(heading);
  assert.ok(start !== -1, `Missing section heading: ${heading}`);
  const rest = text.slice(start + heading.length);
  const nextRule = rest.search(/\r?\n---\r?\n|\r?\n## /);
  return nextRule === -1 ? text.slice(start) : text.slice(start, start + heading.length + nextRule);
}

async function run() {
  console.log('Running test_agent_yamanaka_exposure...');

  // Pure TypeScript source & unified dist/src compiled modules for yamanaka/anime_story
  for (const relBase of [
    path.join('yamanaka', 'anime_story', 'chunin_reference_search'),
    path.join('yamanaka', 'anime_story', 'prompt_to_spec')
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
  const canonicalAgents = require('@konoha/kernel');
  const liveActivity = require('@konoha/kernel');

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
    const claudeYamanakaText = fs.readFileSync(claudeYamanakaMd, 'utf8');
    assert.ok(!LEGACY_BLENDER_RE.test(claudeYamanakaText), 'Rendered Claude yamanaka.md must not contain Blender or dcc-mcp-blender');

    const antigravityMgr = require('../dist/src/antigravity_manager');
    antigravityMgr.ensureAntigravityMcpSchemas({ home: tmpHome });
    const agYamanakaSchemaPath = path.join(tmpHome, '.gemini', 'antigravity-cli', 'mcp', 'konoha', 'yamanaka.json');
    assert.ok(fs.existsSync(agYamanakaSchemaPath), 'Antigravity MCP schema for yamanaka must be generated');
    const agYamanakaSchemaRaw = fs.readFileSync(agYamanakaSchemaPath, 'utf8');
    assert.ok(!LEGACY_BLENDER_RE.test(agYamanakaSchemaRaw), 'Antigravity yamanaka.json schema must not contain Blender or dcc-mcp-blender');
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }

  // Retired Blender instructions regression checks across template, SOUL, docs, and legacy upgrade path
  const yamlUtils = canonicalAgents.loadBinLib('yaml_utils');
  const templateAgents = yamlUtils.parseYaml(fs.readFileSync(path.join(ROOT, 'src', 'templates', 'agents.yaml'), 'utf8'));
  assert.ok(Array.isArray(templateAgents), 'src/templates/agents.yaml must parse as an array');
  const yamanakaTpl = templateAgents.find((a) => a && a.name === 'yamanaka');
  assert.ok(yamanakaTpl, 'src/templates/agents.yaml must define yamanaka');
  const yamanakaFields = ['purpose', 'delegateWhen', 'workflow', 'description', 'instructions', 'delegationKeywords'];
  for (const field of yamanakaFields) {
    assert.strictEqual(typeof yamanakaTpl[field], 'string', `yamanaka.${field} must be a string`);
    assert.ok(!LEGACY_BLENDER_RE.test(yamanakaTpl[field]), `yamanaka.${field} must not contain Blender or dcc-mcp-blender`);
  }
  const combinedYamanaka = yamanakaFields.map((f) => yamanakaTpl[f]).join(' ').toLowerCase();
  assert.ok(combinedYamanaka.includes('forma'), 'yamanaka definition must retain forma');
  assert.ok(combinedYamanaka.includes('three'), 'yamanaka definition must retain three');
  assert.ok(combinedYamanaka.includes('manifold'), 'yamanaka definition must retain manifold');

  for (const soulRel of [path.join('src', 'templates', 'SOUL.md'), path.join('.agents', 'SOUL.md')]) {
    const soulSection = extractSection(fs.readFileSync(path.join(ROOT, soulRel), 'utf8'), '### ❖ Yamanaka');
    assert.ok(!LEGACY_BLENDER_RE.test(soulSection), `${soulRel} Yamanaka section must not contain Blender or dcc-mcp-blender`);
  }

  const docsDataText = fs.readFileSync(path.join(ROOT, 'apps', 'web', 'src', 'lib', 'features', 'docs', 'docsData.ts'), 'utf8');
  assert.ok(!LEGACY_BLENDER_RE.test(docsDataText), 'docsData.ts must not contain Blender or dcc-mcp-blender');

  const readmeRoutingSection = extractSection(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'), '### Subagent routing');
  const readmeYamanakaLine = readmeRoutingSection.split(/\r?\n/).find((line) => line.includes('@yamanaka'));
  assert.ok(readmeYamanakaLine, 'README.md Subagent routing must include @yamanaka routing line');
  const readmeYamanakaWithoutZero = readmeYamanakaLine.replace(/\bzero\s+blender\b/gi, '');
  assert.ok(!LEGACY_BLENDER_RE.test(readmeYamanakaWithoutZero), 'README.md Subagent routing @yamanaka line must not claim active Blender or dcc-mcp-blender');

  const setupWebUiLines = fs.readFileSync(path.join(ROOT, 'docs', 'SETUP-WEB-UI.md'), 'utf8').split(/\r?\n/);
  const installToolsLine = setupWebUiLines.find((line) => line.includes('/api/3d/install-tools'));
  assert.ok(installToolsLine, 'docs/SETUP-WEB-UI.md must document /api/3d/install-tools');
  assert.ok(
    !/brew\s+install\s+--cask\s+blender|still\s+installs|manual\s+install\s+required/i.test(installToolsLine),
    'docs/SETUP-WEB-UI.md /api/3d/install-tools line must not claim active Blender or dcc-mcp-blender install'
  );
  if (LEGACY_BLENDER_RE.test(installToolsLine)) {
    const installLineWithoutRetirement = installToolsLine.replace(
      /Blender and `dcc-mcp-blender` were retired\b[^;]*;\s*`POST \/api\/v1\/3d\/setup\/blender\/launch` and `POST \/api\/v1\/3d\/setup\/blender\/close` both return HTTP `410 Gone`\./i,
      ''
    );
    assert.ok(
      !LEGACY_BLENDER_RE.test(installLineWithoutRetirement),
      'docs/SETUP-WEB-UI.md /api/3d/install-tools line may reference Blender/dcc-mcp-blender only in the explicit retirement notice'
    );
  }

  const runIsolatedUpgrade = (seedAgents) => {
    const legacyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-yamanaka-upgrade-'));
    try {
      const agentsDir = path.join(legacyHome, '.agents');
      fs.mkdirSync(agentsDir, { recursive: true });
      const userYamlPath = path.join(agentsDir, 'agents.yaml');
      fs.writeFileSync(userYamlPath, yamlUtils.stringifyYaml(seedAgents) + '\n', 'utf8');
      const script = [
        "const storage = require('./dist/src/agent_storage');",
        'const upgraded = storage.loadAgents(true, true);',
        'process.stdout.write(JSON.stringify(upgraded));'
      ].join(' ');
      const stdout = execFileSync(process.execPath, ['-e', script], {
        cwd: ROOT,
        env: { ...process.env, HOME: legacyHome, USERPROFILE: legacyHome },
        encoding: 'utf8'
      });
      const persisted = yamlUtils.parseYaml(fs.readFileSync(userYamlPath, 'utf8'));
      return { loaded: JSON.parse(stdout), persisted };
    } finally {
      fs.rmSync(legacyHome, { recursive: true, force: true });
    }
  };

  const fullLegacyUpgrade = runIsolatedUpgrade([
    {
      name: 'yamanaka',
      icon: '❖',
      title: 'Custom Yamanaka Title',
      purpose: 'Generative 3D synthesis and live agentic Blender editing',
      skills: ['yamanaka-skill'],
      delegateWhen: 'Blender automation, DCC-MCP-Blender editing',
      workflow: 'Forma Stage-1 -> 6-Step Agentic Blender Refinement',
      description: 'Specialist for live agentic Blender editing and spatial pipelines.',
      delegationKeywords: '3d, blender, threejs, manifold',
      instructions: yamanakaTpl.instructions
    },
    {
      name: 'jonin',
      icon: '◆',
      title: 'Frontend Specialist',
      purpose: 'UI development',
      skills: ['jonin-skill'],
      description: 'User custom blender shader note',
      instructions: 'Custom jonin instructions'
    }
  ]);
  for (const sourceAgents of [fullLegacyUpgrade.loaded, fullLegacyUpgrade.persisted]) {
    const upYamanaka = sourceAgents.find((a) => a.name === 'yamanaka');
    assert.ok(upYamanaka, 'upgraded agents must contain yamanaka');
    assert.strictEqual(upYamanaka.title, 'Custom Yamanaka Title', 'non-legacy yamanaka.title must be preserved');
    for (const field of ['purpose', 'delegateWhen', 'workflow', 'description', 'delegationKeywords']) {
      assert.ok(!LEGACY_BLENDER_RE.test(upYamanaka[field]), `upgraded yamanaka.${field} must clear legacy Blender text`);
      assert.strictEqual(upYamanaka[field], yamanakaTpl[field], `upgraded yamanaka.${field} must refresh to canonical default`);
    }
    const upJonin = sourceAgents.find((a) => a.name === 'jonin');
    assert.strictEqual(upJonin.description, 'User custom blender shader note', 'other agents custom fields must not be overwritten');
  }

  const partialLegacyUpgrade = runIsolatedUpgrade([
    {
      name: 'yamanaka',
      icon: '❖',
      title: '2D & 3D Generative Art & Spatial Specialist',
      purpose: 'Blender-free pipeline for 2D storyboards',
      skills: ['yamanaka-skill'],
      delegateWhen: 'Custom 2D anime framing; avoid Blender',
      workflow: 'Custom 2D flow (never invoke Blender)',
      description: 'Custom concise zero Blender yamanaka description.',
      delegationKeywords: '2d, 3d, blender, manifold',
      instructions: yamanakaTpl.instructions
    }
  ]);
  const partialYamanaka = partialLegacyUpgrade.loaded.find((a) => a.name === 'yamanaka');
  assert.strictEqual(partialYamanaka.purpose, 'Blender-free pipeline for 2D storyboards', 'custom negated Blender yamanaka.purpose must be preserved');
  assert.strictEqual(partialYamanaka.delegateWhen, 'Custom 2D anime framing; avoid Blender', 'custom negated Blender yamanaka.delegateWhen must be preserved');
  assert.strictEqual(partialYamanaka.workflow, 'Custom 2D flow (never invoke Blender)', 'custom negated Blender yamanaka.workflow must be preserved');
  assert.strictEqual(partialYamanaka.description, 'Custom concise zero Blender yamanaka description.', 'custom negated Blender yamanaka.description must be preserved');
  assert.strictEqual(partialYamanaka.delegationKeywords, yamanakaTpl.delegationKeywords, 'legacy yamanaka.delegationKeywords must refresh');

  // Queue worker detection, /konoha command body, and global skill signature check
  const worker = require('../dist/src/queue/worker');
  assert.strictEqual(worker.detectExecutingAgent('/yamanaka render chair'), '2D & 3D Art Specialist Yamanaka');
  assert.strictEqual(worker.detectExecutingAgent('', '[❖ Yamanaka] active'), '2D & 3D Art Specialist Yamanaka');

  const { KONOHA_COMMAND_BODY } = require('../dist/src/client_commands');
  assert.ok(KONOHA_COMMAND_BODY.includes('yamanaka'), 'KONOHA_COMMAND_BODY must include yamanaka');

  const globalSync = require('@konoha/domain');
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
