/**
 * src/guardrail_exceptions.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

export type { GuardrailExceptionEntry, RecordGuardrailExceptionOptions } from '@konoha/kernel';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  AUDIT_RELATIVE_PATH, DEFAULT_EXCEPTION_TTL_MS, EXCEPTIONS_RELATIVE_PATH,
  GUARDRAIL_STATE_FILES, MAX_EXCEPTION_TTL_MS, MIN_JUSTIFICATION_CHARS,
  NON_ACCEPTABLE_CODES, appendGuardrailAudit, guardrailAuditPath,
  guardrailExceptionsPath, readGuardrailExceptions, recordGuardrailException,
  revokeGuardrailExceptions
} = kernel.guardrailExceptions;
