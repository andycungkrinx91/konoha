/**
 * src/runtime_resolver.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { ParsedNodeVersion, NodeCandidateInfo, ResolveNodeOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  checkNodeCandidate, isNodeVersionCompatible, parseNodeVersion,
  resolveCompatibleNode, resolveCompatibleNodeEnv, writeNodeExecPathRecord,
  writePythonCmdRecord
} = kernel.runtimeResolver;
