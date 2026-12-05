/**
 * src/workflow/kage-reviewer/sdlc_manager.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export type SdlcTaskRecord = DomainApi.SdlcTaskRecord;
export type TaskScope = DomainApi.TaskScope;
export type TaskDataInput = DomainApi.TaskDataInput;
export type ProjectSdlcConfig = DomainApi.ProjectSdlcConfig;

export const {
  GateLevel,
  checkReadiness,
  clearTasks,
  createTask,
  deleteTask,
  deleteTasks,
  detectReviewIndependence,
  evaluateAntiSlopDeliveryGate,
  generateSlopFixTask,
  generateTaskId,
  getContracts,
  getLatestContract,
  getLatestPlanFromContract,
  getProjectSdlcConfig,
  getTask,
  hasExplicitHitlEnabled,
  listTasks,
  reconcileStaleTasks,
  recordContract,
  recordEvidence,
  recordSlopResult,
  restartTask,
  resumeTask,
  safeJsonParse,
  setProjectSdlcConfig,
  updateTask,
  writeFinalReportContract,
  writePlanContract
} = domain.workflowKageSdlcManager;
