/**
 * src/config_merger.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { ConfigMergeOptions, TomlSectionEntry, TomlSectionsInput, LineDiffHunk, LineDiffResult, TargetedPatchResult } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  KONOHA_END_TAG, KONOHA_START_TAG, applyTargetedTextPatch,
  computeLineDiffPatch, mergeJsonConfigAppendOnly, mergeJsonConfigFile,
  mergeObjectAppendOnly, mergePlainTextAppendOnly, mergeTextManagedBlock,
  mergeTomlConfigAppendOnly, mergeTomlConfigFile, mergeTomlSectionsAppendOnly,
  mergeXmlConfigAppendOnly, mergeXmlConfigFile, mergeYamlConfigAppendOnly,
  mergeYamlConfigFile, removeKonohaOwnedEntries
} = kernel.configMerger;
