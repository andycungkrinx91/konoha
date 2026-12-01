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
  isLegacyV1,
  maskSecret,
  getVaultKey,
  resetVaultKeyCache
} = kernel;
