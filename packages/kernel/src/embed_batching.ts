import * as crypto from 'node:crypto';

export const EMBED_CHARS_PER_TOKEN = 4;

export function normalizeForEmbedding(text: unknown): string {
  return String(text || '').trim().replace(/\s+/g, ' ');
}

export function hashNormalizedText(normText: string): string {
  return crypto.createHash('sha256').update(normText, 'utf8').digest('hex');
}

export function makeEmbedCacheKey(textHash: string, modelRepo: string): string {
  return `${modelRepo}:${textHash}`;
}

export function planEmbedBatches<T extends { norm: string }>(
  ordered: T[],
  maxItems: number,
  maxLength: number
): T[][] {
  const toTokens = (chars: number): number =>
    Math.min(Math.max(Math.ceil(chars / EMBED_CHARS_PER_TOKEN), 1), maxLength);
  const widthClass = (tokens: number): number => 2 ** Math.ceil(Math.log2(Math.max(tokens, 1)));

  const batches: T[][] = [];
  let current: T[] = [];
  let currentClass = 1;

  for (const miss of ordered) {
    const cls = widthClass(toTokens(miss.norm.length));
    if (current.length > 0 && (cls > currentClass || current.length >= maxItems)) {
      batches.push(current);
      current = [];
    }
    if (current.length === 0) currentClass = cls;
    current.push(miss);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
