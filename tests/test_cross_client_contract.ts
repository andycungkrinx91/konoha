#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const contract = require('../dist/src/agent_contract');
const agentManager = require('../dist/src/agent_manager');
const antigravity = require('../dist/src/antigravity_manager');
const cursor = require('../dist/src/cursor_manager');
const clients = require('../dist/src/mcp_clients_manager');
const opencode = require('../dist/src/opencode_manager');

const agents = [
  'genin', 'kage', 'chunin', 'jonin', 'anbu', 'tokubetsu-jonin', 'akatsuki', 'yamanaka', 'sannin'
].map((name) => ({
  name,
  description: `${name} agent`,
  purpose: 'test coverage',
  title: `${name} title`,
  delegateWhen: 'test coverage',
  constraints: 'use Konoha and code_search',
  workflow: 'find skill, search, delegate',
  skills: [`${name}-skill`],
  instructions: `You are the ${name} agent. Use Konoha and code_search.`
}));

const generated = {
  antigravityMain: antigravity.buildAgentJson(agents[0]).config.customAgent.systemPromptSections[0].content,
  antigravityArgs: antigravity.buildDefineSubagentArgs(agents[0]).SystemPrompt,
  cursorMain: cursor.generateCursorRule(agents),
  cursorSubagent: cursor.generateCursorSubagent(agents[0]),
  claudeMain: agentManager.generateClaudeCodeMd(agents),
  claudeSubagent: clients.generateClaudeCodeSubagent(agents[0]),
  geminiMain: agentManager.generateGeminiMd(agents),
  agentsMain: agentManager.generateAgentsMd(agents),
  commandRule: contract.buildMainAgentContract('commandcode'),
  openCodeRule: contract.buildMainAgentContract('opencode'),
  codexRule: contract.buildMainAgentContract('codex'),
  ompRule: require('../dist/src/omp_manager').buildOmpManagedContract()
};

for (const [name, text] of Object.entries(generated)) {
  assert.ok(contract.validateContractText(text).ok, `${name} missing contract requirements`);
  assert.match(text, /resume/i, `${name} missing resume contract`);
}

for (const agent of agents) {
  const antigravityText = antigravity.buildAgentJson(agent).config.customAgent.systemPromptSections[0].content;
  const cursorText = cursor.generateCursorSubagent(agent);
  const claudeText = clients.generateClaudeCodeSubagent(agent);
  for (const [client, text] of Object.entries({ antigravity: antigravityText, cursor: cursorText, claude: claudeText })) {
    assert.ok(contract.validateContractText(text).ok, `${client}/${agent.name} missing contract`);
  }
}

// The grant list lives in the TypeScript implementation; the .js file is a
// generated shim, so assert against whichever file holds the source of truth.
// A converted module keeps its implementation in `.ts` and leaves a generated
// `.js` shim, so source assertions must read the implementation when it exists.
function readImplementation(relPath) {
  const tsPath = path.join(root, relPath.replace(/\.js$/, '.ts'));
  return fs.readFileSync(fs.existsSync(tsPath) ? tsPath : path.join(root, relPath), 'utf8');
}

const claudePermissions = readImplementation(path.join('src', 'mcp_clients_manager.js'));
assert.match(claudePermissions, /mcp__konoha__\*/);
assert.doesNotMatch(claudePermissions, /mcp__semble__\*/);
assert.match(claudePermissions, /Shell\(rtk \*\)/);

const openCodeSource = readImplementation(path.join('src', 'opencode_manager.js'));
assert.match(openCodeSource, /deployOpenCodeRules/);
assert.doesNotMatch(openCodeSource, /spawnSync\([^\n]*['"]rtk['"][^\n]*hook[^\n]*opencode/);
assert.ok(opencode.deployOpenCodeRules, 'OpenCode contract deployment must be exported');

const cursorBootstrap = fs.readFileSync(path.join(root, 'src', 'cursor_bootstrap.ts'), 'utf8');
assert.doesNotMatch(cursorBootstrap, /syncCursorSkills\(\)/, 'Cursor bootstrap must not mirror skills');
assert.match(cursorBootstrap, /CURSOR_RTK_RULE/);
assert.match(cursorBootstrap, /CURSOR_RULE/);

const cliSource = readImplementation(path.join('bin', 'cli.js')) +
  readImplementation(path.join('bin', 'lib', 'runtime.js')) +
  readImplementation(path.join('bin', 'lib', 'extension.js')) +
  readImplementation(path.join('bin', 'commands', 'init.js'));
assert.doesNotMatch(cliSource, /refreshSemblePackage/);
assert.match(cliSource, /refreshRtk/);
assert.match(cliSource, /installFileTools/);
assert.doesNotMatch(cliSource, /autoInstallKonohaBridgeExtension/);

const installerSource = readImplementation(path.join('src', 'deploy_installer.js'));
assert.match(installerSource, /syncRuntimeSubdirectories/);
assert.match(installerSource, /pruneStaleRuntimeMirrors/);
assert.match(cursorBootstrap, /agent_contract\.js/);
assert.ok(
  fs.existsSync(path.join(root, 'src', 'agent_contract.ts')),
  'src/agent_contract.ts must exist'
);
assert.strictEqual(
  fs.existsSync(path.join(root, 'src', 'agent_contract.js')),
  false,
  'src/agent_contract.js shim must not exist'
);
assert.ok(
  fs.existsSync(path.join(root, 'dist', 'src', 'agent_contract.js')),
  'dist/src/agent_contract.js must exist for runtime deploy'
);

console.log('Cross-client Konoha/RTK contract passed for all official agents and supported clients.');
