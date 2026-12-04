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
  'Lead with next runnable action, not context.',
  'Number single-action steps; restate Step X of Y.',
  'Cap visible lists at 5; suppress tangents.',
  'Give concrete time estimates; make wins visible.',
  'End with one concrete next step.'
]);

export const STE100_RULES: readonly string[] = Object.freeze([
  'ASD-STE100: one word = one meaning; active voice; <=20w steps / <=25w statements.',
  'Cite verified tool output (path, line, exit code) or mark unverified; ban hedging/filler.',
  'Keep code, paths, commands, symbols, errors, URLs, and user quotes verbatim.'
]);

export const ANTISLOP_RULES: readonly string[] = Object.freeze([
  'Evidence over claims: verify before reporting success.',
  'No placeholder handlers, empty catches, or TODO stubs.',
  'UI only: no default-framework look, uniform card grids, or unmotivated UI gradients (never restricts 2D/3D art, SVG shading, or lighting).',
  'Layout driven by real data, never filler.',
  'Handle failure paths; never swallow errors silently.',
  'No filler phrasing, "seamlessly leverage" copy, or emoji decoration.',
  'Real labels, focus states, semantic elements.',
  'Specific to purpose, never a copied template.'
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
export const COMPACT_REMINDER =
  'Discipline: ASD-STE100 (active voice, <=25w, cite verified tool output or mark unverified, code/paths verbatim); ' +
  'no stubs or filler. Lead with next action, cap lists at five, end with one step.';
