/**
 * src/cyber_pack.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const cyberPackExports: typeof DomainApi.cyberPack = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).cyberPack;

export = cyberPackExports;
