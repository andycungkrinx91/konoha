/**
 * src/splash.ts — thin re-export delegating to `@konoha/cli`.
 */

import type * as CliAppApi from '@konoha/cli';
import { loadWorkspacePackage } from './workspace_pkg';

const splashExports: typeof CliAppApi.splash = loadWorkspacePackage<typeof CliAppApi>(
  '@konoha/cli',
  'apps/cli'
).splash;

export = splashExports;
