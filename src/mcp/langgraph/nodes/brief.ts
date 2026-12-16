'use strict';

import fs = require('fs');
import path = require('path');
import workflowCommon = require('../../workflow_common');
import budget = require('../budget');
import { swallow, slicePreservingHeadMiddleTail } from '@konoha/kernel';

/** Renders the brief as the executor-facing contract block. */
export function formatBriefBlock(brief: unknown): string {
  if (!brief || typeof brief !== 'object') return '';
  const b = brief as Record<string, unknown>;
  const objective = typeof b.objective === 'string' ? b.objective.trim() : '';
  const validation = typeof b.validation_criteria === 'string' ? b.validation_criteria.trim() : '';
  if (!objective && !validation) return '';
  return `Brief:\n- Objective: ${objective || 'not recorded'}\n- Validation: ${validation || 'not recorded'}`;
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

  const promptStr = typeof state.prompt === 'string' && state.prompt
    ? state.prompt
    : (typeof status.prompt === 'string' && status.prompt ? status.prompt : 'Execute engineering workflow according to plan.');

  const existingBrief = (status.brief && typeof status.brief === 'object') ? (status.brief as Record<string, unknown>) : null;
  const preserveApprovedBrief = Boolean(
    status.plan_approved === true
    && existingBrief
    && typeof existingBrief.objective === 'string'
    && existingBrief.objective.trim()
    && typeof existingBrief.plan_reference === 'string'
  );

  const brief: BriefObject = preserveApprovedBrief
    ? (existingBrief as unknown as BriefObject)
    : buildBriefObject({
        prompt: promptStr,
        plan: state.plan || status.plan || 'Standard implementation plan.',
        tokenBudget: state.tokenBudget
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
    phase: 'todo'
  };
  return budget.finalizeNodeResult(state, payload, 'node_todo', { source: brief });
}
