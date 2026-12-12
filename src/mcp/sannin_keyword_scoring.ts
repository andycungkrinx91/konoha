'use strict';

/**
 * Narrow prompt sanitization and boundary-aware keyword scoring for Sannin routing.
 *
 * File paths (e.g. `Shared/.../yamanaka-arena-90s/build_90s_audio.py`) and
 * exclusion/deferral clauses (e.g. `before Yamanaka rendering`, `not Yamanaka`,
 * `no video/audio generation`) must not register as positive domain signals.
 */

const FILE_EXTS = 'js|jsx|mjs|cjs|ts|tsx|py|go|rs|java|rb|php|sql|md|json|ya?ml|css|html|svelte|vue|sh|wav|mp3|mp4|glb|gltf|obj|stl|ply|usdz|txt|toml|ini|cfg';

const URL_PATTERN = /https?:\/\/\S+/gi;
const MULTI_SLASH_PATH_PATTERN = /(?:^|(?<=[\s(`"'[{=:,]))(?:~|\.{1,2})?(?:\/[\w.~-]+){2,}|(?:^|(?<=[\s(`"'[{=:,]))[\w.~-]+(?:\/[\w.~-]+){2,}/g;
const RELATIVE_SLASH_PATH_PATTERN = /(?:^|(?<=[\s(`"'[{=:,]))(?:\.{1,2}|~)\/[\w./~-]+/g;
const SINGLE_SLASH_FILE_PATTERN = new RegExp(
  `(?:^|(?<=[\\s(\`"'[{=:,]))[\\w.~-]+\\/[\\w.~-]+\\.(?:${FILE_EXTS})\\b`,
  'gi'
);
const BACKSLASH_PATH_PATTERN = /(?:^|(?<=[\s(`"'[{=:,]))(?:[a-zA-Z]:)?(?:\\[\w.~-]+){2,}|(?:^|(?<=[\s(`"'[{=:,]))[\w.~-]+(?:\\[\w.~-]+)+/g;

// Exclusion and temporal-deferral clauses stop at punctuation or contrast/transition conjunctions.
// Declarative bug-symptom phrases (e.g. "cannot authenticate", "doesn't load", "did not return")
// are intentionally excluded here so bug reports retain their domain keywords.
const EXPLICIT_EXCLUSION_PATTERN = /\b(?:do\s+not|don't|must\s+not|mustn't|should\s+not|shouldn't|never|avoid|skip|exclude|excluding|without|except|instead\s+of|rather\s+than)\b(?:(?!(?:\b(?:but|however|then)\b))[^.,;\n)\]])*/gi;
const DEFERRAL_CLAUSE_PATTERN = /\b(?:before|prior\s+to|ahead\s+of|until)\b(?:(?!(?:\b(?:but|however|then)\b))[^.,;\n)\]])*/gi;
const CLAUSE_LEADING_NO_PATTERN = /(?:^|(?<=[.,;([\n:—–])\s*)no\s+(?!longer\b|op\b)(?:(?!(?:\b(?:but|however|then)\b))[^.,;\n)\]])+/gi;
const CLAUSE_LEADING_NOT_PATTERN = /(?:^|(?<=[.,;([\n:—–])\s*)not\s+(?!found\b|defined\b|working\b|returning\b|loading\b|matching\b|null\b|empty\b|valid\b|authorized\b|authenticated\b)(?:(?!(?:\b(?:but|however|then)\b))[^.,;\n)\]])+/gi;

const phraseRegexCache = new Map<string, RegExp>();

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPhraseRegex(phrase: string): RegExp {
  const cached = phraseRegexCache.get(phrase);
  if (cached) return cached;

  const escaped = escapeRegex(phrase).replace(/\s+/g, '\\s+');
  const startBoundary = /^[a-z0-9_]/.test(phrase) ? '(?<![a-z0-9_])' : '(?:^|(?<=[\\s.,;:!?(\\[{"\'`]))';
  const endBoundary = /[a-z0-9_]$/.test(phrase) ? '(?![a-z0-9_])' : '(?=$|[\\s.,;:!?\\])}"\'`])';
  const regex = new RegExp(`${startBoundary}${escaped}${endBoundary}`, 'i');
  if (phraseRegexCache.size < 512) phraseRegexCache.set(phrase, regex);
  return regex;
}

export function stripFilePaths(prompt = ''): string {
  if (!prompt || typeof prompt !== 'string') return '';
  return prompt
    .replace(URL_PATTERN, ' ')
    .replace(MULTI_SLASH_PATH_PATTERN, ' ')
    .replace(RELATIVE_SLASH_PATH_PATTERN, ' ')
    .replace(SINGLE_SLASH_FILE_PATTERN, ' ')
    .replace(BACKSLASH_PATH_PATTERN, ' ');
}

export function stripExclusionClauses(text = ''): string {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(EXPLICIT_EXCLUSION_PATTERN, ' ')
    .replace(DEFERRAL_CLAUSE_PATTERN, ' ')
    .replace(CLAUSE_LEADING_NO_PATTERN, ' ')
    .replace(CLAUSE_LEADING_NOT_PATTERN, ' ');
}

export function sanitizePromptForRouting(prompt = ''): string {
  if (!prompt || typeof prompt !== 'string') return '';
  const withoutPaths = stripFilePaths(prompt);
  const withoutExclusions = stripExclusionClauses(withoutPaths).replace(/\s+/g, ' ').trim();
  const base = withoutExclusions || withoutPaths.replace(/\s+/g, ' ').trim();
  return base.toLowerCase();
}

export function hasWholePhrase(textLower: string | null | undefined, phrase: string | null | undefined): boolean {
  if (!textLower || !phrase) return false;
  return buildPhraseRegex(phrase.trim().toLowerCase()).test(textLower);
}

/**
 * Score one delegation keyword against sanitized lowercased prompt text.
 *
 * Exact phrase matches earn `tokens * 2`. Multi-word keywords where every token
 * appears as a whole word earn `tokens`. Partial token matches score `0` so a
 * generic verb like "generate" never triggers "generate 3d".
 */
export function calculateSingleKeywordScore(
  promptLower: string | null | undefined,
  kw: string | null | undefined
): number {
  const normalized = typeof kw === 'string' ? kw.trim().toLowerCase() : '';
  if (!promptLower || !normalized) return 0;

  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;

  if (hasWholePhrase(promptLower, normalized)) {
    return tokens.length * 2;
  }
  if (tokens.length === 1) return 0;

  for (const token of tokens) {
    if (!hasWholePhrase(promptLower, token)) return 0;
  }
  return tokens.length;
}

export function calculateAgentKeywordScore(
  promptLower: string | null | undefined,
  delegationKeywords: string | null | undefined
): number {
  if (!promptLower || !delegationKeywords) return 0;
  let score = 0;
  const seen = new Set<string>();
  for (const kwRaw of String(delegationKeywords).toLowerCase().split(',')) {
    const kw = kwRaw.trim().replace(/\s+/g, ' ');
    if (!kw || seen.has(kw)) continue;
    seen.add(kw);
    score += calculateSingleKeywordScore(promptLower, kw);
  }
  return score;
}

module.exports = {
  stripFilePaths,
  stripExclusionClauses,
  sanitizePromptForRouting,
  hasWholePhrase,
  calculateSingleKeywordScore,
  calculateAgentKeywordScore
};
