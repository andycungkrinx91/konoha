/**
 * src/web/static_files.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const staticFilesExports: typeof AdaptersApi.http.web.staticFiles = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).http.web.staticFiles;

export = staticFilesExports;
