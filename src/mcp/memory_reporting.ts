'use strict';

/**
 * Konoha MCP Subsystem - Memory, Context, Reporting & Subagent Execution (Facade)
 * Modularized into:
 * - src/mcp/memory_project_context.ts
 * - src/mcp/memory_subagent_runner.ts
 */

import projectContext = require('./memory_project_context');
import subagentRunner = require('./memory_subagent_runner');

export const getMainModel = subagentRunner.getMainModel;
export const applyFileEdits = subagentRunner.applyFileEdits;
export const autoloadSkillsFromPrompt = subagentRunner.autoloadSkillsFromPrompt;
export const buildSubagentMcpBlock = subagentRunner.buildSubagentMcpBlock;
export const truncateAtBoundary = subagentRunner.truncateAtBoundary;
export const cleanRedundantPersonaText = subagentRunner.cleanRedundantPersonaText;
export const runMcpAgent = subagentRunner.runMcpAgent;
export const runMcpAgentAsync = subagentRunner.runMcpAgentAsync;

export const assessValidationEvidence = projectContext.assessValidationEvidence;
export const reportFromAgent = projectContext.reportFromAgent;
export const reportFromAgentAsync = projectContext.reportFromAgentAsync;
export const getProjectContext = projectContext.getProjectContext;
export const saveProjectContext = projectContext.saveProjectContext;
export const queryProjectMemory: typeof projectContext.queryProjectMemory = projectContext.queryProjectMemory;
