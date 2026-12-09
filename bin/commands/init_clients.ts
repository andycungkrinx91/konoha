
import { messageOf } from '../lib/cli_types.js';

const cursorManager = require('../../src/cursor_manager');
const antigravityManager = require('../../src/antigravity_manager');
const mcpClientsManager = require('../../src/mcp_clients_manager');
const opencodeManager = require('../../src/opencode_manager');
const codexManager = require('../../src/codex_manager');
const piManager = require('../../src/pi_manager');
const ompManager = require('../../src/omp_manager');
const agentManager = require('../../src/agent_manager');
const { registerMcp, registerHooks } = require('../lib/runtime_mcp');
const { SERVER_PATH, FILE_TOOLS_LAUNCHER_JS } = require('../lib/paths');
const { header, info } = require('../lib/format');
const { startSpinner } = require('../lib/prompt');

/** Everything the per-client configuration steps read from the caller. */
interface ClientSetupContext {
  allowAntigravity?: boolean;
  allowCursor?: boolean;
  allowClaudeCode?: boolean;
  allowOpenCode?: boolean;
  allowCommandCode?: boolean;
  allowCodex?: boolean;
  allowPi?: boolean;
  allowOmp?: boolean;
  allowCommands?: boolean;
  python: string;
  home?: string;
  konohaHome?: string;
  setupAgents?: Record<string, unknown>;
  onProgress?: (step: number, name: string, detail: string) => void;
  [key: string]: unknown;
}

function normalizeClientToken(token: unknown): string {
  const clean = String(token || '').trim().toLowerCase();
  if (clean === 'claude-code' || clean === 'claudecode') return 'claude';
  if (clean === 'command-code') return 'commandcode';
  if (clean === 'gemini' || clean === 'antigravity-ide' || clean === 'antigravity-cli') return 'antigravity';
  return clean;
}

const KNOWN_CLIENTS = Object.freeze([
  'claude', 'cursor', 'opencode', 'commandcode', 'codex', 'omp', 'pi', 'antigravity', 'all'
]);

const CLIENT_VALUE_REQUIRED = `--client requires a value: one of ${KNOWN_CLIENTS.join(', ')}`;

// An explicit `--client` is validated, never repaired. The previous parser
// filtered empty tokens out of the list, so `--client=` produced `[]`, which
// `explicitSelection` then read as "no flag" and widened to every client.
function parseClientList(raw: unknown): string[] {
  const value = String(raw == null ? '' : raw).trim();
  if (!value) throw new Error(CLIENT_VALUE_REQUIRED);
  const rawTokens = value.toLowerCase().split(',');
  // An empty member (`cursor,,codex` or a trailing comma) is a malformed explicit
  // list. Filtering it away would quietly repair a selection the user mistyped.
  const emptyAt = rawTokens.findIndex((t) => !t.trim());
  if (emptyAt !== -1) {
    throw new Error(`--client has an empty entry at position ${emptyAt + 1}: "${value}"; list clients as cursor,codex`);
  }
  const tokens = rawTokens.map(normalizeClientToken);
  for (const token of tokens) {
    if (!KNOWN_CLIENTS.includes(token)) {
      throw new Error(`unknown client "${token}"; expected one of ${KNOWN_CLIENTS.join(', ')}`);
    }
  }
  // `all` is a whole selection, never a member of one: `cursor,all` must fail
  // rather than silently widening the explicit list the user asked for.
  if (tokens.includes('all') && tokens.length > 1) {
    throw new Error(`"--client=all" cannot be combined with other clients: "${value}"; use all alone or name each client`);
  }
  return tokens;
}

/**
 * @returns {string[]|null} null when no `--client`/`--clients` flag is present.
 * @throws when the flag is present but its value is missing, empty, or unknown,
 * so an explicit selection is never silently widened to every client.
 */
function parseRequestedClients(args: string[]): string[] | null {
  const clientFlag = args.find((a: string) => a.startsWith('--client=') || a.startsWith('--clients='));
  if (clientFlag) return parseClientList(clientFlag.split('=').slice(1).join('='));
  for (const flag of ['--client', '--clients']) {
    const idx = args.indexOf(flag);
    if (idx === -1) continue;
    const next = args[idx + 1];
    if (next === undefined || next.startsWith('-')) throw new Error(CLIENT_VALUE_REQUIRED);
    return parseClientList(next);
  }
  return null;
}

