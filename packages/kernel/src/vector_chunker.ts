import * as crypto from 'crypto';

export interface ChunkAccumulatorOptions {
  maxChars: number;
  overlapChars: number;
}

interface ParagraphState {
  chunks: string[];
  currentSub: string;
}

export function splitLongBlock(block: string, maxLen: number, overlap: number): string[] {
  const safeMax = Math.max(1, Math.floor(maxLen));
  const safeOverlap = Math.max(0, Math.min(Math.floor(overlap), safeMax - 1));
  const pieces: string[] = [];
  let start = 0;
  while (start < block.length) {
    const end = start + safeMax;
    pieces.push(block.substring(start, end));
    if (end >= block.length) break;
    start = end - safeOverlap;
  }
  return pieces;
}

export function partitionSections(lines: string[]): string[] {
  const sections: string[] = [];
  let currentLines: string[] = [];
  const headingRegex = /^#{1,6}\s+/;
  let activeFence: string | null = null;

  for (const line of lines) {
    const fenceMatch = line.trimStart().match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!activeFence) activeFence = marker;
      else if (activeFence === marker) activeFence = null;
      currentLines.push(line);
      continue;
    }
    if (!activeFence && headingRegex.test(line) && currentLines.length > 0) {
      sections.push(currentLines.join('\n').trim());
      currentLines = [line];
    } else {
      currentLines.push(line);
    }
  }

  if (currentLines.length > 0) {
    sections.push(currentLines.join('\n').trim());
  }
  return sections;
}

function processParagraphChunk(
  pClean: string,
  state: ParagraphState,
  options: ChunkAccumulatorOptions
): void {
  const { maxChars, overlapChars } = options;
  if (pClean.length > maxChars) {
    if (state.currentSub) {
      state.chunks.push(state.currentSub);
      state.currentSub = '';
    }
    state.chunks.push(...splitLongBlock(pClean, maxChars, overlapChars));
    return;
  }
  if (state.currentSub.length + pClean.length + 2 <= maxChars) {
    state.currentSub = state.currentSub ? `${state.currentSub}\n\n${pClean}`.trim() : pClean;
    return;
  }
  if (state.currentSub) state.chunks.push(state.currentSub);
  state.currentSub = pClean;
}

export function accumulateParagraphs(
  paragraphs: string[],
  options: ChunkAccumulatorOptions
): string[] {
  const state: ParagraphState = { chunks: [], currentSub: '' };
  for (const p of paragraphs) {
    const pClean = p.trim();
    if (pClean) processParagraphChunk(pClean, state, options);
  }
  if (state.currentSub) state.chunks.push(state.currentSub);
  return state.chunks;
}

function appendHashedChunk(
  fc: string,
  seenHashes: Set<string>,
  dedupedChunks: Array<[number, string]>
): void {
  const norm = fc.split(/\s+/).join(' ');
  const h = crypto.createHash('sha256').update(norm, 'utf8').digest('hex');
  if (seenHashes.has(h)) return;
  seenHashes.add(h);
  dedupedChunks.push([dedupedChunks.length, fc]);
}

function deduplicateChunks(
  rawChunks: string[],
  maxChars: number,
  overlapChars: number
): Array<[number, string]> {
  const dedupedChunks: Array<[number, string]> = [];
  const seenHashes = new Set<string>();
  for (const chunk of rawChunks) {
    const cClean = chunk.trim();
    if (!cClean) continue;
    const finalChunks =
      cClean.length > maxChars ? splitLongBlock(cClean, maxChars, overlapChars) : [cClean];
    for (const fc of finalChunks) {
      appendHashedChunk(fc, seenHashes, dedupedChunks);
    }
  }
  return dedupedChunks;
}

const TOP_LEVEL_HEADING_RE = /^#\s+/;

function packSmallSections(sections: string[], maxChars: number): string[] {
  const packed: string[] = [];
  let buf = '';
  for (const raw of sections) {
    const sec = raw.trim();
    if (!sec) continue;
    if (sec.length > maxChars) {
      if (buf) {
        packed.push(buf);
        buf = '';
      }
      packed.push(sec);
      continue;
    }
    if (!buf) {
      buf = sec;
      continue;
    }
    const canPack =
      !TOP_LEVEL_HEADING_RE.test(buf) &&
      !TOP_LEVEL_HEADING_RE.test(sec) &&
      buf.length + sec.length + 2 <= maxChars;
    if (canPack) {
      buf = `${buf}\n\n${sec}`;
    } else {
      packed.push(buf);
      buf = sec;
    }
  }
  if (buf) packed.push(buf);
  return packed;
}

export function chunkDocument(
  content: string,
  maxChars = 2000,
  overlapChars = 100
): Array<[number, string]> {
  if (!content || !content.trim()) return [];

  const lines = content.split(/\r?\n/);
  const sections = packSmallSections(partitionSections(lines), maxChars);
  const rawChunks: string[] = [];

  for (const section of sections) {
    if (!section) continue;
    if (section.length <= maxChars) {
      rawChunks.push(section);
    } else {
      const paragraphs = section.split(/\n\s*\n/);
      rawChunks.push(...accumulateParagraphs(paragraphs, { maxChars, overlapChars }));
    }
  }

  return deduplicateChunks(rawChunks, maxChars, overlapChars);
}

export function reciprocalRankFusion(
  rankLists: string[][],
  k = 60
): Array<[string, number]> {
  const scores = new Map<string, number>();
  for (const rList of rankLists) {
    rList.forEach((key, rank) => {
      scores.set(key, (scores.get(key) || 0.0) + 1.0 / (k + rank + 1));
    });
  }
  return Array.from(scores.entries()).sort((a, b) => b[1] - a[1]);
}
