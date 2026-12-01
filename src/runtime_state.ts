/**
 * src/runtime_state.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  AGENTS_DIR, CLAUDE_DIR, CURSOR_DIR,
  GEMINI_DIR, HOME, KONOHA_DIR,
  getActiveClient, getActiveSessionId, getWorkspaceRoot,
  isIdeInstallationDir, isPathVisible, konohaTmp,
  normCase, setActiveClient, setActiveSessionId,
  setWorkspaceRoot, uriToPath
} = kernel.runtimeState;
