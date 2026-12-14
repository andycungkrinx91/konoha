'use strict';

import fs = require('fs');
import path = require('path');
import platformUtils = require('@konoha/kernel');
import searchPolicy = require('@konoha/primitives');
import agentContract = require('../agent_contract');
import canonicalAgents = require('@konoha/kernel');
import agentFileSafety = require('@konoha/domain');
import common = require('./common');

export interface ClaudeAgentInput extends agentFileSafety.AgentDescriptor {
  name: string;
  delegationKeywords?: string;
  instructions?: string;
  skills?: string[];
}

export interface AgentConflictInfo {
  agent: string;
  path: string;
  proposed: string;
}

function _rewritePositiveGrepGlob(text: string): string {
  const prohibitionRe = /\b(?:do\s+not|don't|never|forbid\w*|disable\w*|ban\w*|avoid|instead\s+of|not\s+use)\b/i;
  return text.replace(/[^.!?\n]+[.!?]?/g, (segment) => {
    if (prohibitionRe.test(segment)) return segment;
    return segment
      .replace(/(?<!mcp__konoha__)\bGrep\b/g, 'mcp__konoha__token_efficient_grep')
      .replace(/(?<!mcp__konoha__)\bGlob\b/g, 'mcp__konoha__find_files_clean');
  });
}

function adaptInstructionsForClaudeCode(instructions: string | null | undefined): string {
  if (!instructions) return '';
  const rewritten = instructions
    .replace(/Always set RequestFeedback:\s*false\s+and\s+UserFacing:\s*false\s+in\s+ArtifactMetadata\s+when\s+writing\s+files\.?\s*/gi, '')
    .replace(/view_file/g, 'Read')
    .replace(/write_to_file/g, 'Write')
    .replace(/replace_file_content/g, 'Edit')
    .replace(/run_command/g, 'Bash')
    .replace(/(?:skills-db|konoha)\.find_skill/g, 'mcp__konoha__find_skill')
    .replace(/(?:skills-db|konoha)\.get_skill/g, 'mcp__konoha__get_skill')
    .replace(/(?:skills-db|konoha)\.use_skills/g, 'mcp__konoha__use_skills')
    .replace(/(?:skills-db|konoha)\.list_skills/g, 'mcp__konoha__list_skills')
    .replace(/(?:skills-db|konoha)\.optimize_report/g, 'mcp__konoha__optimize_report')
    .replace(/(?:skills-db|konoha)\.build_from_source/g, 'mcp__konoha__build_from_source')
    .replace(/(?:skills-db|konoha)\.build_from_text/g, 'mcp__konoha__build_from_text')
    .replace(/(?:skills-db|konoha)\.get_resolved_task_dir/g, 'mcp__konoha__get_resolved_task_dir')
    .replace(/(?:skills-db|konoha)\.migrate_skills/g, 'mcp__konoha__migrate_skills')
    .replace(/(?:skills-db|konoha)\.web_search/g, 'mcp__konoha__web_search')
    .replace(/(?:skills-db|konoha)\.sannin/g, 'mcp__konoha__sannin')
    .replace(/(?:skills-db|konoha)\.kage/g, 'mcp__konoha__kage')
    .replace(/(?:skills-db|konoha)\.jonin/g, 'mcp__konoha__jonin')
    .replace(/(?:skills-db|konoha)\.anbu/g, 'mcp__konoha__anbu')
    .replace(/(?:skills-db|konoha)\.chunin/g, 'mcp__konoha__chunin')
    .replace(/(?:skills-db|konoha)\.tokubetsu_jonin/g, 'mcp__konoha__tokubetsu_jonin')
    .replace(/(?:skills-db|konoha)\.genin/g, 'mcp__konoha__genin')
    .replace(/(?:skills-db|konoha)\.akatsuki/g, 'mcp__konoha__akatsuki')
    .replace(/(?:skills-db|konoha)\.yamanaka/g, 'mcp__konoha__yamanaka')
    .replace(/(?<!mcp__konoha__)\boptimize_report\b/g, 'mcp__konoha__optimize_report')
    .replace(/(?<!mcp__konoha__|[@/.])\btokubetsu-jonin\b(?!-)/g, 'mcp__konoha__tokubetsu_jonin')
    .replace(/(?<!mcp__konoha__|[@/.])\btokubetsu_jonin\b(?!-)/g, 'mcp__konoha__tokubetsu_jonin')
    .replace(/(?<!mcp__konoha__|[@/.])\bkage\b(?!-)/g, 'mcp__konoha__kage')
    .replace(/(?<!mcp__konoha__|-|[@/.])\bjonin\b(?!-)/g, 'mcp__konoha__jonin')
    .replace(/(?<!mcp__konoha__|[@/.])\banbu\b(?!-)/g, 'mcp__konoha__anbu')
    .replace(/(?<!mcp__konoha__|[@/.])\bchunin\b(?!-)/g, 'mcp__konoha__chunin')
    .replace(/(?<!mcp__konoha__|[@/.])\bgenin\b(?!-)/g, 'mcp__konoha__genin')
    .replace(/(?<!mcp__konoha__|[@/.])\bakatsuki\b(?!-)/g, 'mcp__konoha__akatsuki')
    .replace(/(?<!mcp__konoha__|[@/.])\byamanaka\b(?!-)/g, 'mcp__konoha__yamanaka')
    .replace(/(?<!mcp__konoha__|[@/.])\bsannin\b(?!-)/g, 'mcp__konoha__sannin')
    .replace(/(?<!mcp__konoha__)\bfind_skill\b/g, 'mcp__konoha__find_skill')
    .replace(/(?<!mcp__konoha__)\bget_skill\b/g, 'mcp__konoha__get_skill')
    .replace(/(?<!mcp__konoha__)\buse_skills\b/g, 'mcp__konoha__use_skills')
    .replace(/(?<!mcp__konoha__)\blist_skills\b/g, 'mcp__konoha__list_skills')
    .replace(/(?<!mcp__konoha__)\bread_file_head\b/g, 'mcp__konoha__read_file_head')
    .replace(/(?<!mcp__konoha__)\bread_file_range\b/g, 'mcp__konoha__read_file_range')
    .replace(/(?<!mcp__konoha__)\bfile_info\b/g, 'mcp__konoha__file_info')
    .replace(/(?<!mcp__konoha__)\btoken_efficient_grep\b/g, 'mcp__konoha__token_efficient_grep')
    .replace(/(?<!mcp__konoha__)\bget_file_structure\b/g, 'mcp__konoha__get_file_structure')
    .replace(/(?<!mcp__konoha__)\bfind_files_clean\b/g, 'mcp__konoha__find_files_clean');
  return _rewritePositiveGrepGlob(rewritten).trim();
}

function generateClaudeCodeSubagent(agent: ClaudeAgentInput): string {
  const rawDesc = agentFileSafety.getRoleDescription(agent);
  const kw = agent.delegationKeywords || agent.purpose || agent.name;
  const description = `${rawDesc}. Use for: ${kw.length > 160 ? `${kw.slice(0, 157)}...` : kw}.`;

  let instructions = agent.instructions || '';
  instructions = instructions.replace(/\bBefore work:\s*find_skill\([^)]*\)(?:\.\s*find_skill\([^)]*\))*\.?\s*/gi, '');
  instructions = instructions.trim();
  if (instructions && !instructions.endsWith('.')) {
    instructions += '.';
  }

  if (agent.skills && agent.skills.length > 0) {
    const skillList = agent.skills.map((s) => `"${s}"`).join(', ');
    const loadingInstruction = `Load assigned skills first: mcp__konoha__use_skills({ skills: [${skillList}] }) or mcp__konoha__get_skill.`;
    const logPattern = /Log:\s*(['"])(.*?)\1\.\s*/i;
    const logMatch = instructions.match(logPattern);
    if (logMatch && logMatch.index !== undefined) {
      const insertIndex = logMatch.index + logMatch[0].length;
      instructions = instructions.slice(0, insertIndex) + `${loadingInstruction} ` + instructions.slice(insertIndex);
    } else {
      instructions = `${loadingInstruction} ` + instructions;
    }
  }

  instructions = `${instructions}\n\n${agentContract.buildSubagentContract('claude')}`;
  const codeSearchLine = searchPolicy.buildCodeSearchPolicyCompact();
  const fileToolsLine = searchPolicy.buildFileToolsPolicyCompact();
  const body = adaptInstructionsForClaudeCode(`${instructions}\n\n${codeSearchLine}\n${fileToolsLine}\n`);

  const readOnly = agentFileSafety.isReadOnlyAgent(agent);
  const isRouter = agentFileSafety.isRouterAgent(agent);
  const rawToolGrants = common.buildSubagentToolGrants('claude', agent);
  const toolGrants = isRouter
    ? [...rawToolGrants, ...(rawToolGrants.includes('Agent') ? [] : ['Agent'])]
    : rawToolGrants.filter((t) => t !== 'Task' && t !== 'Agent');
  common.assertNoWildcardGrants(toolGrants, `claude code subagent ${agent.name} tools`);

  const disallowed = readOnly
    ? ['Write', 'Edit', 'Bash', 'NotebookEdit', 'Agent']
    : (isRouter ? [] : ['Agent']);

  const frontmatter = [
    '---',
    `name: ${agent.name}`,
    `description: "${description.replace(/"/g, '\\"').replace(/\n/g, ' ')}"`,
    'generated_by: konoha',
    'tools:',
    ...toolGrants.map((t) => `  - ${t}`),
    ...(disallowed.length > 0 ? ['disallowedTools:', ...disallowed.map((t) => `  - ${t}`)] : []),
    '---',
    ''
  ];

  return frontmatter.join('\n') + body;
}

function _cleanMcpAgentFiles(dir: string): void {
  try {
    const files = fs.readdirSync(dir);
    for (const file of files) {
      if (!file.startsWith('mcp_') || !file.endsWith('.md')) continue;
      const full = path.join(dir, file);
      if (!agentFileSafety.isKonohaOwnedAgentFile(full)) continue;
      fs.unlinkSync(full);
    }
  } catch (err) { platformUtils.swallow(err, 'claude_agent_files:cleanMcpAgentFiles'); }
}

function _isDeployableAgent(agent: Partial<ClaudeAgentInput> | null | undefined, agentsDir: string): agent is ClaudeAgentInput {
  if (!agent || !agent.name) return false;
  if (!common.validateAgentName(agent.name, agentsDir)) return false;
  return !agent.name.startsWith('mcp_') && !agent.name.startsWith('cli-test-');
}

function _needsConflictParking(targetPath: string, mdContent: string): boolean {
  if (!platformUtils.fileExists(targetPath) || agentFileSafety.isKonohaOwnedAgentFile(targetPath)) return false;
  return fs.readFileSync(targetPath, 'utf8') !== mdContent;
}

function _parkConflictingAgent(targetPath: string, mdContent: string, agentName: string): AgentConflictInfo {
  const backupPath = `${targetPath}.konoha-backup`;
  if (!platformUtils.fileExists(backupPath)) {
    try { fs.copyFileSync(targetPath, backupPath); } catch (err) { platformUtils.swallow(err, 'claude_agent_files:backupConflict'); }
  }
  const proposed = `${targetPath}.konoha-proposed`;
  fs.writeFileSync(proposed, mdContent);
  return { agent: agentName, path: targetPath, proposed };
}

function _reportAgentConflicts(conflicts: AgentConflictInfo[]): void {
  if (!conflicts.length) return;
  process.stderr.write(
    `! Kept ${conflicts.length} existing agent file(s); Konoha's versions written to *.konoha-proposed (e.g. ${conflicts[0].proposed})\n`
  );
}

function _deployClaudeCodeAgents(
  agents: ClaudeAgentInput[] | null | undefined,
  options: { home?: string; silent?: boolean } = {}
): AgentConflictInfo[] | undefined {
  if (!agents || !agents.length) return undefined;
  const deployAgents = canonicalAgents.getDeployableAgents(agents) as ClaudeAgentInput[];
  const claudeAgentsDir = (options && options.home ? path.join(options.home, '.claude', 'agents') : path.join(common.HOME, '.claude', 'agents'));
  platformUtils.ensureDir(claudeAgentsDir);
  const conflicts: AgentConflictInfo[] = [];
  for (const agent of deployAgents) {
    if (!_isDeployableAgent(agent, claudeAgentsDir)) continue;
    const mdContent = generateClaudeCodeSubagent(agent);
    const targetPath = path.join(claudeAgentsDir, agent.name + '.md');
    if (_needsConflictParking(targetPath, mdContent)) {
      conflicts.push(_parkConflictingAgent(targetPath, mdContent, agent.name));
      continue;
    }
    fs.writeFileSync(targetPath, mdContent);
  }
  _cleanMcpAgentFiles(claudeAgentsDir);
  if (conflicts.length > 0 && options.silent !== true) _reportAgentConflicts(conflicts);
  return conflicts;
}

const AGENT_OWNERSHIP_MARKER = agentFileSafety.AGENT_OWNERSHIP_MARKER;
const isKonohaOwnedAgentFile = agentFileSafety.isKonohaOwnedAgentFile;

export {
  adaptInstructionsForClaudeCode,
  generateClaudeCodeSubagent,
  AGENT_OWNERSHIP_MARKER,
  isKonohaOwnedAgentFile,
  _cleanMcpAgentFiles,
  _isDeployableAgent,
  _needsConflictParking,
  _parkConflictingAgent,
  _reportAgentConflicts,
  _deployClaudeCodeAgents
};
