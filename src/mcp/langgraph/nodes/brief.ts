'use strict';

import fs = require('fs');
import path = require('path');
import workflowCommon = require('../../workflow_common');
import budget = require('../budget');
import { assertValidTaskLanguageContract, formatLanguageContractAnchor, swallow, slicePreservingHeadMiddleTail, type TaskLanguageContract } from '@konoha/kernel';
import { buildLanguageStateFields, enforceOrInitializeTaskLanguageContract } from '../../language_contract_boundary';

function _coerceApprovedBrief(existing: Record<string, unknown>): BriefObject {
  const rawAb = (existing.architecture_boundaries && typeof existing.architecture_boundaries === 'object')
    ? (existing.architecture_boundaries as Partial<BriefObject['architecture_boundaries']>)
    : {};
  const preservedLang = existing.language_contract
    ? { language_contract: existing.language_contract as TaskLanguageContract }
    : {};
  return {
    objective: String(existing.objective || ''),
    plan_reference: String(existing.plan_reference || ''),
    architecture_boundaries: {
      zero_slop: rawAb.zero_slop !== false,
      circuit_breaker_active: rawAb.circuit_breaker_active !== false,
      token_budget: typeof rawAb.token_budget === 'number' ? rawAb.token_budget : 8192,
      max_remediations: typeof rawAb.max_remediations === 'number' ? rawAb.max_remediations : 7
    },
    validation_criteria: typeof existing.validation_criteria === 'string'
      ? existing.validation_criteria
      : 'All tests pass with 0 errors and 0 warnings.',
    ...preservedLang,
    created_at: typeof existing.created_at === 'string' ? existing.created_at : new Date().toISOString()
  };
}

/** Renders the brief as the executor-facing contract block. */
export function formatBriefBlock(brief: unknown): string {
  if (!brief || typeof brief !== 'object') return '';
  const b = brief as Record<string, unknown>;
  const objective = typeof b.objective === 'string' ? b.objective.trim() : '';
  const validation = typeof b.validation_criteria === 'string' ? b.validation_criteria.trim() : '';
  let langLine = '';
  if (b.language_contract && typeof b.language_contract === 'object') {
    try {
      const valid = assertValidTaskLanguageContract(b.language_contract, undefined, 'formatBriefBlock');
      langLine = `\n- Language Contract: ${formatLanguageContractAnchor(valid)}`;
    } catch {
      if (typeof b.language_anchor === 'string' && b.language_anchor.trim()) {
        langLine = `\n- Language Contract: ${b.language_anchor.trim()}`;
      }
    }
  } else if (typeof b.language_anchor === 'string' && b.language_anchor.trim()) {
    langLine = `\n- Language Contract: ${b.language_anchor.trim()}`;
  }
  if (!objective && !validation && !langLine) return '';
  return `Brief:\n- Objective: ${objective || 'not recorded'}\n- Validation: ${validation || 'not recorded'}${langLine}`;
}

export interface BriefObject {
  objective: string;
  plan_reference: string;
  architecture_boundaries: {
    zero_slop: boolean;
    circuit_breaker_active: boolean;
    token_budget: number;
    max_remediations: number;
  };
  validation_criteria: string;
  language_contract?: TaskLanguageContract;
  created_at: string;
}

export interface BriefNodeState {
  taskDir?: string;
  status?: workflowCommon.WorkflowStatusRecord | Record<string, unknown>;
  plan?: unknown;
  prompt?: string;
  tokenBudget?: number;
  turnTokensUsed?: number;
  [key: string]: unknown;
}

