'use strict';

import fs = require('fs');
import configAccess = require('./config_access');
import agentStorage = require('./agent_storage');
import canonicalAgents = require('./canonical_agents');

interface YamlUtilsLib {
  parseYaml: (raw: string | null | undefined) => unknown;
}

interface PathsLib {
  DEFAULT_AGENTS_YAML_PATH: string;
}

const { parseYaml } = configAccess.loadBinLib<YamlUtilsLib>('yaml_utils');
const { DEFAULT_AGENTS_YAML_PATH } = configAccess.loadBinLib<PathsLib>('paths');
const { loadAgents, saveAgents } = agentStorage;

const deployerMod = () => require('./agent_deployer') as { regenerateAndDeploy: (opts?: Record<string, unknown>) => unknown };

const { getCanonicalAgentNames } = canonicalAgents;

const CANONICAL_OFFICIAL_NINJAS = getCanonicalAgentNames();

interface AgentRecord {
  name: string;
  title?: string;
  purpose?: string;
  description?: string;
  icon?: string;
  instructions?: string;
  skills?: unknown[];
  model?: string;
  [key: string]: unknown;
}

function _loadDefaultAgentNames(): string[] {
  if (!fs.existsSync(DEFAULT_AGENTS_YAML_PATH)) return [];
  try {
    const defaults = parseYaml(fs.readFileSync(DEFAULT_AGENTS_YAML_PATH, 'utf-8'));
    if (!Array.isArray(defaults)) return [];
    return defaults
      .filter((a): a is { name: string } => Boolean(a && typeof a === 'object' && typeof (a as { name?: unknown }).name === 'string'))
      .map((a) => a.name.toLowerCase());
  } catch (_) {
    return [];
  }
}

function getOfficialAgentNames(): string[] {
  const names = new Set(CANONICAL_OFFICIAL_NINJAS);
  for (const name of _loadDefaultAgentNames()) {
    names.add(name);
  }
  return Array.from(names);
}

function findAgent(agents: AgentRecord[], name: string): AgentRecord | undefined {
  const lowerName = name.toLowerCase();
  const searchName = lowerName.replace(/^(mcp_|_mcp_|mcp-)/, '');
  return agents.find((a) => {
    const aName = a.name.toLowerCase();
    const aBare = aName.replace(/^(mcp_|_mcp_|mcp-)/, '');
    return aName === lowerName || aBare === searchName;
  });
}

function createSubagent(name: string, options: Record<string, unknown> = {}): AgentRecord {
  const agentNameRegex = /^[a-zA-Z0-9_-]+$/;
  if (!agentNameRegex.test(name)) {
    throw new Error(`Invalid subagent name: "${name}". Only alphanumeric characters, dashes, and underscores are allowed.`);
  }

  const agents = loadAgents();
  if (findAgent(agents, name)) {
    throw new Error(`Subagent with name "${name}" already exists.`);
  }

  const newAgent: AgentRecord = {
    name,
    title: (options.title as string) || name,
    purpose: (options.purpose as string) || (options.description as string) || `Custom subagent: ${name}`,
    description: (options.description as string) || (options.purpose as string) || `Custom subagent: ${name}`,
    icon: (options.icon as string) || 'user',
    instructions: (options.instructions as string) || `Custom subagent ${name}. Follow system instructions and project conventions.`,
    skills: Array.isArray(options.skills) ? options.skills : []
  };

  if (options.model) {
    newAgent.model = String(options.model).trim();
  }

  agents.push(newAgent);
  saveAgents(agents);
  deployerMod().regenerateAndDeploy();

  return newAgent;
}

function embedSkill(agentName: string, skillName: string): boolean {
  const agents = loadAgents();
  const agent = findAgent(agents, agentName);

  if (!agent) {
    throw new Error(`Subagent "${agentName}" not found.`);
  }

  if ((agent.skills as unknown[]).includes(skillName)) {
    return false;
  }

  (agent.skills as unknown[]).push(skillName);
  saveAgents(agents);
  deployerMod().regenerateAndDeploy();
  return true;
}

