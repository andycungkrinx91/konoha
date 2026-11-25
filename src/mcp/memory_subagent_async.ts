'use strict';

/**
 * Asynchronous subagent execution helper for Konoha MCP delegation.
 * Uses `retrieveUnifiedContextAsync` (async Tree-sitter WASM + Granite/MiniLM semantic
 * retrieval + LSP enrichment) when compiling @genin context without blocking on sync fallback.
 */

import geninRetrieval = require('../code_intel/genin_retrieval');
import { composeProjectContext, readCachedProjectContext } from './project_context_prompt';
import { _prepareAgentRun, _finalizeAgentRun } from './memory_subagent_runner';

async function _fetchGeninRetrievalBlockAsync(
  dbAgentName: string,
  instructions: string,
  resolvedProjPath: string,
  resolvedSessionId: string,
  retrievalOptions?: Record<string, unknown>
): Promise<string> {
  if (dbAgentName !== 'genin') return '';
  const retrieved = await geninRetrieval.retrieveUnifiedContextAsync({
    projectPath: resolvedProjPath,
    query: instructions,
    agentName: dbAgentName,
    sessionId: resolvedSessionId,
    maxChars: 1100,
    maxHits: 4,
    ...retrievalOptions
  });
  return retrieved && retrieved.available && typeof retrieved.text === 'string' ? retrieved.text : '';
}

async function formatProjectContextAsync(
  dbAgentName: string,
  instructions: string,
  resolvedProjPath: string,
  resolvedSessionId: string,
  retrievalOptions: Record<string, unknown> = {}
): Promise<string> {
  const cached = readCachedProjectContext(dbAgentName, instructions, resolvedProjPath, resolvedSessionId);
  if (cached !== undefined) return cached;
  try {
    const retrievalBlock = await _fetchGeninRetrievalBlockAsync(
      dbAgentName, instructions, resolvedProjPath, resolvedSessionId, retrievalOptions
    );
    // Same cache as the sync path: whichever composes first fixes the prefix, so
    // a turn that falls back to sync retrieval cannot reshuffle it.
    return composeProjectContext(dbAgentName, instructions, resolvedProjPath, resolvedSessionId, retrievalBlock);
  } catch (_) {
    return '';
  }
}

async function runMcpAgentAsync(
  agentName: string,
  task: unknown = null,
  context: unknown = null,
  constraints: unknown = null,
  ...rest: unknown[]
): Promise<string> {
  const prep = _prepareAgentRun(agentName, task, context, constraints, rest);
  if ('earlyReturn' in prep && prep.earlyReturn !== undefined) return prep.earlyReturn;
  if (!('dbAgentName' in prep)) return '';
  const optsWithRetrieval = prep.opts as typeof prep.opts & { retrievalOptions?: Record<string, unknown> };
  const projectContextBlock = await formatProjectContextAsync(
    prep.dbAgentName,
    prep.instructions,
    prep.resolvedProjPath,
    prep.resolvedSessionId,
    optsWithRetrieval && optsWithRetrieval.retrievalOptions ? optsWithRetrieval.retrievalOptions : undefined
  );
  return _finalizeAgentRun(prep, projectContextBlock);
}

export = {
  formatProjectContextAsync,
  runMcpAgentAsync
};
