import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { spawnSync } from 'child_process';

export const AISLOP_PACKAGE = 'aislop@latest';

export function resolveUvxExecutablePath(): string {
  const isWin = process.platform === 'win32';
  const binName = isWin ? 'uvx.exe' : 'uvx';
  const home = os.homedir();

  const candidateDirs = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.cargo', 'bin'),
    isWin ? path.join(process.env.LOCALAPPDATA || '', 'Programs', 'uv') : '/usr/local/bin',
    '/usr/bin'
  ];
  for (const dir of candidateDirs) {
    if (!dir) continue;
    const full = path.join(dir, binName);
    if (fs.existsSync(full)) {
      try {
        const res = spawnSync(full, ['--version'], {
          encoding: 'utf-8',
          timeout: 2000,
          windowsHide: true,
          stdio: 'ignore'
        });
        if (res.status === 0) return full;
      } catch {
        /* intentional fallback */
      }
    }
  }

  try {
    const whichCmd = isWin ? 'where.exe' : 'which';
    const res = spawnSync(whichCmd, [binName], {
      encoding: 'utf-8',
      timeout: 2000,
      windowsHide: true
    });
    if (res.status === 0 && res.stdout) {
      const resolved = (res.stdout.trim().split(/\r?\n/)[0] || '').trim();
      if (resolved && fs.existsSync(resolved)) return resolved;
    }
  } catch {
    /* intentional fallback */
  }

  return isWin ? 'uvx.exe' : 'uvx';
}
