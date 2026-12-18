'use strict';

import fs = require('fs');
import path = require('path');
import workflowCommon = require('../../workflow_common');
import circuitBreaker = require('@konoha/kernel');
import sdlcManager = require('../../../workflow/kage-reviewer/sdlc_manager');
import budget = require('../budget');
import todoSyncMod = require('../../todo_walkthrough_sync');

export interface RemediateNodeState {
  taskDir?: string;
  status?: workflowCommon.WorkflowStatusRecord | Record<string, unknown>;
  threadId?: string | null;
  client?: string;
  turnTokensUsed?: number;
  tokenBudget?: number;
  [key: string]: unknown;
}

export interface RemediateNodeConfig {
  configurable?: {
    thread_id?: string;
  };
}

/**
 * Clear stale failed security/slop gate caches so a remediated execution cycle
 * always re-scans the updated workspace instead of short-circuiting on cycle-0 failures.
 */
export function clearFailedGateCacheOnRemediate(status: Record<string, unknown>, taskDir = ''): void {
  const staleReview = status.akatsuki_review as { gate_decision?: unknown } | undefined;
  const staleGate = (status.akatsuki_gate || status.akatsuki_final_gate) as { passed?: unknown } | undefined;
  if ((staleReview && staleReview.gate_decision !== 'passed') || (staleGate && staleGate.passed !== true)) {
    delete status.akatsuki_review;
    delete status.akatsuki_gate;
    delete status.akatsuki_final_gate;
    delete status.blue_mode_before_kage_verified;
    if (taskDir) {
      const reviewArtifact = path.join(taskDir, 'akatsuki_review.json');
      if (fs.existsSync(reviewArtifact)) fs.unlinkSync(reviewArtifact);
    }
  }
  if (status.ai_slop_clean === false) {
    delete status.aislop_gate;
    delete status.ai_slop_clean;
    delete status.ai_slop_findings;
    delete status.ai_slop_error;
  }
}

