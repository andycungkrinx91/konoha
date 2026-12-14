/**
 * FTS5 skill query normalization, stop-word filtering, multi-token coverage
 * scoring, and soul-bound discipline demotion for Konoha hybrid skill retrieval.
 */

'use strict';

import type { BackfillConnectionLike } from './vector_backfill.js';
import { swallow } from './swallowed_error.js';

export type FtsConnectionLike = Pick<BackfillConnectionLike, 'prepare'>;

export interface FtsScoredSkillEntry {
  name: string;
  skill_name: string;
  type: string;
  tags: string;
  ftsScore: number;
  coverage: number;
  nameHits: number;
}

export const FTS_STOP_WORDS = new Set([
  'dan', 'atau', 'yang', 'di', 'ke', 'dari', 'untuk', 'pada', 'dengan', 'adalah', 'ini', 'itu',
  'the', 'a', 'an', 'and', 'or', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'is', 'are', 'was', 'were',
  'bug', 'bugs', 'fix', 'issue', 'task', 'step', 'list', 'rule', 'rules', 'agent', 'subagent',
  'action', 'response', 'error', 'update', 'sync', 'docs', 'guide', 'help', 'please', 'need', 'want',
  'work', 'working', 'properly', 'check', 'make', 'using'
]);

const SOUL_DISCIPLINE_PREFIX = 'antislop-';

export function isSoulBoundDisciplineSkill(name: string): boolean {
  const lower = String(name || '').toLowerCase();
  const base = lower.split('/')[0].replace(/@.+$/, '');
  return base === 'i-have-adhd' || base === 'antislop' || base.startsWith(SOUL_DISCIPLINE_PREFIX);
}

export function queryExplicitlyTargetsDisciplineSkill(query: string): boolean {
  const lower = String(query || '').toLowerCase();
  return /\b(?:adhd|i-have-adhd|antislop|anti-slop|slop)\b/.test(lower);
}

export const FTS_MULTILINGUAL_SYNONYMS: Record<string, string[]> = {
  'arsitektur': ['architecture', 'architect', 'kage-skill'],
  'keamanan': ['security', 'audit', 'kage-skill'],
  'keputusan': ['decision', 'kage-skill'],
  'antarmuka': ['frontend', 'ui', 'jonin-skill'],
  'styling': ['styling', 'tailwind', 'jonin-skill'],
  'perbaikan': ['bug', 'fix', 'anbu-skill'],
  'infrastruktur': ['infrastructure', 'anbu-skill'],
  'backend': ['backend', 'anbu-skill'],
  'pemetaan': ['mapping', 'genin-skill'],
  'struktur': ['structure', 'genin-skill'],
  'dependensi': ['dependency', 'dependencies', 'genin-skill'],
  'berkas': ['file'],
  'dokumentasi': ['documentation', 'tokubetsu-jonin-skill'],
  'panduan': ['guide', 'tokubetsu-jonin-skill']
};

export function extractCoreQueryTokens(cleanQ: string): string[] {
  const rawTokens = cleanQ.split(/\s+/).filter(Boolean).map((t) => t.toLowerCase());
  const nonStop = Array.from(new Set(rawTokens.filter((t) => !FTS_STOP_WORDS.has(t) && t.length > 1)));
  if (nonStop.length > 0) return nonStop;
  return Array.from(new Set(rawTokens.filter((t) => t.length > 1)));
}

export function extractTokenSet(cleanQ: string): Set<string> {
  const coreTokens = extractCoreQueryTokens(cleanQ);
  const tokenSet = new Set<string>();
  for (const t of coreTokens) {
    tokenSet.add(t);
    const synonyms = FTS_MULTILINGUAL_SYNONYMS[t];
    if (synonyms) {
      for (const syn of synonyms) tokenSet.add(syn);
    }
  }
  return tokenSet;
}

function _textMatchesTokenVariants(haystack: string, tok: string): boolean {
  const variants = [tok, ...(FTS_MULTILINGUAL_SYNONYMS[tok] || [])];
  for (const v of variants) {
    if (haystack.includes(v)) return true;
  }
  if (tok.includes('-')) {
    const parts = tok.split('-').filter((p) => p.length > 1);
    if (parts.length > 1 && parts.every((p) => haystack.includes(p))) return true;
  }
  return false;
}

