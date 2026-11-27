/**
 * src/crypto_vault.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  getKeyFilePath,
  encryptSecret,
  decryptSecret,
  isEncrypted,
  maskSecret,
  getVaultKey,
  resetVaultKeyCache
} = kernel;
