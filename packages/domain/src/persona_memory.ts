'use strict';

/**
 * Persistent Persona Memory & Project Context Engine (Facade)
 * Modularized into:
 * - src/persona_memory_projects.ts
 * - src/persona_memory_items.ts
 * - src/persona_memory_soul.ts
 */

import type { SqliteDatabase as Database } from '@konoha/kernel';
const { loadKernel } = require('./workspace_bridge.js');
import personaProjects = require('./persona_memory_projects.js');
import personaItems = require('./persona_memory_items.js');
import personaSoul = require('./persona_memory_soul.js');
import memoryBrain = require('./memory_brain.js');
import memoryBrainExport = require('./memory_brain_export.js');
import memoryProviderAdapter = require('./memory_provider_adapter.js');

const { dbFacade: db } = loadKernel();

type DbOrPath = string | Database | null;

function detectProjectStack(workspacePath: string): {
  project_name: string; framework: string; styling: string;
  package_manager: string; language: string; dependencies: string[]; [key: string]: unknown;
} {
  return personaProjects.detectProjectStack(workspacePath);
}

function saveOrUpdateProject(
  projectPath: string,
  contextSummary = '',
  techStack: Partial<{
    project_name: string; framework: string; styling: string;
    package_manager: string; language: string; dependencies: string[]; [key: string]: unknown;
  }> | null = null,
  dbPath: DbOrPath = null
): string {
  return personaProjects.saveOrUpdateProject(projectPath, contextSummary, techStack, dbPath);
}

function getProjectProfile(projectPathOrHash: string, dbPath: DbOrPath = null): {
  project_hash?: string; project_path?: string; project_name?: string; framework?: string;
  styling?: string; package_manager?: string; context_summary?: string; tech_stack?: unknown;
  created_at?: string; updated_at?: string; [key: string]: unknown;
} | null {
  return personaProjects.getProjectProfile(projectPathOrHash, dbPath);
}

function listProjects(limit: number | string = 50, dbPath: DbOrPath = null): Array<{
  project_hash?: string; project_path?: string; project_name?: string; framework?: string;
  styling?: string; package_manager?: string; context_summary?: string; tech_stack?: unknown;
  created_at?: string; updated_at?: string; [key: string]: unknown;
}> {
  return personaProjects.listProjects(limit, dbPath);
}

function pruneAllProjects(
  options: { keepCurrent?: boolean; currentHash?: string; deleteAssociatedMemories?: boolean } = {},
  dbPath: DbOrPath = null
): { deleted: number } {
  return personaProjects.pruneAllProjects(options, dbPath);
}

const personaMemoryExports = {
  get DB_PATH(): string { return personaProjects.DB_PATH || db.DB_PATH; },
  set DB_PATH(val: string) { db.DB_PATH = val; },
  getDefaultDbPath: personaProjects.getDefaultDbPath,
  getDb: personaProjects.getDb,
  get_db: personaProjects.getDb,
  getSoul: personaSoul.getSoul,
  get_soul: personaSoul.getSoul,
  recordFlowSkill: personaItems.recordFlowSkill,
  record_flow_skill: personaItems.recordFlowSkill,
  getFlowSkills: personaItems.getFlowSkills,
  get_flow_skills: personaItems.getFlowSkills,
  formatSoulBehavior: personaSoul.formatSoulBehavior,
  format_soul_behavior: personaSoul.formatSoulBehavior,
  computeProjectHash: personaProjects.computeProjectHash,
  compute_project_hash: personaProjects.computeProjectHash,
  detectProjectStack,
  detect_project_stack: detectProjectStack,
  initMemoryTables: personaProjects.initMemoryTables,
  init_memory_tables: personaProjects.initMemoryTables,
  saveOrUpdateProject,
  save_or_update_project: saveOrUpdateProject,
  getProjectProfile,
  get_project_profile: getProjectProfile,
  listProjects,
  list_projects: listProjects,
  deleteProject: personaProjects.deleteProject,
  delete_project: personaProjects.deleteProject,
  saveMemory: personaItems.saveMemory,
  save_memory: personaItems.saveMemory,
  memoryContentExists: personaItems.memoryContentExists,
  memory_content_exists: personaItems.memoryContentExists,
  appendSessionFilter: personaItems.appendSessionFilter,
  queryMemories: personaItems.queryMemories,
  query_memories: personaItems.queryMemories,
  listMemories: personaItems.listMemories,
  list_memories: personaItems.listMemories,
  deleteMemory: personaItems.deleteMemory,
  delete_memory: personaItems.deleteMemory,
  pruneProjectMemories: personaItems.pruneProjectMemories,
  prune_project_memories: personaItems.pruneProjectMemories,
  pruneSessionMemories: personaItems.pruneSessionMemories,
  prune_session_memories: personaItems.pruneSessionMemories,
  pruneAllProjects,
  prune_all_projects: pruneAllProjects,
  pruneMemories: personaItems.pruneMemories,
  prune_memories: personaItems.pruneMemories,
  countMemories: personaItems.countMemories,
  count_memories: personaItems.countMemories,
  orderForZeroLostInTheMiddle: personaSoul.orderForZeroLostInTheMiddle,
  formatMemoriesForPrompt: personaSoul.formatMemoriesForPrompt,
  format_memories_for_prompt: personaSoul.formatMemoriesForPrompt,
  formatProjectContextForPrompt: personaSoul.formatProjectContextForPrompt,
  format_project_context_for_prompt: personaSoul.formatProjectContextForPrompt,
  resolveSoulPath: personaSoul.resolveSoulPath,
  parseSoulMarkdown: personaSoul.parseSoulMarkdown,
  remember: memoryBrain.remember,
  rememberAsync: memoryBrain.rememberAsync,
  saveKnowledge: memoryBrain.saveKnowledge,
  recall: memoryBrain.recall,
  recallAsync: memoryBrain.recallAsync,
  backfillMemoryEmbeddings: memoryBrain.backfillMemoryEmbeddings,
  listKnowledge: memoryBrain.listKnowledge,
  deleteKnowledge: memoryBrain.deleteKnowledge,
  correctMemory: memoryBrain.correctMemory,
  supersedeMemory: memoryBrain.supersedeMemory,
  withdrawMemory: memoryBrain.withdrawMemory,
  verifyMemory: memoryBrain.verifyMemory,
  restoreMemoryFromAudit: memoryBrain.restoreMemoryFromAudit,
  getMemoryHistory: memoryBrain.getMemoryHistory,
  linkMemories: memoryBrain.linkMemories,
  traverseKnowledgeGraph: memoryBrain.traverseKnowledgeGraph,
  explainRelation: memoryBrain.explainRelation,
  runMemoryMaintenance: memoryBrain.runMemoryMaintenance,
  revertMaintenanceRun: memoryBrain.revertMaintenanceRun,
  exportMemoryBrain: memoryBrainExport.exportMemoryBrain,
  importMemoryBrain: memoryBrainExport.importMemoryBrain,
  rebuildMemoryIndex: memoryBrainExport.rebuildMemoryIndex,
  benchmarkRetrieval: memoryBrainExport.benchmarkRetrieval,
  getMemoryProvider: memoryProviderAdapter.getMemoryProvider
};

export = personaMemoryExports;
