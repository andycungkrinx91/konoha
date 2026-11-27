import * as fs from 'fs';
import * as path from 'path';

/** Normalises a caller's colour to a bare 6-digit uppercase hex, dropping a leading `#` and an `ff` alpha byte. */
export function cleanHexColor(c: unknown): string {
  if (!c) return '000000';
  let s = String(c).trim();
  if (s.startsWith('#')) s = s.slice(1);
  if (s.length === 8 && s.toLowerCase().startsWith('ff')) s = s.slice(2);
  return s.toUpperCase();
}

/** Resolves the output path and creates its directory, so a writer never fails on a missing parent. */
export function resolveDynamicOutputPath(
  targetPath: string | null | undefined,
  defaultFilename: string
): string {
  const resolved = path.resolve(
    targetPath || path.join(process.cwd(), 'output', defaultFilename)
  );
  const dir = path.dirname(resolved);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return resolved;
}