function configureAntigravity(context: ClientSetupContext) {
  if (!context.allowAntigravity) return;
  header('🌌 Configuring Antigravity IDE/CLI');
  const spinner = startSpinner('Registering Antigravity MCP, rules, and permissions...');
  const agOpts = { home: context.home, konohaHome: context.konohaHome };
  registerMcp(context.python, true, { allowAutoApprove: true, ...agOpts });
  registerHooks(true, true, agOpts);
  const agSetup = antigravityManager.ensureAntigravitySetup({
    silent: true,
    projectRoot: null,
    deployProject: false,
    appendProject: false,
    home: context.home,
    konohaHome: context.konohaHome
  });
  if (agSetup.ok) spinner.success('Antigravity IDE/CLI configured.');
  else spinner.warn(`Antigravity setup skipped: ${agSetup.reason || 'unknown error'}`);
}

function configureCursor(context: ClientSetupContext) {
  const { allowCursor, python, setupAgents, home } = context;
  if (!allowCursor) return;
  header('🖱️  Configuring Cursor IDE/CLI');
  const spinner = startSpinner('Registering Cursor MCP, subagents, and permissions...');
  const cursorSetup = cursorManager.ensureCursorSetup({
    pythonCmd: python,
    serverPath: SERVER_PATH,
    agents: setupAgents,
    projectRoot: null,
    deployProject: false,
    appendProject: false,
    home,
    silent: true,
    allowHooks: true,
    ruleContent: null
  });
  if (cursorSetup.ok) spinner.success('Cursor IDE/CLI configured.');
  else spinner.warn(`Cursor setup skipped: ${cursorSetup.reason || 'unknown error'}`);
}

function configureClaudeCode(context: ClientSetupContext) {
  const { allowClaudeCode, claudeInstalled, python, setupAgents, home } = context;
  if (allowClaudeCode) {
    header('🤖 Configuring Claude Code');
    const spinner = startSpinner('Registering Claude Code MCP servers...');
    const claudeSetup = mcpClientsManager.ensureClaudeCodeSetup({
      pythonCmd: python,
      serverPath: SERVER_PATH,
      ruleContent: agentManager.generateClaudeCodeMd(setupAgents),
      silent: true,
      agents: setupAgents,
      projectRoot: null,
      deployProject: false,
      appendProject: false,
      home,
      force: true,
      skipDetection: true
    });
    if (claudeSetup.ok) spinner.success('Claude Code MCP configured.');
    else spinner.warn(`Claude Code setup skipped: ${claudeSetup.reason || 'unknown error'}`);
  } else if (!claudeInstalled && context.explicitSelection) {
    info('Claude Code not detected — skip auto-setup (see docs/templates/claude-code.mcp.json if you install later).');
  }
}

function _buildStandardClientSetupOptions(context: ClientSetupContext) {
  return {
    pythonCmd: context.python,
    serverPath: SERVER_PATH,
    projectRoot: null,
    deployProject: false,
    appendProject: false,
    home: context.home,
    silent: true,
    force: true,
    skipDetection: true
  };
}

function configureOpenCode(context: ClientSetupContext) {
  if (!context.allowOpenCode) return;
  header('🟢 Configuring OpenCode');
  const spinner = startSpinner('Registering OpenCode MCP servers and RTK rules...');
  const openCodeSetup = opencodeManager.ensureOpenCodeSetup(_buildStandardClientSetupOptions(context));
  if (openCodeSetup.ok) spinner.success('OpenCode MCP and RTK configured.');
  else spinner.warn(`OpenCode setup skipped: ${openCodeSetup.reason || 'unknown error'}`);
}

function configureCommandCode(context: ClientSetupContext) {
  if (!context.allowCommandCode) return;
  header('⚡ Configuring Command Code');
  const spinner = startSpinner('Registering Command Code MCP servers and RTK rules...');
  const commandCodeSetup = mcpClientsManager.ensureCommandCodeSetup(_buildStandardClientSetupOptions(context));
  if (commandCodeSetup.ok) spinner.success('Command Code MCP and RTK configured.');
  else spinner.warn(`Command Code setup skipped: ${commandCodeSetup.reason || 'unknown error'}`);
}

