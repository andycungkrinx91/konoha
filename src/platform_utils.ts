/**
 * src/platform_utils.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { SafeSymlinkResult, CommandSpecObject, NormalizedCommand } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  IS_WIN,
  fileExists,
  fileExistsCached,
  clearFileStatCache,
  ensureDir,
  checkPortActive,
  killProcessOnPort,
  stripWinExtendedPrefix,
  normPath,
  normalizePath,
  safeSymlink,
  expandUser,
  uriToPath,
  detectPython,
  getUvCommand,
  getRtkCommand,
  isRtkInstalled,
  resolveRepoAsset,
  ensureUserBinInPath,
  isCommandAvailable,
  detectPythonOrDefault,
  normalizeCommand
} = kernel;
