'use strict';

/**
 * src/mcp/memory_prompt_budget.js — prompt budget, text shaping and skill autoload.
 *
 * The system prompt is assembled against a byte ceiling, so every decision about what to
 * keep has to be in one place: how large the prompt may get, how small it may shrink, how
 * a block is cut without splitting a UTF-8 sequence, how a discipline tier is chosen for the
 * remaining headroom, and which skills the task text suggests. Split out of
 * memory_subagent_runner so the runner keeps the run lifecycle and this keeps the arithmetic.
 */

const { buildDisciplineContract, COMPACT_REMINDER } = require('./discipline_contract');
const { REMEDIATION_INVARIANT } = require('./remediation_contract');
const {
  slicePreservingHeadMiddleTail,
  sliceBytesPreservingHeadMiddleTail
} = require('../context_budget');

const AUTOLOAD_SKILL_STOPWORDS = new Set([
  'with', 'from', 'this', 'that', 'have', 'make', 'into', 'then', 'more', 'some',
  'when', 'will', 'also', 'about', 'your', 'using', 'need', 'want', 'only', 'after',
  'before', 'first', 'last', 'each', 'every', 'both', 'between', 'under', 'over',
  'task', 'build', 'create', 'setup', 'update', 'test', 'help', 'work', 'code'
]);

function autoloadSkillsFromPrompt(prompt, conn, maxMatches = 3) {
  if (!prompt || !prompt.trim()) return [];
  const tokens = prompt.toLowerCase().replace(/[^a-z0-9_-]/g, ' ').split(/\s+/).filter(t => t.length > 3 && !AUTOLOAD_SKILL_STOPWORDS.has(t));
  if (tokens.length === 0) return [];

  const rows = conn.prepare("SELECT skill_name, content FROM skills WHERE type = 'skill'").all();
  const scored = [];
  for (const row of rows) {
    if (row.skill_name.startsWith('antislop') || row.skill_name === 'i-have-adhd') continue;
    const nameLower = row.skill_name.toLowerCase();
    const haystack = (nameLower + ' ' + (row.content || '').substring(0, 300)).toLowerCase();
    const score = tokens.reduce((s, t) => s + (nameLower.includes(t) ? 5 : (haystack.includes(t) ? 1 : 0)), 0);
    if (score > 0) scored.push({ score, name: row.skill_name });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxMatches).map(x => x.name);
}

const RESEARCH_AGENTS = new Set(['chunin']);

/**
 * Web research must be retrieved through RTK so the provider receives compressed,
 * citation-bearing text instead of raw markup. Non-research agents get no extra
 * bytes: their template contract is unchanged.
 */
function buildResearchFetchRule(agentName) {
  if (!RESEARCH_AGENTS.has(agentName)) return '';
  return '- RESEARCH RETRIEVAL: Fetch every source through `rtk curl <url>`; never bare curl, wget, or raw fetch. Keep URLs and citation ids verbatim.' + '\n';
}

/** Whole-prompt token guardrail and the floor the system prompt may not shrink below. */
const PROMPT_CEILING_BYTES = 8000;
const SYSTEM_PROMPT_FLOOR_BYTES = 1500;
/** Bytes of skill SOP kept before the budget may drop skill bodies entirely. */
const MIN_SKILL_PREVIEW_BYTES = 600;

const REMEDIATION_FALLBACK = `${REMEDIATION_INVARIANT} ${COMPACT_REMINDER}`;

/**
 * Pick the largest discipline block the remaining prompt budget can carry.
 * The remediation loop is invariant, so every tier keeps it: the full
 * contract (loop first), then loop plus compact reminder, then the loop line.
 *
 * @param {number} headroomBytes
 * @returns {string}
 */
function resolveDisciplineBlock(headroomBytes) {
  if (headroomBytes > COMPACT_REMINDER.length) {
    const contract = buildDisciplineContract({ maxBytes: headroomBytes });
    if (contract) return contract;
  }
  for (const candidate of [REMEDIATION_FALLBACK, REMEDIATION_INVARIANT]) {
    if (Buffer.byteLength(candidate, 'utf8') + 1 <= headroomBytes) return candidate;
  }
  return '';
}
/**
 * Hard byte ceiling for the assembled prompt. `truncateAtBoundary` works in
 * characters, so a multi-byte body could still overshoot; this converges on the
 * byte budget and is the last line of defence for the token guardrail.
 *
 * @param {string} text
 * @param {number} maxBytes
 * @returns {string}
 */
function clampToBytes(text, maxBytes) {
  return sliceBytesPreservingHeadMiddleTail(text || '', maxBytes, { markerLabel: 'prompt-cap' });
}

function truncateAtBoundary(text, maxChars) {
  const s = text || '';
  if (s.length <= maxChars) return s;
  return slicePreservingHeadMiddleTail(s, maxChars, { markerLabel: 'truncated' });
}

function cleanRedundantPersonaText(text) {
  if (!text) return '';
  return text
    .replace(/Base personality: High Effort \+ Instruct Style —[^.]+\./gi, '')
    .replace(/and adhere strictly to base personality:[^.]+\./gi, '')
    .replace(/Call konoha\.find_skill for skills\.[\s\S]*?(?=Call the code_search|\. [A-Z]|$)/gi, '')
    .replace(/Call the code_search tools? \(code_search\/code_symbol\) directly for codebase search\. Do NOT mix them\.?/gi, '')
    .replace(/Do NOT call `?code_search`? tools[^.]+./gi, '')
    .replace(/NEVER use `?code_search`? for skills\.?/gi, '')
    .replace(/NEVER use grep, glob, find[^.]+\./gi, '')
    .replace(/Always use `?konoha`? MCP tools[^.]+\./gi, '')
    .replace(/\s*\.\s*\./g, '.')
    .replace(/^\s*\.\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function queryAgentRow(rowConn, name) {
  try {
    return rowConn.prepare('SELECT name, title, purpose, skills, constraints_text, instructions, model FROM agents WHERE name = ?').get(name) ||
           rowConn.prepare('SELECT name, title, purpose, skills, constraints_text, instructions, model FROM agents WHERE name = ?').get(`mcp_${name}`);
  } catch (colErr) {
    if (colErr?.message?.includes('no such column: model')) {
      return rowConn.prepare('SELECT name, title, purpose, skills, constraints_text, instructions FROM agents WHERE name = ?').get(name) ||
             rowConn.prepare('SELECT name, title, purpose, skills, constraints_text, instructions FROM agents WHERE name = ?').get(`mcp_${name}`);
    }
    throw colErr;
  }
}

function safeParseSkills(skillsRaw) {
  if (!skillsRaw) return [];
  try {
    const parsed = JSON.parse(skillsRaw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

module.exports = {
  AUTOLOAD_SKILL_STOPWORDS,
  autoloadSkillsFromPrompt,
  RESEARCH_AGENTS,
  buildResearchFetchRule,
  PROMPT_CEILING_BYTES,
  SYSTEM_PROMPT_FLOOR_BYTES,
  MIN_SKILL_PREVIEW_BYTES,
  REMEDIATION_FALLBACK,
  resolveDisciplineBlock,
  clampToBytes,
  truncateAtBoundary,
  cleanRedundantPersonaText,
  queryAgentRow,
  safeParseSkills
};
