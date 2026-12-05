/**
 * One indexed skill row as the retrieval layer reports it.
 *
 * Only the fields routing and reporting actually read are modelled here; the
 * index carries more, and widening this type is a contract change.
 */
export interface SkillRecord {
  readonly name: string;
  readonly skill_name?: string;
  readonly description?: string;
  readonly path?: string;
  readonly score?: number;
  readonly type?: string;
  readonly tags?: string;
}

/**
 * Skill retrieval boundary, implemented by `src/mcp/skills_search.js`.
 *
 * Callers that rank or page skills depend on this shape rather than on the
 * search module, so a different backing store can be substituted without
 * touching routing code. The top-5 rule is enforced by the implementation, not
 * by this contract.
 */
export interface SkillIndexPort {
  findSkill(keyword: string, limit?: number, agent?: string): Promise<SkillRecord[]>;
  listSkills(agent?: string): Promise<SkillRecord[]>;
  querySkillsByKeyword(keyword: string, limit?: number): SkillRecord[];
  getAgentSkills(agent: string): SkillRecord[];
  clearSkillQueryCache(): void;
}
