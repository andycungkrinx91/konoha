/**
 * Bounded discipline contract injected into every subagent dispatch.
 *
 * Distills Anti-Slop, ASD-STE100 deterministic language, and compact
 * i-have-adhd pacing rules into a constant, cache-friendly block that fits
 * inside the 8 KB prompt ceiling without overshooting it.
 */

import { formatRemediationProtocol } from './remediation_contract';

export const MAX_CONTRACT_BYTES = 2400;

export const ADHD_RULES: readonly string[] = Object.freeze([
  'Lead with next runnable action.',
  'Number single-action steps (Step X of Y).',
  'Cap lists at 5; drop tangents.',
  'State concrete time estimates and wins.',
  'End with one concrete next step.'
]);

export const STE100_RULES: readonly string[] = Object.freeze([
  'ASD-STE100: one word=one meaning; active voice; <=20w steps, <=25w statements.',
  'Cite verified tool output (path, line, exit code) or mark unverified; no hedging.',
  'Keep code, paths, commands, symbols, errors, URLs, and quotes verbatim.'
]);

export const ANTISLOP_RULES: readonly string[] = Object.freeze([
  'Evidence over claims: verify before reporting success.',
  'No stubs, placeholder handlers, empty catches, or swallowed errors.',
  'Surgical Bugfix Rule: Patch exact root-cause lines only; never rewrite whole files, rename public APIs, or refactor unrelated code unless asked.',
  'UI only: no stock grids/unmotivated gradients (never restricts 2D/3D art, SVG shading, or lighting).',
  'Real data, labels, focus, and semantic markup; no copied templates.',
  'Zero filler phrasing, hype copy, or emoji decoration.'
]);

export interface DisciplineContractOptions {
  includeAdhd?: boolean;
  includeAntislop?: boolean;
  includeSte100?: boolean;
  maxBytes?: number;
}

function capText(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const lines = text.split('\n');
  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line + '\n', 'utf8');
    if (size + lineBytes > maxBytes) break;
    kept.push(line);
    size += lineBytes;
  }
  return kept.join('\n');
}

/**
 * Build the invariant discipline block appended to every subagent prompt.
 *
 * Anti-slop and ASD-STE100 rules emit ahead of pacing rules because they gate
 * factual correctness under truncation.
 */
export function buildDisciplineContract({
  includeAdhd = true,
  includeAntislop = true,
  includeSte100 = true,
  maxBytes = MAX_CONTRACT_BYTES
}: DisciplineContractOptions = {}): string {
  const budget = typeof maxBytes === 'number' && Number.isFinite(maxBytes)
    ? Math.floor(maxBytes)
    : MAX_CONTRACT_BYTES;
  if (budget <= 0) return '';

  const remediation = formatRemediationProtocol();
  if (budget <= Buffer.byteLength(remediation, 'utf8')) return '';

  const parts: string[] = [remediation];

  if (includeAntislop) {
    parts.push('## Anti-Slop Mandate');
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
export const COMPACT_REMINDER =
  'Discipline: ASD-STE100 (active voice, <=25w, cite verified output or mark unverified, code/paths verbatim); ' +
  'no stubs/filler. Next action first, lists <=5, one closing step.';
