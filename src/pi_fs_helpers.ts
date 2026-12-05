import * as fs from 'fs';

export function fileExists(p: fs.PathLike): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

export function readJsonSafe(filePath: fs.PathOrFileDescriptor): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

export function ensureDirSafe(dir: fs.PathLike): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* best effort */
  }
}
