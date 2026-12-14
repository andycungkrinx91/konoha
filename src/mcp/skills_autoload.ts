'use strict';

import type KernelApi = require('@konoha/kernel');
import {
  CANONICAL_NINJAS,
  isSoulBoundDisciplineSkill,
  normalizeAgentName,
  queryExplicitlyTargetsDisciplineSkill,
  searchFtsSkillEntries,
  swallow
} from '@konoha/kernel';
import { isDisciplineSkillName } from './skills_common';

type Database = KernelApi.SqliteDatabase;

const AUTOLOAD_SKILL_STOPWORDS = new Set(
  (
    'am an as at be by do he hi if in is it me my no of ok on or re so to up us vs we ' +
    'with from this that have make into then more some when will also about your using need want only after before first last each every both between under over ' +
    'task build create setup update test help work code tell style ' +
    'the and for are was but not you all can had her one our out day get has him his how its may new now old see two way who did let put say she too use try fix add run set bug app why bye'
  ).split(' ')
);

const YAMANAKA_MEDIA_SKILL_RE = /^(?:yamanaka-skill|threlte-|anime-|motion-production|cinema|rigging|live2d|forma)/i;
const EXPLICIT_3D_ANIME_PROMPT_RE = /\b(?:three\.?js|threejs|webgl|threlte|forma-3d|gltf|glb|3d\s+(?:model|scene|asset|mesh|avatar|mascot|world|island|render)|anime|cel[- ]?shad(?:ing|er)|shader|glsl|mascot|sakuga|rigging|live2d|sprite\s+rig|cinema(?:tic)?\s+(?:camera|film|render|video)|video\s+production|animation\s+film)\b/i;
const HOST_META_SKILL_RE = /^(?:openbot-|openbot_|antigravity-cli-isolated-home$|conversations$|run-workflow$|swarm_)/i;
const EXPLICIT_HOST_META_PROMPT_RE = /\b(?:openbot|swarm(?:_monitor|_pane)?|antigravity[- ]cli|run[-_ ]workflow|antigravity\s+conversations)\b/i;

const PERSONA_SKILL_OWNER = new Map<string, string>(
  CANONICAL_NINJAS.map((n) => [n.skill.toLowerCase(), n.name])
);

function _isForeignPersonaSkill(skillId: string, normAgent: string): boolean {
  if (!normAgent) return false;
  const root = String(skillId || '').toLowerCase().split('/')[0].replace(/@.+$/, '');
  const owner = PERSONA_SKILL_OWNER.get(root);
  return Boolean(owner && owner !== normAgent);
}

interface AutoloadGateContext {
  normAgent: string;
  explicitDiscipline: boolean;
  allowMediaSkills: boolean;
  allowHostMeta: boolean;
  lowerPrompt: string;
}

function _isAutoloadCandidateAllowed(resolvedId: string, rawName: string, ctx: AutoloadGateContext): boolean {
  const rootLower = resolvedId.toLowerCase().split('/')[0].replace(/@.+$/, '');
  const rawLower = rawName.toLowerCase();
  if ((isDisciplineSkillName(rootLower) || isSoulBoundDisciplineSkill(rawLower)) && !ctx.explicitDiscipline) {
    return false;
  }
  if (_isForeignPersonaSkill(resolvedId, ctx.normAgent) || _isForeignPersonaSkill(rawName, ctx.normAgent)) {
    return false;
  }
  if (!ctx.allowMediaSkills && YAMANAKA_MEDIA_SKILL_RE.test(rootLower)) {
    return false;
  }
  if (HOST_META_SKILL_RE.test(rootLower) && !ctx.allowHostMeta && (rootLower === 'conversations' || !ctx.lowerPrompt.includes(rootLower))) {
    return false;
  }
  return true;
}

function _resolveAutoloadId(name: string, skillName: string | undefined, type: string | undefined): string {
  if (type === 'reference') return name;
  return skillName || name;
}

