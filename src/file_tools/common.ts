/**
 * src/file_tools/common.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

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
} = domain.fileToolsCommon;
