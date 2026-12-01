/**
 * src/session_token.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  TOKEN_FILE_NAME, getTokenFilePath, readPersistedTokenAgeMs,
  readSessionToken
} = kernel.sessionToken;

export const generateSessionToken: () => string = kernel.sessionToken.generateSessionToken;
export const persistSessionToken: (token: string) => boolean = kernel.sessionToken.persistSessionToken;
