/**
 * src/config_backup_manager.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  SUPPORTED_CLIENTS, backupAllDetectedClients, backupClientConfigs,
  backupConfigFile, computeSha256, detectFormat,
  ensureBackupBeforeModify, formatBackupSummaryLines, getBackupRoot,
  getBackupsRoot, getClientConfigMap, getHomeDir,
  getKonohaRoot, getOwnershipManifestPath, inferClientAndScope,
  listClientBackups, loadOwnershipManifest, recordOwnership,
  restoreFromBackupSnapshot, restoreLatestClientBackups, saveOwnershipManifest,
  stripJsonComments, validateFileSyntax, verifyBackupIntegrity
} = kernel.configBackupManager;
