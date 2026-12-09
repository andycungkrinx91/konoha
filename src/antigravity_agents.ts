'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import canonicalAgents = require('@konoha/kernel');
import agentFileSafety = require('@konoha/domain');
import agentContract = require('./agent_contract');
import { AntigravityAgentDef } from './antigravity_agent_types';

type BackupMgrMod = typeof import('@konoha/kernel');

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const ANTIGRAVITY_CONFIG_GLOBAL = path.join(HOME, '.gemini', 'config');
const ANTIGRAVITY_AGENTS_GLOBAL = path.join(ANTIGRAVITY_CONFIG_GLOBAL, 'agents');
const ANTIGRAVITY_CLI_GLOBAL = path.join(HOME, '.gemini', 'antigravity-cli');
const ANTIGRAVITY_IDE_GLOBAL = path.join(HOME, '.gemini', 'antigravity-ide');

// Only the router may spawn subagents. Granting this to every agent caused the
// top-level agent to work alone instead of delegating, because it could satisfy
// the task without ever dispatching a specialist.
const ROUTER_AGENT = 'sannin';

const BASE_TOOLS = [
  'find_by_name',
  'grep_search',
  'file_search',
  'view_file',
  'view_file_outline',
  'view_symbol',
  'read_file',
  'call_mcp_tool',
  'send_message'
];

const WRITE_TOOLS = [
  'replace_file_content',
  'write_to_file',
  'edit_file',
  'write_file',
  'run_command'
];

const SYSTEM_PROMPT_SECTIONS = [
  'SECTION_GENERAL',
  'SECTION_SAFETY'
];

function agentAllowsWriteTools(agent: AntigravityAgentDef | null | undefined): boolean {
  if (!agent) return false;
  if (agentFileSafety.isReadOnlyAgent(agent.name)) return false;
  return !/read-only/i.test(agent.constraints || '');
}

function processAgentInstructions(agent: AntigravityAgentDef): string {
  let instructions = agent.instructions || '';
  instructions = instructions.replace(/\bBefore work:\s*find_skill\([^)]*\)(?:\.\s*find_skill\([^)]*\))*\.?\s*/gi, '');

  if (agent.skills && agent.skills.length > 0) {
    const skillList = agent.skills.map((s) => `"${s}"`).join(', ');
    const loadingInstruction = `MANDATORY FIRST ACTION before writing code: Call konoha.use_skills({ skills: [${skillList}] }) or konoha.get_skill to load your assigned domain guidelines into context. NEVER skip loading your assigned skills.`;
    const logPattern = /Log:\s*(['"])(.*?)\1\.\s*/i;
    const logMatch = instructions.match(logPattern);
    if (logMatch && logMatch.index !== undefined) {
      const insertIndex = logMatch.index + logMatch[0].length;
      instructions = instructions.slice(0, insertIndex) + `${loadingInstruction} ` + instructions.slice(insertIndex);
    } else {
      instructions = `${loadingInstruction} ` + instructions;
    }
  }
  return `${instructions}\n\n${agentContract.buildSubagentContract('antigravity')}`;
}

function buildAgentJson(agent: AntigravityAgentDef): {
  name: string;
  description: string | undefined;
  config: {
    customAgent: {
      systemPromptSections: Array<{ title: string; content: string }>;
      toolNames: string[];
      systemPromptConfig: { includeSections: string[] };
      enable_subagent_tools: boolean;
      model?: string;
    };
  };
} {
  const tools = agentAllowsWriteTools(agent)
    ? [...BASE_TOOLS, ...WRITE_TOOLS]
    : [...BASE_TOOLS];

  const processedInstructions = processAgentInstructions(agent);

  const customAgent: {
    systemPromptSections: Array<{ title: string; content: string }>;
    toolNames: string[];
    systemPromptConfig: { includeSections: string[] };
    enable_subagent_tools: boolean;
    model?: string;
  } = {
    systemPromptSections: [
      {
        title: 'Agent System Instructions',
        content: processedInstructions
      }
    ],
    toolNames: tools,
    systemPromptConfig: {
      includeSections: SYSTEM_PROMPT_SECTIONS
    },
    enable_subagent_tools: agent.name === ROUTER_AGENT
  };

  if (agent.model) {
    customAgent.model = agent.model;
  }

  return {
    name: agent.name,
    description: agent.description,
    config: {
      customAgent
    }
  };
}

function validateAgentName(name: unknown): boolean {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(name)) {
    return false;
  }
  return true;
}

function _pruneStaleAgentDirs(_resolvedBaseDir: string, _agentNames: Set<string>): void {
  // Ownership boundary invariant: Konoha NEVER deletes non-Konoha agent directories
  // inside `agents/`. User-created and third-party agents are strictly preserved.
}

