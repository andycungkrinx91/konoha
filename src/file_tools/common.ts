/**
 * src/file_tools/common.ts — thin re-export delegating to `@konoha/domain/file_tools/common`.
 */

import type * as DomainCommonApi from '@konoha/domain/file_tools/common';
import { loadWorkspacePackage } from '../workspace_pkg';

const commonExports = loadWorkspacePackage<typeof DomainCommonApi>('@konoha/domain/file_tools/common', 'domain');

export const {
  SKIP_DIR_NAMES,
  SKIP_FILE_NAMES,
  TEXT_EXTENSIONS,
  TRUSTED_KONOHA_TASK_FILE_RE,
  assertNotSecretPath,
  assertWithinAllowed,
  buildMissingPathHint,
  buildNotDirectoryHint,
  isIdeInstallationDir,
  isProbablyText,
  isSecretFilePath,
  isTrustedKonohaTaskReadPath,
  norm,
  realpathOrSelf,
  resolvePath,
  stripWinPrefix,
  walkFiles
} = commonExports;
