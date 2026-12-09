export const ANCHOR_LINE_RE =
  /^(?:#{1,4}\s+|[-*]\s+|\d+\.\s+|>\s*\[!)|\b(?:MUST|NEVER|ALWAYS|CRITICAL|ERROR|TODO|CONFLICT|worktree|owned_files|decision|Constraint|Invariant|Requirement)\b/i;

export interface MiddleAnchorRange {
  start?: number;
  end?: number;
}

export interface SlicePreservingOptions {
  markerLabel?: string;
  midMarker?: string;
  tailMarker?: string;
}

function safeSliceEnd(text: string, end: number): number {
  const clamped = Math.max(0, Math.min(text.length, end));
  if (clamped <= 0 || clamped >= text.length) return clamped;
  const prev = text.charCodeAt(clamped - 1);
  const curr = text.charCodeAt(clamped);
  if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) return clamped - 1;
  return clamped;
}

function safeSliceStart(text: string, start: number): number {
  const clamped = Math.max(0, Math.min(text.length, start));
  if (clamped <= 0 || clamped >= text.length) return clamped;
  const prev = text.charCodeAt(clamped - 1);
  const curr = text.charCodeAt(clamped);
  if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) return clamped + 1;
  return clamped;
}

function safeSlice(text: string, start: number, end = text.length): string {
  const a = safeSliceStart(text, start);
  const b = safeSliceEnd(text, end);
  return b > a ? text.slice(a, b) : '';
}

function snapCutStart(text: string, idx: number): number {
  const nl = text.lastIndexOf('\n', idx);
  const dot = text.lastIndexOf('. ', idx);
  const best = Math.max(nl, dot >= 0 ? dot + 1 : -1);
  if (best >= Math.floor(idx * 0.55)) return safeSliceEnd(text, best);
  return safeSliceEnd(text, idx);
}

function snapCutEnd(text: string, idx: number): number {
  const nl = text.indexOf('\n', idx);
  const limit = idx + Math.min(80, Math.floor((text.length - idx) * 0.25));
  if (nl !== -1 && nl <= limit) return safeSliceStart(text, nl + 1);
  return safeSliceStart(text, idx);
}

export function extractKeyMiddleAnchors(
  text: unknown,
  maxChars = 600,
  range: MiddleAnchorRange = {}
): string {
  const src = typeof text === 'string' ? text : '';
  if (!src || maxChars <= 0) return '';
  const start = Math.max(
    0,
    typeof range.start === 'number' && Number.isFinite(range.start)
      ? range.start
      : Math.floor(src.length * 0.2)
  );
  const end = Math.min(
    src.length,
    typeof range.end === 'number' && Number.isFinite(range.end)
      ? range.end
      : Math.floor(src.length * 0.8)
  );
  if (end <= start) return '';

  const middleSlice = safeSlice(src, start, end);
  if (middleSlice.length <= maxChars) return middleSlice.trim();

  const lines = middleSlice
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const priority = lines.filter((l) => ANCHOR_LINE_RE.test(l));
  const pool = priority.length > 0 ? priority : lines;
  if (pool.length === 0) return safeSlice(middleSlice, 0, maxChars).trim();

  const picked: string[] = [];
  let used = 0;
  const targetCount = Math.min(pool.length, Math.max(3, Math.floor(maxChars / 60)));
  const step = pool.length / targetCount;
  const seen = new Set<number>();

  for (let i = 0; i < targetCount; i++) {
    const idx = Math.min(pool.length - 1, Math.floor(i * step));
    if (seen.has(idx)) continue;
    seen.add(idx);
    const raw = pool[idx];
    const lineBudget = Math.min(160, maxChars);
    const line = raw.length > lineBudget ? `${safeSlice(raw, 0, Math.max(1, lineBudget - 3))}...` : raw;
    const addLen = line.length + (picked.length > 0 ? 1 : 0);
    if (used + addLen > maxChars) break;
    picked.push(line);
    used += addLen;
  }

  if (picked.length === 0) {
    if (priority.length > 0 && maxChars >= 12) {
      return `${safeSlice(priority[0], 0, maxChars - 3)}...`;
    }
    return safeSlice(
      middleSlice,
      Math.floor((middleSlice.length - maxChars) / 2),
      Math.floor((middleSlice.length + maxChars) / 2)
    ).trim();
  }
  return picked.join('\n');
}