function _writeSingleAgentJson(resolvedBaseDir: string, agent: AntigravityAgentDef, options: Record<string, unknown> = {}): number {
  if (!agent || !validateAgentName(agent.name)) return 0;
  const agentDir = path.resolve(resolvedBaseDir, agent.name);
  if (!agentDir.startsWith(resolvedBaseDir + path.sep)) return 0;
  const agentPath = path.join(agentDir, 'agent.json');
  try {
    const backupMgr = require('@konoha/kernel') as BackupMgrMod;
    fs.mkdirSync(agentDir, { recursive: true });
    const payload = JSON.stringify(buildAgentJson(agent), null, 2) + '\n';
    const existing = fs.existsSync(agentPath) ? fs.readFileSync(agentPath, 'utf8') : null;
    if (existing === payload) return 0;

    if (existing !== null) {
      backupMgr.ensureBackupBeforeModify(agentPath, { client: 'antigravity', scope: 'global', ...options });
    }
    fs.writeFileSync(agentPath, payload, 'utf8');
    backupMgr.recordOwnership(agentPath, {
      client: 'antigravity',
      scope: 'global',
      createdByKonoha: existing === null,
      ownedKeys: ['name', 'description', 'config']
    }, options);
    return 1;
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
  }
  return 0;
}

function deployAgentsToDir(
  agents: AntigravityAgentDef[] | null | undefined,
  baseDir: string,
  options: Record<string, unknown> = {}
): { deployed: number; dir: string } {
  if (!agents || agents.length === 0) return { deployed: 0, dir: baseDir };
  const resolvedBaseDir = path.resolve(baseDir);
  _pruneStaleAgentDirs(resolvedBaseDir, new Set(agents.map((a) => a.name)));

  let deployed = 0;
  for (const agent of agents) {
    deployed += _writeSingleAgentJson(resolvedBaseDir, agent, options);
  }
  return { deployed, dir: resolvedBaseDir };
}

function ensureAntigravityAgents(
  agents: AntigravityAgentDef[],
  options: { home?: string; konohaHome?: string } = {}
): { global: { deployed: number; dir: string }; project: null } {
  const home = options.home || HOME;
  const deployAgents = canonicalAgents.getDeployableAgents(agents) as AntigravityAgentDef[];
  const globalTarget = options.home ? path.join(home, '.gemini', 'config', 'agents') : ANTIGRAVITY_AGENTS_GLOBAL;
  const cliTarget = options.home ? path.join(home, '.gemini', 'antigravity-cli', 'agents') : path.join(ANTIGRAVITY_CLI_GLOBAL, 'agents');
  const ideTarget = options.home ? path.join(home, '.gemini', 'antigravity-ide', 'agents') : path.join(ANTIGRAVITY_IDE_GLOBAL, 'agents');
  const globalResult = deployAgentsToDir(deployAgents, globalTarget, options);
  deployAgentsToDir(deployAgents, cliTarget, options);
  deployAgentsToDir(deployAgents, ideTarget, options);

  return { global: globalResult, project: null };
}

function buildDefineSubagentArgs(agent: AntigravityAgentDef): {
  Name: string;
  Description: string | undefined;
  SystemPrompt: string;
  EnableMCPTools: boolean;
  EnableWriteTools: boolean;
  EnableSubagentTools: boolean;
} {
  const processedInstructions = processAgentInstructions(agent);
  return {
    Name: agent.name,
    Description: agent.description,
    SystemPrompt: processedInstructions,
    EnableMCPTools: true,
    EnableWriteTools: agentAllowsWriteTools(agent),
    EnableSubagentTools: agent.name === ROUTER_AGENT
  };
}

function _removeSingleAgentDir(resolvedBase: string, name: string): void {
  if (!validateAgentName(name)) return;
  const agentDir = path.resolve(resolvedBase, name);
  if (!agentDir.startsWith(resolvedBase + path.sep) || !fs.existsSync(agentDir)) return;
  try {
    fs.rmSync(agentDir, { recursive: true, force: true });
  } catch { /* intentional best-effort fallback */ }
}

function removeAntigravityAgents(options: { home?: string } = {}): void {
  const home = options.home || process.env.HOME || os.homedir();
  const official = canonicalAgents.getDeployableAgentNames() as string[];
  const dirs = [
    path.join(home, '.gemini', 'antigravity-cli', 'agents'),
    path.join(home, '.gemini', 'antigravity-ide', 'agents'),
    path.join(home, '.gemini', 'config', 'agents')
  ];

  for (const baseDir of dirs) {
    const resolvedBase = path.resolve(baseDir);
    for (const name of official) {
      _removeSingleAgentDir(resolvedBase, name);
    }
  }
}

export = {
  agentAllowsWriteTools,
  processAgentInstructions,
  buildAgentJson,
  _pruneStaleAgentDirs,
  deployAgentsToDir,
  validateAgentName,
  ensureAntigravityAgents,
  buildDefineSubagentArgs,
  removeAntigravityAgents
};
