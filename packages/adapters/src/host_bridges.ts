/**
 * packages/adapters/src/host_bridges.ts — Typed host loaders for @konoha/adapters.
 */

import { requireHostModule, loadOptionalHostModule } from './workspace_bridge.js';
export { requireHostModule, loadOptionalHostModule };

export interface GateStatusHost {
  toDisplayStatus: (status: unknown) => string;
}

export function loadGateStatus(): GateStatusHost {
  return requireHostModule<GateStatusHost>('mcp/gate_status');
}

export interface WorkflowGatesHost {
  GATE_DESCRIPTIONS?: Record<string, string>;
  resolveGateDescriptor?: (action: unknown) => { description?: string } | null;
  getPendingGateSummary?: () => Record<string, unknown> | null;
  listPendingGates?: () => unknown[];
  resolvePendingGate?: (gateId: string, resolution: unknown) => Promise<unknown>;
  buildPendingGatePayload?: (opts: { resolvedTaskDir: string; taskId: string; compact?: boolean }) => { gate: string; [key: string]: unknown } | null;
  parseGateChoice?: (choiceText: string, fallback?: string) => unknown;
  applyGate1Choice?: (choice: unknown, status: unknown, resolvedDir: string, sdlcManager: unknown) => { ok?: boolean; error?: string } | null;
  applyGate2Choice?: (choice: unknown, status: unknown, resolvedDir: string, sdlcManager: unknown) => { ok?: boolean; error?: string } | null;
  [key: string]: unknown;
}

export function loadWorkflowGates(): WorkflowGatesHost {
  return requireHostModule<WorkflowGatesHost>('mcp/workflow_gates');
}

export interface WorkflowCommonHost {
  loadWorkflowStatus: (dir?: string) => unknown;
  [key: string]: unknown;
}

export function loadWorkflowCommon(): WorkflowCommonHost {
  return requireHostModule<WorkflowCommonHost>('mcp/workflow_common');
}

export interface TaskNotificationBusHost {
  subscribe?: (handler: (evt: unknown) => void) => () => void;
  publish?: (evt: unknown) => void;
  registerTaskCompletedNotifier?: (notifier: (payload: unknown) => unknown) => void;
  [key: string]: unknown;
}

export function loadTaskNotificationBus(): TaskNotificationBusHost {
  // Kernel owns the bus; the host src/task_notification_bus.ts shim is retired.
  const kernel = require('@konoha/kernel') as { taskNotificationBus: TaskNotificationBusHost };
  return kernel.taskNotificationBus;
}

export interface ClientDetectionHost {
  detectActiveAgent?: () => string | null;
  detectClientFromContext?: () => string | null;
  detectActiveClient?: () => string | null;
  isClientSupported?: (client: string) => boolean;
  [key: string]: unknown;
}

export function loadClientDetectionOptional(): ClientDetectionHost | null {
  return loadOptionalHostModule<ClientDetectionHost>('client_detection');
}

export interface AgentManagerHost {
  SUPPORTED_CLIENTS: string[];
  [key: string]: unknown;
}

export function loadAgentManager(): AgentManagerHost {
  return requireHostModule<AgentManagerHost>('agent_manager');
}
