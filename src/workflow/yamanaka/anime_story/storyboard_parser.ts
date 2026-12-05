/**
 * Deterministic structured storyboard parser for Pandoc simple/multiline tables,
 * GFM Markdown pipe tables, and numbered scene scripts (Indonesian and English).
 */

export interface StoryboardMetadata {
  readonly title?: string;
  readonly durationSeconds?: number;
  readonly visualStyle?: string;
  readonly tone?: string;
}

export interface ParsedStoryboardScene {
  readonly index: number;
  readonly title: string;
  readonly visualAction: string;
  readonly narration: string;
  readonly shotDirection: string;
  readonly rawText: string;
}

export interface ParsedStoryboard {
  readonly metadata: StoryboardMetadata;
  readonly scenes: readonly ParsedStoryboardScene[];
}

type ColumnRole = 'scene' | 'visual' | 'narration' | 'shot_direction';

function cleanMarkdownText(raw: string): string {
  return String(raw || '')
    .replace(/\\([.*_\-#>|])/g, '$1')
    .replace(/\s*---\s*/g, ' — ')
    .replace(/\s*--\s*/g, ' - ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanNarrationText(raw: string): string {
  const normalized = cleanMarkdownText(raw);
  return normalized.replace(/^["'“”]+|["'“”]+$/g, '').trim();
}

function classifyColumnHeader(header: string): ColumnRole | null {
  const lower = cleanMarkdownText(header).toLowerCase();
  if (!lower) return null;
  if (/\b(arahan|camera|kamera|angle|framing|movement|transisi|shot\s+direction)\b/i.test(lower)) {
    return 'shot_direction';
  }
  if (/\b(narasi|voice[\s-]*over|\bvo\b|dialog|dialogue|subtitle|script|ucapan)\b/i.test(lower)) {
    return 'narration';
  }
  if (/\b(visual|aksi|action|deskripsi|description|gambar|setting)\b/i.test(lower)) {
    return 'visual';
  }
  if (/\b(scene|adegan|shot|no\.?|babak|part)\b/i.test(lower)) {
    return 'scene';
  }
  return null;
}

function parseDurationField(raw: string): number | undefined {
  const range = raw.match(/(\d{1,3})\s*[-–—]+\s*(\d{1,3})\s*(?:detik|s|sec|secs|second|seconds)?/i);
  if (range) {
    const hi = Math.max(Number(range[1]), Number(range[2]));
    return hi >= 4 ? Math.min(180, hi) : undefined;
  }
  const single = raw.match(/(\d{1,3})\s*(?:detik|s|sec|secs|second|seconds)?/i);
  return single && Number(single[1]) >= 4 ? Math.min(180, Number(single[1])) : undefined;
}

export function extractStoryboardMetadata(prompt: string): StoryboardMetadata {
  const lines = String(prompt || '').split(/\r?\n/);
  let title: string | undefined;
  let durationSeconds: number | undefined;
  let visualStyle: string | undefined;
  let tone: string | undefined;

  for (const line of lines) {
    const cleanLine = cleanMarkdownText(line.replace(/\\$/g, ''));
    const h1 = !title ? cleanLine.match(/^#\s+(?:Storyboard\s*(?:Konten)?\s*[:\-—]\s*)?(.+)$/i) : null;
    if (h1 && h1[1].trim()) title = h1[1].trim().slice(0, 90);

    const durMatch = cleanLine.match(/^(?:Durasi|Duration|Length)\s*:\s*(.+)$/i);
    if (durMatch) {
      const parsed = parseDurationField(durMatch[1]);
      if (parsed !== undefined) durationSeconds = parsed;
    }
    const styleMatch = cleanLine.match(/^(?:Gaya\s+visual|Visual\s+style|Art\s+style|Style)\s*:\s*(.+)$/i);
    if (styleMatch && styleMatch[1].trim()) visualStyle = styleMatch[1].trim();
    const toneMatch = cleanLine.match(/^(?:Tone|Mood|Suasana|Nuansa)\s*:\s*(.+)$/i);
    if (toneMatch && toneMatch[1].trim()) tone = toneMatch[1].trim();
  }

  return {
    ...(title ? { title } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(visualStyle ? { visualStyle } : {}),
    ...(tone ? { tone } : {}),
  };
}

interface ColSlice {
  readonly start: number;
  readonly end: number;
  role: ColumnRole;
}

function findPandocColumnRanges(separatorLine: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const re = /-+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(separatorLine)) !== null) {
    ranges.push({ start: m.index, end: m.index + m[0].length });
  }
  if (ranges.length >= 2) {
    const firstStart = ranges[0].start;
    return ranges.map((r, idx) => ({
      start: idx === 0 ? 0 : Math.max(0, r.start - 1),
      end: idx === ranges.length - 1 ? Infinity : Math.max(firstStart, ranges[idx + 1].start - 1),
    }));
  }
  return [];
}

function assignColumnRoles(headerLines: readonly string[], ranges: ReadonlyArray<{ start: number; end: number }>): ColSlice[] {
  const cols: ColSlice[] = ranges.map((range, idx) => {
    const headerText = headerLines.map((ln) => ln.slice(range.start, range.end)).join(' ');
    const role = classifyColumnHeader(headerText)
      || (idx === 0 ? 'scene' : idx === 1 ? 'visual' : idx === 2 ? 'narration' : 'shot_direction');
    return { ...range, role };
  });
  return cols;
}

function buildSceneFromColumns(index: number, buffers: Record<ColumnRole, string[]>): ParsedStoryboardScene {
  const rawTitle = cleanMarkdownText(buffers.scene.join(' '));
  const title = rawTitle.replace(/^\d+\s*[.):\-—]\s*/, '').trim() || `Scene ${index + 1}`;
  const visualAction = cleanMarkdownText(buffers.visual.join(' '));
  const narration = cleanNarrationText(buffers.narration.join(' '));
  const shotDirection = cleanMarkdownText(buffers.shot_direction.join(' '));
  const rawText = [title, visualAction, narration, shotDirection].filter(Boolean).join(' | ');
  return { index, title, visualAction, narration, shotDirection, rawText };
}

function parsePandocTableScenes(lines: readonly string[]): ParsedStoryboardScene[] {
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    if (!/^\s*-{3,}(?:\s+-{3,})+\s*$/.test(ln)) continue;
    const rawRanges = findPandocColumnRanges(ln);
    if (rawRanges.length < 2) continue;

    let headerStart = i - 1;
    while (headerStart >= 0 && lines[headerStart].trim() && !/^\s*-{10,}\s*$/.test(lines[headerStart])) {
      headerStart -= 1;
    }
    const headerLines = lines.slice(headerStart + 1, i);
    const cols = assignColumnRoles(headerLines, rawRanges);

    const scenes: ParsedStoryboardScene[] = [];
    let current: Record<ColumnRole, string[]> | null = null;
    const flush = (): void => {
      if (!current) return;
      if (current.scene.length > 0 || current.visual.length > 0 || current.narration.length > 0) {
        scenes.push(buildSceneFromColumns(scenes.length, current));
      }
      current = null;
    };

    let sawBlank = false;
    for (let j = i + 1; j < lines.length; j += 1) {
      const bodyLine = lines[j];
      if (/^\s*-{10,}\s*$/.test(bodyLine)) {
        flush();
        break;
      }
      if (!bodyLine.trim()) {
        sawBlank = true;
        continue;
      }
      if (/^#{1,6}\s+/.test(bodyLine.trim())) {
        flush();
        break;
      }

      const sceneCell = bodyLine.slice(cols[0].start, cols[0].end).trim();
      const startsNewRow = /^\d+\s*(?:\\?\.)/.test(sceneCell) || (sawBlank && sceneCell.length > 0);
      if (startsNewRow || !current) {
        flush();
        current = { scene: [], visual: [], narration: [], shot_direction: [] };
      }
      sawBlank = false;

      for (const col of cols) {
        const piece = bodyLine.slice(col.start, col.end).trim();
        if (piece) current[col.role].push(piece);
      }
    }
    flush();
    if (scenes.length >= 2) return scenes;
  }
  return [];
}

function splitPipeCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function parsePipeTableScenes(lines: readonly string[]): ParsedStoryboardScene[] {
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!lines[i].includes('|') || !/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+/.test(lines[i + 1])) continue;
    const headers = splitPipeCells(lines[i]);
    if (headers.length < 2) continue;
    const roles: ColumnRole[] = headers.map((h, idx) =>
      classifyColumnHeader(h) || (idx === 0 ? 'scene' : idx === 1 ? 'visual' : idx === 2 ? 'narration' : 'shot_direction')
    );

    const scenes: ParsedStoryboardScene[] = [];
    for (let j = i + 2; j < lines.length; j += 1) {
      const ln = lines[j];
      if (!ln.includes('|') || !ln.trim()) break;
      const cells = splitPipeCells(ln);
      const buffers: Record<ColumnRole, string[]> = { scene: [], visual: [], narration: [], shot_direction: [] };
      roles.forEach((role, colIdx) => {
        if (cells[colIdx]) buffers[role].push(cells[colIdx]);
      });
      if (buffers.scene.length > 0 || buffers.visual.length > 0 || buffers.narration.length > 0) {
        scenes.push(buildSceneFromColumns(scenes.length, buffers));
      }
    }
    if (scenes.length >= 2) return scenes;
  }
  return [];
}

function parseNumberedBlockScenes(lines: readonly string[]): ParsedStoryboardScene[] {
  const blocks: Array<{ title: string; body: string[] }> = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const sceneHeading = line.match(/^(?:#{1,4}\s*)?(?:Scene|Adegan|Shot)\s*\d+\s*[:\-.—]+\s*(.+)$/i)
      || line.match(/^\d+\s*\\?\.\s+\*{0,2}(.+?)\*{0,2}$/);
    if (sceneHeading) {
      blocks.push({ title: cleanMarkdownText(sceneHeading[1]), body: [] });
    } else if (blocks.length > 0 && !/^##\s+/.test(line)) {
      blocks[blocks.length - 1].body.push(line);
    } else if (/^##\s+/.test(line) && blocks.length > 0) {
      break;
    }
  }
  if (blocks.length < 2) return [];

  return blocks.slice(0, 60).map((blk, idx) => {
    let visualAction = '';
    let narration = '';
    let shotDirection = '';
    const extraVisual: string[] = [];

    for (const ln of blk.body) {
      const cleaned = cleanMarkdownText(ln);
      const visM = cleaned.match(/^(?:Visual(?:\s+dan\s+Aksi)?|Aksi|Action|Description)\s*:\s*(.+)$/i);
      const narM = cleaned.match(/^(?:Narasi|Voice[\s-]*over|VO|Dialogue|Dialog)\s*:\s*(.+)$/i);
      const shotM = cleaned.match(/^(?:Arahan\s+Shot|Shot|Camera|Kamera|Angle)\s*:\s*(.+)$/i);
      if (visM) visualAction = visM[1].trim();
      else if (narM) narration = cleanNarrationText(narM[1]);
      else if (shotM) shotDirection = shotM[1].trim();
      else extraVisual.push(cleaned);
    }

    if (!visualAction) {
      visualAction = extraVisual.join(' ') || blk.title;
    }
    return {
      index: idx,
      title: blk.title || `Scene ${idx + 1}`,
      visualAction,
      narration,
      shotDirection,
      rawText: [blk.title, visualAction, narration, shotDirection].filter(Boolean).join(' | '),
    };
  });
}

/** Parse structured multi-scene storyboards (Pandoc grid tables, GFM pipe tables, or numbered scene blocks). */
export function parseStructuredStoryboard(prompt: string): ParsedStoryboard | null {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) return null;
  const metadata = extractStoryboardMetadata(cleanPrompt);
  const lines = cleanPrompt.split(/\r?\n/);

  const tableScenes = parsePandocTableScenes(lines);
  if (tableScenes.length >= 2) {
    return { metadata, scenes: tableScenes.slice(0, 60) };
  }
  const pipeScenes = parsePipeTableScenes(lines);
  if (pipeScenes.length >= 2) {
    return { metadata, scenes: pipeScenes.slice(0, 60) };
  }
  const blockScenes = parseNumberedBlockScenes(lines);
  if (blockScenes.length >= 2) {
    return { metadata, scenes: blockScenes.slice(0, 60) };
  }
  return null;
}

export function hasStructuredStoryboard(prompt: string): boolean {
  const parsed = parseStructuredStoryboard(prompt);
  return Boolean(parsed && parsed.scenes.length >= 2);
}
