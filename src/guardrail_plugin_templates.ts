/**
 * src/guardrail_plugin_templates.ts — thin re-export delegating to `@konoha/kernel`.
 */

import type * as KernelApi from '@konoha/kernel';
import { loadWorkspacePackage } from './workspace_pkg';

const kernel = loadWorkspacePackage<typeof KernelApi>('@konoha/kernel', 'kernel');

export const {
  PLUGIN_GUARD_BRIDGE_TS, PLUGIN_HOOKS_JSON, PLUGIN_MANIFEST_JSON
} = kernel.guardrailPluginTemplates;