export function slicePreservingHeadMiddleTail(
  text: unknown,
  maxChars: number,
  options: SlicePreservingOptions = {}
): string {
  const s = typeof text === 'string' ? text : String(text || '');
  if (!Number.isFinite(maxChars) || maxChars <= 0) return '';
  if (s.length <= maxChars) return s;

  const label = options.markerLabel || 'compacted';
  const compactMarker = ` ...[${label}]... `;
  if (maxChars < 40) {
    if (maxChars <= 16) return safeSlice(s, 0, maxChars);
    const keep = maxChars - 3;
    return safeSlice(`${safeSlice(s, 0, keep).trimEnd()}...`, 0, maxChars);
  }
  if (maxChars < 120) {
    const marker = compactMarker.length + 12 <= maxChars ? compactMarker : ' ... ';
    const keep = Math.max(0, maxChars - marker.length);
    const headLen = Math.ceil(keep / 2);
    const tailLen = keep - headLen;
    return `${safeSlice(s, 0, headLen)}${marker}${safeSlice(s, s.length - tailLen)}`;
  }

  const midMarker = options.midMarker || `\n...[${label}:middle-anchor]...\n`;
  const tailMarker = options.tailMarker || `\n...[${label}:tail-anchor]...\n`;
  const markerCost = midMarker.length + tailMarker.length;
  const budget = maxChars - markerCost;
  if (budget <= 60) {
    const marker = compactMarker.length + 12 <= maxChars ? compactMarker : ' ... ';
    const keep = Math.max(0, maxChars - marker.length);
    const half = Math.floor(keep / 2);
    return `${safeSlice(s, 0, half)}${marker}${safeSlice(s, s.length - (keep - half))}`;
  }

  const headBudget = Math.floor(budget * 0.4);
  const midBudget = Math.floor(budget * 0.22);
  const tailBudget = budget - headBudget - midBudget;

  const headEnd = snapCutStart(s, headBudget);
  const tailStart = snapCutEnd(s, Math.max(headEnd, s.length - tailBudget));

  const headStr = safeSlice(s, 0, headEnd).trimEnd();
  const tailStr = safeSlice(s, tailStart).trimStart();
  const midRaw = extractKeyMiddleAnchors(s, midBudget, { start: headEnd, end: tailStart });
  const midStr =
    midRaw ||
    safeSlice(
      s,
      Math.floor((headEnd + tailStart - midBudget) / 2),
      Math.floor((headEnd + tailStart + midBudget) / 2)
    ).trim();

  if (!midStr) {
    return safeSlice(`${headStr}${tailMarker}${tailStr}`, 0, maxChars);
  }
  const combined = `${headStr}${midMarker}${midStr}${tailMarker}${tailStr}`;
  if (combined.length <= maxChars) return combined;

  const excess = combined.length - maxChars;
  const trimmedMidLen = Math.max(0, midStr.length - excess);
  const narrowed =
    trimmedMidLen > 24
      ? `${headStr}${midMarker}${safeSlice(midStr, 0, trimmedMidLen)}${tailMarker}${tailStr}`
      : `${safeSlice(headStr, 0, Math.max(0, maxChars - tailMarker.length - tailStr.length))}${tailMarker}${tailStr}`;
  return safeSlice(narrowed, 0, maxChars);
}

export function sliceBytesPreservingHeadMiddleTail(
  text: unknown,
  maxBytes: number,
  options: SlicePreservingOptions = {}
): string {
  const s = typeof text === 'string' ? text : String(text || '');
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return '';
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;

  let estChars = Math.min(s.length, maxBytes);
  let out = slicePreservingHeadMiddleTail(s, estChars, options);
  let over = Buffer.byteLength(out, 'utf8') - maxBytes;
  while (over > 0 && estChars > 1) {
    estChars = Math.max(1, estChars - Math.ceil(over / 2) - 1);
    out = slicePreservingHeadMiddleTail(s, estChars, options);
    over = Buffer.byteLength(out, 'utf8') - maxBytes;
  }
  while (Buffer.byteLength(out, 'utf8') > maxBytes && out.length > 0) {
    out = safeSlice(out, 0, out.length - 1);
  }
  return out;
}
