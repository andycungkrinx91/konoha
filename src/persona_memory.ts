/**
 * src/persona_memory.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const personaMemoryExports: typeof DomainApi.personaMemory = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).personaMemory;

export = personaMemoryExports;
