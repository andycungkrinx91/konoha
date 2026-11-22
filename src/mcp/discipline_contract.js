'use strict';

/**
 * Bounded discipline contract injected into every subagent dispatch.
 *
 * Distills Anti-Slop, ASD-STE100 deterministic language, and compact
 * i-have-adhd pacing rules into a constant, cache-friendly block that fits
 * inside the 8 KB prompt ceiling without overshooting it.
 */

const { formatRemediationProtocol } = require('./remediation_contract');

const MAX_CONTRACT_BYTES = 2400;

const ADHD_RULES = [
  'Lead with next runnable action, not context.',
  'Number single-action steps; restate Step X of Y.',
  'Cap visible lists at 5; suppress tangents.',
  'Give concrete time estimates; make wins visible.',
  'End with one concrete next step.'
];

const STE100_RULES = [
  'ASD-STE100: one word = one meaning; active voice; <=20w steps / <=25w statements.',
  'Cite verified tool output (path, line, exit code) or mark unverified; ban hedging/filler.',
  'Keep code, paths, commands, symbols, errors, URLs, and user quotes verbatim.'
];

const ANTISLOP_RULES = [
  'Evidence over claims: verify before reporting success.',
  'No placeholder handlers, empty catches, or TODO stubs.',
  'No default-framework look, uniform card grids, or gradients.',
  'Layout driven by real data, never filler.',
  'Handle failure paths; never swallow errors silently.',
  'No filler phrasing, "seamlessly leverage" copy, or emoji decoration.',
  'Real labels, focus states, semantic elements.',
  'Specific to purpose, never a copied template.'
];

/**
 * Build the invariant discipline block appended to every subagent prompt.
 *
 * Anti-slop and ASD-STE100 rules emit ahead of pacing rules because they gate
 * factual correctness under truncation.
 *
 * @param {{ includeAdhd?: boolean, includeAntislop?: boolean, includeSte100?: boolean, maxBytes?: number }} options
 * @returns {string} Contract text, or an empty string when it cannot fit.
 */
function buildDisciplineContract({
  includeAdhd = true,
  includeAntislop = true,
  includeSte100 = true,
  maxBytes = MAX_CONTRACT_BYTES
} = {}) {
  const budget = Number.isFinite(maxBytes) ? Math.floor(maxBytes) : MAX_CONTRACT_BYTES;
  if (budget <= 0) return '';

  const remediation = formatRemediationProtocol();
  if (budget <= Buffer.byteLength(remediation, 'utf8')) return '';

  const parts = [remediation];

  if (includeAntislop) {
    parts.push('## Anti-Slop Mandate (every response and artifact)');
    parts.push(ANTISLOP_RULES.map((r) => `- ${r}`).join('\n'));
  }

  if (includeSte100) {
    parts.push('## ASD-STE100 Deterministic Language');
    parts.push(STE100_RULES.map((r) => `- ${r}`).join('\n'));
  }

  if (includeAdhd) {
    parts.push('## i-have-adhd Output Shaping');
    parts.push(ADHD_RULES.map((r) => `- ${r}`).join('\n'));
  }

  const text = parts.join('\n');
  if (Buffer.byteLength(text, 'utf8') <= budget) return text;
  return capText(text, budget);
}

/**
 * Compact one-line fallback used when the full contract will not fit.
 */
const COMPACT_REMINDER =
  'Discipline: ASD-STE100 (active voice, <=25w, cite verified tool output or mark unverified, code/paths verbatim); ' +
  'no stubs or filler. Lead with next action, cap lists at five, end with one step.';

function capText(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const lines = text.split('\n');
  const kept = [];
  let size = 0;
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line + '\n', 'utf8');
    if (size + lineBytes > maxBytes) break;
    kept.push(line);
    size += lineBytes;
  }
  return kept.join('\n');
}

module.exports = {
  MAX_CONTRACT_BYTES,
  COMPACT_REMINDER,
  ADHD_RULES,
  STE100_RULES,
  ANTISLOP_RULES,
  buildDisciplineContract
};
