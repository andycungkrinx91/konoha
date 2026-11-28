/**
 * src/web/ui_security_headers.ts — thin re-export delegating to `@konoha/adapters`.
 */

import type * as AdaptersApi from '@konoha/adapters';
import { loadWorkspacePackage } from '../workspace_pkg';

const securityHeadersExports: typeof AdaptersApi.http.web.uiSecurityHeaders = loadWorkspacePackage<typeof AdaptersApi>(
  '@konoha/adapters',
  'adapters'
).http.web.uiSecurityHeaders;

export = securityHeadersExports;
