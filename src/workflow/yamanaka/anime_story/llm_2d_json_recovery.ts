/**
 * Incremental partial-JSON recovery for truncated multi-scene LLM 2D storyboard outputs.
 * Extracts intact leading metadata and every completed scene object before token cutoff.
 */

export interface RecoveredPartialJsonScenes {
  readonly title?: string;
  readonly artStyle?: string;
  readonly rawCharacters?: unknown;
  readonly rawScenes: unknown[];
}

function parseHeaderMetadata(prefix: string): { title?: string; artStyle?: string; rawCharacters?: unknown } {
  const braceIdx = prefix.indexOf('{');
  if (braceIdx >= 0) {
    try {
      const hdr = JSON.parse(`${prefix.slice(braceIdx).replace(/,\s*$/, '')}}`) as Record<string, unknown>;
      return {
        ...(hdr.characters !== undefined ? { rawCharacters: hdr.characters } : {}),
        ...(typeof hdr.title === 'string' && hdr.title.trim() ? { title: hdr.title.trim().slice(0, 90) } : {}),
        ...(typeof hdr.artStyle === 'string' && hdr.artStyle.trim() ? { artStyle: hdr.artStyle.trim().slice(0, 48) } : {})
      };
    } catch { /* fallback to field regex below */ }
  }
  const titleMatch = prefix.match(/"title"\s*:\s*"((?:\\.|[^"\\])*)"/i);
  const styleMatch = prefix.match(/"artStyle"\s*:\s*"((?:\\.|[^"\\])*)"/i);
  return {
    ...(titleMatch?.[1]?.trim() ? { title: titleMatch[1].trim().slice(0, 90) } : {}),
    ...(styleMatch?.[1]?.trim() ? { artStyle: styleMatch[1].trim().slice(0, 48) } : {})
  };
}

function parseCompletedSceneObject(slice: string): unknown | null {
  try {
    const item: unknown = JSON.parse(slice);
    return item && typeof item === 'object' ? item : null;
  } catch {
    return null;
  }
}

export function recoverPartialJsonScenes(cleanJson: string, maxScenes = 40): RecoveredPartialJsonScenes | null {
  const scenesKey = /"scenes"\s*:\s*\[/i.exec(cleanJson);
  if (!scenesKey) return null;
  const header = parseHeaderMetadata(cleanJson.slice(0, scenesKey.index));
  const rawScenes: unknown[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;

  for (let i = scenesKey.index + scenesKey[0].length; i < cleanJson.length && rawScenes.length < maxScenes; i += 1) {
    const ch = cleanJson[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') { inString = true; escaped = false; continue; }
    if (ch === '{') { if (depth === 0) objStart = i; depth += 1; continue; }
    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && objStart >= 0) {
        const parsed = parseCompletedSceneObject(cleanJson.slice(objStart, i + 1));
        if (parsed) rawScenes.push(parsed);
        objStart = -1;
      }
      continue;
    }
    if (ch === ']' && depth === 0) break;
  }

  return rawScenes.length > 0 ? { ...header, rawScenes } : null;
}
