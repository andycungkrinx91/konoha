#!/usr/bin/env node
/**
 * src/migrate.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const migrateExports: typeof DomainApi.migrate = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).migrate;

export = migrateExports;