function _selectViaFts(
  prompt: string,
  conn: Pick<Database, 'prepare'>,
  maxMatches: number,
  ctx: AutoloadGateContext
): { usedFts: boolean; selected: string[] } {
  const ftsEntries = searchFtsSkillEntries(
    conn,
    prompt,
    Math.max(maxMatches * 6, 30)
  );
  if (ftsEntries.length === 0) return { usedFts: false, selected: [] };

  const selected: string[] = [];
  const seen = new Set<string>();
  for (const entry of ftsEntries) {
    if (entry.coverage <= 0 && entry.nameHits <= 0) continue;
    const resolvedId = _resolveAutoloadId(entry.name, entry.skill_name, entry.type);
    if (!resolvedId || seen.has(resolvedId)) continue;
    if (!_isAutoloadCandidateAllowed(resolvedId, entry.name, ctx)) continue;
    seen.add(resolvedId);
    selected.push(resolvedId);
    if (selected.length >= maxMatches) break;
  }
  return { usedFts: true, selected };
}

function _tokenMatchesText(text: string, tok: string): boolean {
  if (tok.length <= 2 && /^[a-z0-9]+$/i.test(tok)) {
    return new RegExp(`(?:^|[^a-z0-9_])${tok}(?:$|[^a-z0-9_])`, 'i').test(text);
  }
  return text.includes(tok);
}

function _selectViaTableFallback(
  tokens: string[],
  conn: Pick<Database, 'prepare'>,
  maxMatches: number,
  ctx: AutoloadGateContext
): string[] {
  let rows: Array<{ name?: string; skill_name?: string; type?: string; content?: string }> = [];
  try {
    rows = conn.prepare('SELECT name, skill_name, type, content FROM skills').all() as Array<{
      name?: string;
      skill_name?: string;
      type?: string;
      content?: string;
    }>;
  } catch (err) {
    swallow(err, 'skills_autoload:table_fallback');
    return [];
  }

  const bestById = new Map<string, number>();
  for (const row of rows) {
    const rawName = String(row.name || row.skill_name || '');
    const resolvedId = _resolveAutoloadId(rawName, row.skill_name, row.type);
    if (!resolvedId || !_isAutoloadCandidateAllowed(resolvedId, rawName, ctx)) continue;

    const nameLower = `${rawName} ${row.skill_name || ''}`.toLowerCase();
    const haystack = `${nameLower} ${(row.content || '').substring(0, 4000)}`.toLowerCase();
    let score = 0;
    let hits = 0;
    for (const tok of tokens) {
      if (_tokenMatchesText(nameLower, tok)) {
        score += 5;
        hits += 1;
      } else if (_tokenMatchesText(haystack, tok)) {
        score += 1;
        hits += 1;
      }
    }
    if (hits === 0) continue;
    score += (hits / tokens.length) * 3;
    const prev = bestById.get(resolvedId);
    if (prev === undefined || score > prev) bestById.set(resolvedId, score);
  }

  return Array.from(bestById.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxMatches)
    .map(([id]) => id);
}

export function selectAutoloadSkills(
  prompt: string | null | undefined,
  conn: Pick<Database, 'prepare'>,
  maxMatches = 3,
  agentName?: string | null
): string[] {
  if (!prompt || !prompt.trim()) return [];
  const lowerPrompt = prompt.toLowerCase();
  const normAgent = normalizeAgentName(String(agentName || '').replace(/^mcp[_-]/, ''));
  const ctx: AutoloadGateContext = {
    normAgent,
    explicitDiscipline: queryExplicitlyTargetsDisciplineSkill(prompt),
    allowMediaSkills: normAgent === 'yamanaka' || EXPLICIT_3D_ANIME_PROMPT_RE.test(prompt),
    allowHostMeta: EXPLICIT_HOST_META_PROMPT_RE.test(prompt),
    lowerPrompt
  };

  const ftsRes = _selectViaFts(prompt, conn, maxMatches, ctx);
  if (ftsRes.usedFts) return ftsRes.selected;

  const tokens = lowerPrompt
    .replace(/[^\p{L}\p{N}_-]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !AUTOLOAD_SKILL_STOPWORDS.has(t));
  if (tokens.length === 0) return [];
  return _selectViaTableFallback(tokens, conn, maxMatches, ctx);
}
