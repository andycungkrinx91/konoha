/**
 * src/config_access.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { ApplyConfigEnvOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  CONFIG_DEFAULTS,
  DEFAULT_KEYS,
  SECRET_KEYS,
  ENV_ALIASES,
  ALLOWED_KEYS,
  loadBinLib,
  applyConfigEnv,
  getConfigValue,
  getConfig,
  readUserConfig,
  isEncryptedValue
} = kernel;