function unembedSkill(agentName: string, skillName: string): boolean {
  const agents = loadAgents();
  const agent = findAgent(agents, agentName);

  if (!agent) {
    throw new Error(`Subagent "${agentName}" not found.`);
  }

  const idx = (agent.skills as unknown[]).indexOf(skillName);
  if (idx === -1) {
    return false;
  }

  (agent.skills as unknown[]).splice(idx, 1);
  saveAgents(agents);
  deployerMod().regenerateAndDeploy();
  return true;
}

function updateAgentModel(agentName: string, modelId: string | null | undefined): boolean {
  const agents = loadAgents();
  const agent = findAgent(agents, agentName);

  if (!agent) {
    throw new Error(`Subagent "${agentName}" not found.`);
  }

  if (modelId === null || modelId === undefined || modelId === '') {
    if (!('model' in agent) || agent.model === undefined) {
      return false;
    }
    delete agent.model;
  } else {
    if (agent.model === modelId) {
      return false;
    }
    agent.model = modelId;
  }

  saveAgents(agents);
  deployerMod().regenerateAndDeploy();
  return true;
}

function deleteAgent(name: string): boolean {
  const lowerName = name.toLowerCase();
  const searchName = lowerName.replace(/^(mcp_|_mcp_|mcp-)/, '');
  const official = getOfficialAgentNames();

  const isOfficial = official.some((oName) => {
    const oBare = oName.toLowerCase().replace(/^(mcp_|_mcp_|mcp-)/, '');
    return oName.toLowerCase() === lowerName || oBare === searchName;
  });

  if (isOfficial) {
    throw new Error(
      `Subagent "${name}" is a protected official Konoha ninja agent and cannot be deleted.`
    );
  }

  const agents = loadAgents();
  const initialLength = agents.length;
  const filtered = agents.filter((a) => {
    const aName = a.name.toLowerCase();
    const aBare = aName.replace(/^(mcp_|_mcp_|mcp-)/, '');
    return aName !== lowerName && aBare !== searchName;
  });

  if (filtered.length === initialLength) {
    throw new Error(`Subagent "${name}" not found.`);
  }

  try {
    const dbAgents = require('./db_agents') as { deleteAgent: (n: string) => void };
    dbAgents.deleteAgent(searchName);
    dbAgents.deleteAgent(name);
  } catch (err) {
    require('./swallowed_error').swallow(err, 'agent_crud:deleteAgent');
  }

  saveAgents(filtered);
  deployerMod().regenerateAndDeploy();
  return true;
}

function updateAgent(name: string, updates: Record<string, unknown> = {}): AgentRecord {
  const lowerName = name.toLowerCase();
  const searchName = lowerName.replace(/^(mcp_|_mcp_|mcp-)/, '');
  const official = getOfficialAgentNames();

  const isOfficial = official.some((oName) => {
    const oBare = oName.toLowerCase().replace(/^(mcp_|_mcp_|mcp-)/, '');
    return oName.toLowerCase() === lowerName || oBare === searchName;
  });

  if (isOfficial) {
    throw new Error(
      `Subagent "${name}" is a protected official Konoha ninja agent and cannot be modified directly.`
    );
  }

  const agents = loadAgents();
  const agent = agents.find((a) => {
    const aName = a.name.toLowerCase();
    const aBare = aName.replace(/^(mcp_|_mcp_|mcp-)/, '');
    return aName === lowerName || aBare === searchName;
  });

  if (!agent) {
    throw new Error(`Subagent "${name}" not found.`);
  }

  if (updates.title) agent.title = String(updates.title).trim();
  if (updates.purpose) agent.purpose = String(updates.purpose).trim();
  if (updates.description) agent.description = String(updates.description).trim();
  if (updates.instructions) agent.instructions = String(updates.instructions).trim();
  if (updates.icon) agent.icon = String(updates.icon).trim();
  if (updates.model !== undefined) {
    if (updates.model) agent.model = String(updates.model).trim();
    else delete agent.model;
  }
  if (Array.isArray(updates.skills)) {
    agent.skills = updates.skills.map((s) => String(s).trim()).filter(Boolean);
  }

  saveAgents(agents);
  deployerMod().regenerateAndDeploy();
  return agent;
}

export {
  CANONICAL_OFFICIAL_NINJAS,
  createSubagent,
  findAgent,
  embedSkill,
  unembedSkill,
  updateAgentModel,
  getOfficialAgentNames,
  deleteAgent,
  updateAgent
};