export async function remediateNode(
  state: RemediateNodeState,
  config?: RemediateNodeConfig
): Promise<Record<string, unknown>> {
  const taskDir = state.taskDir || '';
  if (taskDir) fs.mkdirSync(taskDir, { recursive: true });
  const status: Record<string, unknown> = workflowCommon.loadWorkflowStatus(taskDir) || state.status || {};
  const { buildLanguageStateFields, enforceOrInitializeTaskLanguageContract } = require('../../language_contract_boundary') as typeof import('../../language_contract_boundary');
  const langFields = buildLanguageStateFields(enforceOrInitializeTaskLanguageContract({ status, state, contextLabel: 'remediateNode', allowAutoInit: true }));
  const statusTaskId = typeof status.task_id === 'string' ? status.task_id : '';
  const rootId = statusTaskId || path.basename(taskDir) || process.env.KONOHA_TASK_ID || state.threadId || '';
  const threadId = state.threadId || config?.configurable?.thread_id || '';
  const breakerKey = threadId ? `workflow:${threadId}` : 'workflow';
  const breaker = circuitBreaker.globalCircuitRegistry.getOrCreate(breakerKey);

  const prevCycles = typeof status.slop_cycles === 'number' ? status.slop_cycles : 0;
  const currentCycles = prevCycles + 1;
  status.slop_cycles = currentCycles;

  const breakerStatus = breaker.getStatus();
  const maxCyclesExceeded = currentCycles >= 7;
  const circuitTripped = breakerStatus.state === 'OPEN' || maxCyclesExceeded;

  if (circuitTripped) {
    status.circuit_broken = true;
    status.phase = 'error';
    status.gateVerdict = 'circuit_open';
    if (taskDir) workflowCommon.saveWorkflowStatus(taskDir, status);
    if (rootId) {
      try {
        if (sdlcManager.getTask(rootId)) {
          sdlcManager.updateTask(rootId, {
            status: 'circuit_open',
            remediation_count: currentCycles,
            slop_cycles: currentCycles,
            evidence: {
              circuit_breaker_tripped: true,
              breaker_state: breakerStatus.state,
              remediation_cycles: currentCycles
            }
          });
        }
      } catch (err) {
        circuitBreaker.swallow(err, 'langgraph:remediate:circuitOpenUpdate');
      }
    }

    const payload = {
      status,
      ...langFields,
      phase: 'error',
      circuitOpen: true,
      circuitState: 'OPEN',
      remediationCount: currentCycles,
      error: `Circuit breaker tripped: remediation cycle limit (7) or failure threshold reached (cycles=${currentCycles}, state=${breakerStatus.state}).`
    };
    return budget.finalizeNodeResult(state, payload, 'node_error', {
      source: { circuitTripped, currentCycles }
    });
  }

  status.phase = 'execute';
  clearFailedGateCacheOnRemediate(status, taskDir);
  let pendingAgent = '';
  let resetCount = 0;
  if (Array.isArray(status.tasks)) {
    for (const rawTask of status.tasks) {
      const t = rawTask as { status?: string; needs_remediation?: unknown; agent?: string };
      if (t.status !== 'completed' || t.needs_remediation) {
        t.status = 'pending';
        resetCount++;
        if (!pendingAgent && typeof t.agent === 'string' && t.agent.trim()) pendingAgent = t.agent.trim();
      }
    }
  }
  const fallbackAgent = typeof status.selected_agent === 'string' && status.selected_agent !== 'sannin'
    ? status.selected_agent
    : (typeof status.assigned_agent === 'string' && status.assigned_agent !== 'sannin' ? status.assigned_agent : 'anbu');
  if (resetCount === 0) {
    const tasksList = Array.isArray(status.tasks) ? status.tasks : [];
    const reasonParts: string[] = [];
    if (typeof status.remediation_reason === 'string' && status.remediation_reason.trim()) {
      reasonParts.push(status.remediation_reason.trim());
    }
    if (typeof status.remediation_feedback === 'string' && status.remediation_feedback.trim()) {
      reasonParts.push(status.remediation_feedback.trim());
    }
    if (typeof status.ai_slop_findings === 'number' && status.ai_slop_findings > 0) {
      reasonParts.push(`ai_slop_findings=${status.ai_slop_findings}`);
    }
    if (typeof status.ai_slop_error === 'string' && status.ai_slop_error.trim()) {
      reasonParts.push(status.ai_slop_error.trim());
    }
    const advisorRev = status.advisor_review as { violations?: Array<{ detail?: string; type?: string }> } | undefined;
    if (advisorRev && Array.isArray(advisorRev.violations) && advisorRev.violations.length > 0) {
      const vText = advisorRev.violations
        .slice(0, 3)
        .map((v) => String(v?.detail || v?.type || '').trim())
        .filter(Boolean)
        .join('; ');
      if (vText) reasonParts.push(vText);
    }
    const summaryReason = reasonParts.filter(Boolean).join(' | ') || 'review gate requirements not yet satisfied';
    tasksList.push({
      id: `remediation_${currentCycles}`,
      agent: fallbackAgent,
      task: `Remediate review gate findings (cycle ${currentCycles}): ${summaryReason}`,
      status: 'pending',
      priority: 'high'
    });
    status.tasks = tasksList;
    pendingAgent = fallbackAgent;
  }
  status.assigned_agent = pendingAgent || fallbackAgent;
  const clientStr = state.client || (typeof status.client === 'string' ? status.client : '');
  const todoSync = todoSyncMod.syncTodoAndWalkthrough(status, { client: clientStr, taskDir });
  if (taskDir) workflowCommon.saveWorkflowStatus(taskDir, status);
  if (rootId) {
    try {
      if (sdlcManager.getTask(rootId)) {
        sdlcManager.updateTask(rootId, {
          status: 'remediating',
          remediation_count: currentCycles,
          slop_cycles: currentCycles
        });
      }
    } catch (err) {
      circuitBreaker.swallow(err, 'langgraph:remediate:updateTask');
    }
  }

  const payload = {
    status,
    ...langFields,
    phase: 'execute',
    circuitOpen: false,
    remediationCount: currentCycles,
    todos: todoSync.todos,
    walkthrough_steps: todoSync.walkthrough_steps,
    client_todo_directive: todoSync.client_todo_directive
  };
  return budget.finalizeNodeResult(state, payload, 'node_dispatch', {
    source: { remediationCycle: currentCycles }
  });
}
