/**
 * src/migrate_references.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const migrateReferencesExports: typeof DomainApi.migrateReferences = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).migrateReferences;

export = migrateReferencesExports;
