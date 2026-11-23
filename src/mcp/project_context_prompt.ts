/**
 * The project-context prefix that every subagent prompt starts with.
 *
 * It must be byte-identical across the turns of one task: that is what makes the
 * client's prefix cache hit, and it is what `test_e2e_install_upgrade_reinstall`
 * pins as "genin prompts must be deterministic across turns". The composed block
 * is not naturally stable — `retrieveUnifiedContextSync` reports `indexed` on its
 * first call and `fresh` afterwards, and that first call also persists a topology
 * memory which changes the base block — so the first answer for a
 * (project, session, agent, instructions) is kept and reused. The sync and async
 * runners share the cache, so whichever composes first fixes the prefix.
 *
 * ponytail: per-process, no TTL. A topology change mid-task will not reach the
 * prefix until the MCP process restarts; that is the trade prefix stability
 * requires. Add a TTL keyed on `code_index_roots.indexed_at` if a stale prefix
 * ever costs more than a cache miss.
 */

interface PersonaMemoryModule {
  getProjectProfile: (projectPathOrHash: string) => Record<string, unknown> | null;
  saveOrUpdateProject: (projectPath: string) => string;
  queryMemories: (opts: {
    agentName: string;
    query: string;
    projectPath: string;
    sessionId: string;
    limit: number;
    excludeDomains: string[];
  }) => unknown[];
  formatProjectContextForPrompt: (
    projProfile: Record<string, unknown> | null,
    projMems: unknown[],
    mode: number,
    compact: boolean
  ) => string;
}

interface GeninRetrievalModule {
  retrieveUnifiedContextSync: (opts: {
    projectPath: string;
    query: string;
    agentName: string;
    sessionId: string;
    maxChars: number;
    maxHits: number;
  }) => { available?: boolean; text?: string } | null;
}

function _requireModule<T>(candidates: readonly string[]): T {
  for (const candidate of candidates) {
    try {
      return require(candidate) as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error(`Module unreachable (tried ${candidates.join(', ')})`);
}

const personaMemory = _requireModule<PersonaMemoryModule>(['../persona_memory', '../../src/persona_memory']);
const { retrieveUnifiedContextSync } = _requireModule<GeninRetrievalModule>([
  '../code_intel/genin_retrieval',
  '../../src/code_intel/genin_retrieval'
]);

const CONTEXT_CACHE = new Map<string, string>();
const CONTEXT_CACHE_MAX = 64;

function contextCacheKey(
  dbAgentName: string,
  instructions: string,
  resolvedProjPath: string,
  resolvedSessionId: string
): string {
  return `${resolvedProjPath}\u0000${resolvedSessionId}\u0000${dbAgentName}\u0000${instructions}`;
}

function remember(key: string, context: string): string {
  // Evict the oldest, not the whole map: a long session reaches 64 distinct
  // (project, session, agent, instructions) keys easily, and clearing would
  // recompose every still-running task against fresh retrieval state — the exact
  // prefix reshuffle this cache exists to prevent.
  if (CONTEXT_CACHE.size >= CONTEXT_CACHE_MAX) {
    const oldestKey = CONTEXT_CACHE.keys().next().value;
    if (oldestKey !== undefined) CONTEXT_CACHE.delete(oldestKey);
  }
  CONTEXT_CACHE.set(key, context);
  return context;
}

export function loadBaseProjectContext(
  dbAgentName: string,
  instructions: string,
  resolvedProjPath: string,
  resolvedSessionId: string
): string {
  let projProfile = personaMemory.getProjectProfile(resolvedProjPath);
  if (!projProfile) {
    const pHash = personaMemory.saveOrUpdateProject(resolvedProjPath);
    projProfile = personaMemory.getProjectProfile(pHash);
  }
  const projMems = personaMemory.queryMemories({
    agentName: dbAgentName,
    query: instructions,
    projectPath: resolvedProjPath,
    sessionId: resolvedSessionId,
    limit: 2,
    // Sibling findings arrive as their own prompt block; recalling them here too would duplicate them.
    excludeDomains: ['shared_task']
  });
  return personaMemory.formatProjectContextForPrompt(projProfile, projMems, 1, true);
}

/** The already-composed prefix, or `undefined` when this task has none yet. */
export function readCachedProjectContext(
  dbAgentName: string,
  instructions: string,
  resolvedProjPath: string,
  resolvedSessionId: string
): string | undefined {
  return CONTEXT_CACHE.get(contextCacheKey(dbAgentName, instructions, resolvedProjPath, resolvedSessionId));
}

export function composeProjectContext(
  dbAgentName: string,
  instructions: string,
  resolvedProjPath: string,
  resolvedSessionId: string,
  retrievalBlock?: string
): string {
  const key = contextCacheKey(dbAgentName, instructions, resolvedProjPath, resolvedSessionId);
  const cached = CONTEXT_CACHE.get(key);
  if (cached !== undefined) return cached;
  return remember(key, `${loadBaseProjectContext(dbAgentName, instructions, resolvedProjPath, resolvedSessionId)}${retrievalBlock || ''}`);
}

export function formatProjectContext(
  dbAgentName: string,
  instructions: string,
  resolvedProjPath: string,
  resolvedSessionId: string
): string {
  const cached = readCachedProjectContext(dbAgentName, instructions, resolvedProjPath, resolvedSessionId);
  if (cached !== undefined) return cached;
  try {
    let retrievalBlock = '';
    if (dbAgentName === 'genin') {
      const retrieved = retrieveUnifiedContextSync({
        projectPath: resolvedProjPath,
        query: instructions,
        agentName: dbAgentName,
        sessionId: resolvedSessionId,
        maxChars: 1100,
        maxHits: 4
      });
      if (retrieved && retrieved.available && retrieved.text) retrievalBlock = retrieved.text;
    }
    return composeProjectContext(dbAgentName, instructions, resolvedProjPath, resolvedSessionId, retrievalBlock);
  } catch {
    return '';
  }
}
