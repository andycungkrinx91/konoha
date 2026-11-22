/**
 * Konoha MCP Subsystem - Memory, Context, Reporting & Subagent Execution (Facade)
 *
 * Modularized into memory_project_context and memory_subagent_runner. Both are still
 * JavaScript, so their shape is declared here rather than inferred; the facade exists so
 * callers have one import, not two.
 */
type Facade = Record<string, (...args: unknown[]) => unknown>;

const projectContext = require('./memory_project_context') as Facade;
const subagentRunner = require('./memory_subagent_runner') as Facade;

export const getMainModel = subagentRunner.getMainModel;
export const applyFileEdits = subagentRunner.applyFileEdits;
export const autoloadSkillsFromPrompt = subagentRunner.autoloadSkillsFromPrompt;
export const buildSubagentMcpBlock = subagentRunner.buildSubagentMcpBlock;
export const truncateAtBoundary = subagentRunner.truncateAtBoundary;
export const assessValidationEvidence = projectContext.assessValidationEvidence;
export const reportFromAgent = projectContext.reportFromAgent;
export const reportFromAgentAsync = projectContext.reportFromAgentAsync;
export const getProjectContext = projectContext.getProjectContext;
export const saveProjectContext = projectContext.saveProjectContext;
export const queryProjectMemory = projectContext.queryProjectMemory;
export const cleanRedundantPersonaText = subagentRunner.cleanRedundantPersonaText;
export const runMcpAgent = subagentRunner.runMcpAgent;
export const runMcpAgentAsync = subagentRunner.runMcpAgentAsync;
