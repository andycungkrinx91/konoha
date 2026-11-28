/**
 * src/persona_memory_projects.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from './workspace_pkg';

const personaMemoryProjectsExports: typeof DomainApi.personaMemoryProjects = loadWorkspacePackage<typeof DomainApi>(
  '@konoha/domain',
  'domain'
).personaMemoryProjects;

export = personaMemoryProjectsExports;