export function searchFtsSkillEntries(
  conn: FtsConnectionLike,
  query: string,
  candidateK: number
): FtsScoredSkillEntry[] {
  const cleanQ = query.replace(/[^\p{L}\p{N}_\s-]/gu, ' ').trim();
  if (!cleanQ) return [];
  const coreTokens = extractCoreQueryTokens(cleanQ);
  const tokenSet = extractTokenSet(cleanQ);
  if (tokenSet.size === 0) return [];

  try {
    const dbMod = require('./db.js') as { hasFts5Support?: (c: FtsConnectionLike) => boolean };
    if (dbMod.hasFts5Support && !dbMod.hasFts5Support(conn)) return [];
    const ftsQuery = Array.from(tokenSet).map((t) => `"${t}"*`).join(' OR ');
    const fetchLimit = Math.max(candidateK * 3, 45);
    const ftsSql = `
      SELECT s.name, s.skill_name, s.type, s.tags,
             substr(COALESCE(s.content, ''), 1, 4000) AS content_head,
             bm25(skills_fts, 10.0, 5.0, 8.0, 1.0) as rank
      FROM skills_fts
      JOIN skills s ON skills_fts.rowid = s.rowid
      WHERE skills_fts MATCH ?
      ORDER BY rank ASC
      LIMIT ?
    `;
    const rows = conn.prepare(ftsSql).all(ftsQuery, fetchLimit);
    if (!rows || rows.length === 0) return [];

    const explicitDiscipline = queryExplicitlyTargetsDisciplineSkill(query);
    let maxBm25 = 0;
    for (const r of rows) {
      const mag = Math.max(0, -Number(r.rank || 0));
      if (mag > maxBm25) maxBm25 = mag;
    }

    const scored: FtsScoredSkillEntry[] = rows.map((r) => {
      const name = String(r.name || '');
      const skillName = String(r.skill_name || '');
      const type = String(r.type || 'skill');
      const tags = String(r.tags || '');
      const nameBag = `${name} ${skillName}`.toLowerCase();
      const tagsLower = tags.toLowerCase();
      const bodyLower = String(r.content_head || '').toLowerCase();

      let nameHits = 0;
      let tagHits = 0;
      let covered = 0;
      for (const tok of coreTokens) {
        if (_textMatchesTokenVariants(nameBag, tok)) {
          nameHits += 1;
          covered += 1;
        } else if (_textMatchesTokenVariants(tagsLower, tok)) {
          tagHits += 1;
          covered += 1;
        } else if (_textMatchesTokenVariants(bodyLower, tok)) {
          covered += 1;
        }
      }

      const denom = Math.max(1, coreTokens.length);
      const coverage = covered / denom;
      const bm25Norm = maxBm25 > 0 ? Math.max(0, -Number(r.rank || 0)) / maxBm25 : 0;
      let ftsScore = coverage * 2.2 + (nameHits / denom) * 1.8 + (tagHits / denom) * 0.6 + bm25Norm * 1.0;
      if (isSoulBoundDisciplineSkill(name) && !explicitDiscipline) {
        ftsScore *= 0.15;
      }

      return { name, skill_name: skillName, type, tags, ftsScore, coverage, nameHits };
    });

    scored.sort((a, b) => b.ftsScore - a.ftsScore);
    return scored.slice(0, candidateK);
  } catch (err) {
    swallow(err, 'vector_fts#searchFtsSkillEntries');
    return [];
  }
}

export function searchFtsSkills(conn: FtsConnectionLike, query: string, candidateK: number): string[] {
  return searchFtsSkillEntries(conn, query, candidateK).map((e) => e.name);
}

function _escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

export function collectLikeFallbackRows(
  conn: FtsConnectionLike,
  cleanQuery: string,
  candidateK: number
): Array<Record<string, unknown>> {
  try {
    const coreTokens = extractCoreQueryTokens(cleanQuery.replace(/[^\p{L}\p{N}_\s-]/gu, ' ').trim());
    const explicitDiscipline = queryExplicitlyTargetsDisciplineSkill(cleanQuery);
    if (coreTokens.length <= 1) {
      const term = coreTokens.length === 1 ? coreTokens[0] : cleanQuery.trim();
      const escaped = `%${_escapeLikePattern(term)}%`;
      const rows = conn.prepare(`
        SELECT name FROM skills
        WHERE name LIKE ? ESCAPE '\\' OR skill_name LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\'
        ORDER BY byte_size ASC
        LIMIT ?
      `).all(escaped, escaped, escaped, candidateK * 3);
      return rows
        .map((r, idx) => {
          const name = String(r.name || '');
          let score = 1 + 1 / (idx + 2);
          if (isSoulBoundDisciplineSkill(name) && !explicitDiscipline) score *= 0.15;
          return { name, _score: score };
        })
        .sort((a, b) => b._score - a._score)
        .slice(0, candidateK);
    }
    const whereParts = coreTokens.slice(0, 6).map(
      () => "(LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(skill_name) LIKE ? ESCAPE '\\' OR LOWER(tags) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(content, '')) LIKE ? ESCAPE '\\')"
    );
    const params: unknown[] = [];
    for (const tok of coreTokens.slice(0, 6)) {
      const lk = `%${_escapeLikePattern(tok)}%`;
      params.push(lk, lk, lk, lk);
    }
    const rows = conn.prepare(`
      SELECT name, skill_name, tags, substr(COALESCE(content, ''), 1, 2000) AS content_head
      FROM skills
      WHERE ${whereParts.join(' OR ')}
      LIMIT ?
    `).all(...params, candidateK * 3);
    return rows
      .map((r) => {
        const name = String(r.name || '');
        const bag = `${name} ${String(r.skill_name || '')} ${String(r.tags || '')} ${String(r.content_head || '')}`.toLowerCase();
        const nameBag = `${name} ${String(r.skill_name || '')}`.toLowerCase();
        let score = 0;
        for (const tok of coreTokens) {
          if (nameBag.includes(tok)) score += 3;
          else if (bag.includes(tok)) score += 1;
        }
        if (isSoulBoundDisciplineSkill(name) && !explicitDiscipline) score *= 0.15;
        return { name, _score: score };
      })
      .sort((a, b) => b._score - a._score)
      .slice(0, candidateK);
  } catch (err) {
    swallow(err, 'vector_fts#collectLikeFallbackRows');
    return [];
  }
}
