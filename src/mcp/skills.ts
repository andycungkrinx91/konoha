'use strict';

/**
 * Konoha MCP Skills Subsystem (Facade)
 * Modularized into:
 * - src/mcp/skills_common.ts
 * - src/mcp/skills_search.ts
 * - src/mcp/skills_retrieval.ts
 */

export {
  normalizeLegacySkillName,
  contentHash,
  levenshtein,
  fuzzyResolveSkill,
  smartTruncate,
  findInMirror,
  logToolCall
} from './skills_common';

export {
  autoDetectSkills,
  autoMigrateProjectSkills,
  querySkillsByKeyword,
  clearSkillQueryCache,
  findSkill,
  findSkillAsync,
  listSkills,
  getAgentSkills
} from './skills_search';

export {
  getSkill,
  useSkills,
  optimizeReport
} from './skills_retrieval';