function configureCodex(context: ClientSetupContext) {
  if (!context.allowCodex) return;
  header('📖 Configuring Codex');
  const spinner = startSpinner('Registering Codex MCP servers, instructions, and RTK rules...');
  const codexSetup = codexManager.ensureCodexSetup(_buildStandardClientSetupOptions(context));
  if (codexSetup.ok) spinner.success('Codex MCP and RTK configured.');
  else spinner.warn(`Codex setup skipped: ${codexSetup.reason || 'unknown error'}`);
}

function configurePi(context: ClientSetupContext) {
  if (!context.allowPi) return;
  header('🥧 Configuring Pi (pi.dev)');
  const spinner = startSpinner('Registering Pi MCP servers, subagents, and pi-mcp-adapter...');
  const piSetup = piManager.ensurePiSetup(_buildStandardClientSetupOptions(context));
  if (piSetup.ok) spinner.success('Pi pi.dev configured (mcp.json + pi-mcp-adapter).');
  else spinner.warn(`Pi setup skipped: ${piSetup.reason || 'unknown error'}`);
}

function configureOmp(context: ClientSetupContext) {
  if (!context.allowOmp) return;
  header('🔴 Configuring OMP (oh-my-pi)');
  const spinner = startSpinner('Registering OMP MCP servers, subagents, and tools...');
  const ompSetup = ompManager.ensureOmpSetup({
    nodeCmd: process.execPath,
    launcherPath: FILE_TOOLS_LAUNCHER_JS,
    projectRoot: null,
    deployProject: false,
    appendProject: false,
    home: context.home,
    silent: true,
    force: true
  });
  if (ompSetup.ok) spinner.success('OMP configured (plugins + AGENTS.md + MCP tools).');
  else spinner.warn(`OMP setup skipped: ${ompSetup.reason || 'unknown error'}`);
}

// Every client init can select, including the two that have no command file of
// their own. Keeping them here means `--client=pi` produces the list `['pi']`,
// which selects no target and reports pi as unsupported — rather than an empty
// list that would read as "no filter" and write every target.
const COMMAND_CLIENT_FLAGS = Object.freeze([
  ['allowClaudeCode', 'claudecode'],
  ['allowCursor', 'cursor'],
  ['allowOpenCode', 'opencode'],
  ['allowCommandCode', 'commandcode'],
  ['allowCodex', 'codex'],
  ['allowOmp', 'omp'],
  ['allowPi', 'pi'],
  ['allowAntigravity', 'antigravity']
]);

function configureCommands(context: ClientSetupContext) {
  const { deployKonohaCommands } = require('../../src/client_commands');
  header('⌘ Installing the /konoha slash command');
  const spinner = startSpinner('Writing the prompt file into each configured client...');
  // `--client=<x>` narrows the command layer the same way it narrows the
  // per-client setup above; otherwise init would write files for clients the
  // user did not ask for.
  const clients = COMMAND_CLIENT_FLAGS
    .filter(([flag]) => context[flag])
    .map(([, client]) => client);
  // An explicit `--client=pi` selects no command-capable client, so the empty
  // list must stay empty. Only an absent `--client` means "every target".
  let result;
  try {
    result = deployKonohaCommands({
      home: context.home,
      clients: context.explicitSelection ? clients : null,
      projectRoot: null
    });
  } catch (err) {
    // A command file is an extra; it must never abort the install. Reported,
    // not swallowed.
    spinner.warn(`/konoha was not installed: ${messageOf(err)}`);
    return;
  }
  const names = result.deployed
    .map((d: { scope?: string; client: string }) => (d.scope === 'project' ? `${d.client} (project)` : d.client))
    .join(', ');
  if (result.deployed.length > 0) spinner.success(`/konoha installed for: ${names}`);
  else spinner.warn('No client received /konoha — none of the selected clients has a prompt directory Konoha can write to.');
  for (const skip of result.skipped) info(`  ${skip.client}: ${skip.reason}`);
}

function setupClientIntegrations(options: ClientSetupContext): void {
  const { onProgress } = options;
  if (onProgress) onProgress(4, 'MCP Clients', 'Configuring requested AI coding clients');
  configureAntigravity(options);
  configureCursor(options);
  configureClaudeCode(options);
  configureOpenCode(options);
  configureCommandCode(options);
  configureCodex(options);
  configurePi(options);
  configureOmp(options);
  configureCommands(options);
}

export { KNOWN_CLIENTS, parseRequestedClients, setupClientIntegrations };
