#!/usr/bin/env node
'use strict';

/**
 * scripts/install-client.ts (and install-client.ts)
 * Declarative cross-client Konoha MCP & RTK configuration installer.
 * Supports: --client=cursor|claude|opencode|omp|codex|pi|all
 */

const cursorManager = require('../dist/src/cursor_manager');
const mcpClientsManager = require('../dist/src/mcp_clients_manager');
const opencodeManager = require('../dist/src/opencode_manager');
const codexManager = require('../dist/src/codex_manager');
const piManager = require('../dist/src/pi_manager');
const ompManager = require('../dist/src/omp_manager');
const agentManager = require('../dist/src/agent_manager');
const { detectPythonOrDefault } = require('../dist/src/platform_utils');
const { SERVER_PATH, FILE_TOOLS_LAUNCHER_JS } = require('../dist/bin/lib/paths');
const { executePreInstallBackup } = require('../dist/bin/lib/install_lifecycle');

interface InstallClientOptions {
  python?: string;
  serverPath?: string;
  home?: string;
  silent?: boolean;
}

async function installClient(clientName: string, options: InstallClientOptions = {}) {
  const norm = String(clientName || '').toLowerCase().trim();
  const python = options.python || detectPythonOrDefault();
  const serverPath = options.serverPath || SERVER_PATH;
  const home = options.home || undefined;
  const silent = options.silent !== false;

  executePreInstallBackup({ home, projectRoot: null, clients: norm === 'all' ? null : [norm] });

  const results: Record<string, unknown> = {};
  const agents = agentManager.loadAgents();

  if (norm === 'all' || norm === 'antigravity' || norm === 'gemini') {
    const antigravityManager = require('../dist/src/antigravity_manager');
    results.antigravity = antigravityManager.ensureAntigravitySetup({
      home,
      silent,
      projectRoot: null,
      deployProject: false,
      appendProject: false
    });
  }

  if (norm === 'all' || norm === 'cursor') {
    results.cursor = cursorManager.ensureCursorSetup({
      home,
      pythonCmd: python,
      serverPath,
      agents,
      projectRoot: null,
      deployProject: false,
      appendProject: false,
      silent
    });
  }

  if (norm === 'all' || norm === 'claude' || norm === 'claude-code' || norm === 'claudecode') {
    results.claude = mcpClientsManager.ensureClaudeCodeSetup({
      home,
      pythonCmd: python,
      serverPath,
      ruleContent: agentManager.generateClaudeCodeMd(agents),
      silent,
      agents,
      projectRoot: null,
      deployProject: false,
      appendProject: false,
      force: true,
      skipDetection: true
    });
  }

  const commonSetupOpts = {
    home,
    pythonCmd: python,
    serverPath,
    projectRoot: null,
    deployProject: false,
    appendProject: false,
    silent,
    force: true,
    skipDetection: true
  };

  if (norm === 'all' || norm === 'opencode') {
    results.opencode = opencodeManager.ensureOpenCodeSetup(commonSetupOpts);
  }

  if (norm === 'all' || norm === 'commandcode' || norm === 'command-code') {
    results.commandcode = mcpClientsManager.ensureCommandCodeSetup(commonSetupOpts);
  }

  if (norm === 'all' || norm === 'codex') {
    results.codex = codexManager.ensureCodexSetup(commonSetupOpts);
  }

  if (norm === 'all' || norm === 'pi') {
    results.pi = piManager.ensurePiSetup(commonSetupOpts);
  }

  if (norm === 'all' || norm === 'omp') {
    results.omp = ompManager.ensureOmpSetup({
      home,
      nodeCmd: process.execPath,
      launcherPath: FILE_TOOLS_LAUNCHER_JS,
      projectRoot: null,
      deployProject: false,
      appendProject: false,
      silent,
      force: true
    });
  }

  return results;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let target = 'all';
  const clientArg = args.find(a => a.startsWith('--client=') || a.startsWith('--clients='));
  if (clientArg) {
    target = clientArg.split('=')[1];
  } else if (args[0] && !args[0].startsWith('-')) {
    target = args[0];
  }

  installClient(target, { silent: false })
    .then(res => {
      console.log('Installation results:', JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch(err => {
      console.error('Installation error:', err);
      process.exit(1);
    });
}

module.exports = {
  installClient
};
