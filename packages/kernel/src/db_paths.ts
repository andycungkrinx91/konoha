/**
 * Pure DB path resolution and akatsuki-lab DB boundary check shared by
 * `@konoha/kernel` and `@konoha/domain` without circular package loading.
 */

'use strict';

import * as os from 'node:os';
import * as path from 'node:path';

const DEFAULT_LAB_DIR_NAME = 'akatsuki-lab';

export function getMainDbPath(): string {
  const override = process.env.KONOHA_DB_PATH;
  if (override && String(override).trim()) return path.resolve(override);
  return path.join(os.homedir(), '.konoha', 'konoha.db');
}

export function getLabDbDir(): string {
  const override = process.env.KONOHA_LAB_DB_ROOT;
  if (override && String(override).trim()) return path.resolve(override);
  return path.join(os.homedir(), '.konoha', DEFAULT_LAB_DIR_NAME);
}

/** True when p resolves strictly inside the lab DB root and is not the main DB. */
export function isLabDbPath(p: unknown): boolean {
  if (typeof p !== 'string' || !p.trim()) return false;
  const target = path.resolve(p);
  if (target === getMainDbPath()) return false;
  const root = getLabDbDir();
  const rel = path.relative(root, target);
  if (!rel) return false;
  if (rel === '..' || rel.startsWith(`..${path.sep}`)) return false;
  if (path.isAbsolute(rel)) return false;
  return true;
}