export function buildBriefObject(params: {
  prompt?: string;
  plan?: unknown;
  tokenBudget?: number;
  languageContract?: TaskLanguageContract;
}): BriefObject {
  const planText = typeof params.plan === 'string'
    ? params.plan
    : JSON.stringify(params.plan || 'Standard implementation plan.');
  const objective = typeof params.prompt === 'string' && params.prompt.trim()
    ? params.prompt
    : 'Execute engineering workflow according to plan.';

  return {
    objective,
    plan_reference: slicePreservingHeadMiddleTail(planText, 300, { markerLabel: 'plan-ref' }),
    architecture_boundaries: {
      zero_slop: true,
      circuit_breaker_active: true,
      token_budget: params.tokenBudget || 8192,
      max_remediations: 7
    },
    validation_criteria: 'All tests pass with 0 errors and 0 warnings. Kage confidence >= 98%. Zero AI slop findings.',
    ...(params.languageContract ? { language_contract: params.languageContract } : {}),
    created_at: new Date().toISOString()
  };
}

function _persistBriefToSdlc(taskDir: string, status: Record<string, unknown>, brief: BriefObject): void {
  const rootId = (typeof status.task_id === 'string' && status.task_id) || (taskDir ? path.basename(taskDir) : '');
  if (!rootId) return;
  try {
    const sdlcManager = require('../../../workflow/kage-reviewer/sdlc_manager') as typeof import('../../../workflow/kage-reviewer/sdlc_manager');
    const existing = sdlcManager.getTask(rootId);
    if (existing) {
      const prevEv = existing.evidence && typeof existing.evidence === 'object' ? existing.evidence : {};
      sdlcManager.updateTask(rootId, { evidence: { ...prevEv, brief } });
    }
    if (taskDir) {
      const contractStore = require('../../../workflow/kage-reviewer/sdlc_contract_store') as typeof import('../../../workflow/kage-reviewer/sdlc_contract_store');
      contractStore.writeContractJsonlRecord(taskDir, {
        record_type: 'brief',
        stage: 'brief',
        task_id: rootId,
        brief
      });
    }
  } catch (err) {
    swallow(err, 'briefNode#persistToSdlc');
  }
}

export async function briefNode(state: BriefNodeState): Promise<Record<string, unknown>> {
  const taskDir = state.taskDir || '';
  const status: Record<string, unknown> = workflowCommon.resolveWorkflowNodeStatus(taskDir, state.status, {});
  const langCtx = enforceOrInitializeTaskLanguageContract({ status, state, contextLabel: 'briefNode', allowAutoInit: true });

  const promptStr = typeof status.original_prompt === 'string' && status.original_prompt
    ? status.original_prompt
    : (typeof state.prompt === 'string' && state.prompt
      ? state.prompt
      : (typeof status.prompt === 'string' && status.prompt ? status.prompt : 'Execute engineering workflow according to plan.'));

  const existingBrief = (status.brief && typeof status.brief === 'object') ? (status.brief as Record<string, unknown>) : null;
  if (existingBrief?.language_contract && langCtx && (existingBrief.language_contract as { contract_hash?: string }).contract_hash !== langCtx.contract.contract_hash) {
    throw new Error('[briefNode] brief.language_contract tamper/drift mismatch against locked contract');
  }
  const preserveApprovedBrief = Boolean(
    status.plan_approved === true
    && existingBrief
    && typeof existingBrief.objective === 'string'
    && existingBrief.objective.trim()
    && typeof existingBrief.plan_reference === 'string'
  );

  const brief: BriefObject = preserveApprovedBrief && existingBrief
    ? _coerceApprovedBrief(existingBrief)
    : buildBriefObject({
        prompt: promptStr,
        plan: state.plan || status.plan || 'Standard implementation plan.',
        tokenBudget: state.tokenBudget,
        languageContract: langCtx ? langCtx.contract : undefined
      });

  status.brief = brief;
  if (taskDir) {
    fs.mkdirSync(taskDir, { recursive: true });
    workflowCommon.saveWorkflowStatus(taskDir, status);
  }
  _persistBriefToSdlc(taskDir, status, brief);

  const payload = {
    status,
    brief,
    ...buildLanguageStateFields(langCtx),
    phase: 'todo'
  };
  return budget.finalizeNodeResult(state, payload, 'node_todo', { source: brief });
}
