/**
 * @konoha/domain — ADR-0001 domain bounded-context descriptors and loaders.
 *
 * Layer: domain — allowed dependencies: contracts, primitives, kernel.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

export const DOMAIN_LAYER = 'domain' as const;
export const DOMAIN_ALLOWED_LAYER_DEPS = ['contracts', 'primitives', 'kernel'] as const;

export type DomainContextId = 'agents' | 'skills' | 'code_intel' | 'workflow' | 'queue';

export interface DomainContextDescriptor {
  readonly id: DomainContextId;
  readonly layer: typeof DOMAIN_LAYER;
  readonly entryPath: string;
  readonly backingModules: readonly string[];
  readonly summary: string;
}

export interface AgentsDomainFacade {
  readonly SUPPORTED_CLIENTS: readonly string[];
  loadAgents(options?: Record<string, unknown>): unknown[];
  saveAgents(agents: unknown[], options?: Record<string, unknown>): void;
  findAgent(name: string, options?: Record<string, unknown>): unknown;
  getOfficialAgentNames(): readonly string[];
  validateWorkflowDispatch(options: Record<string, unknown>): { ok: boolean; task?: string; reason?: string; error?: string };
  runCanonicalWorkflow(prompt: unknown, options?: Record<string, unknown>): unknown;
  dispatchWorkflow(taskDir: unknown, options?: Record<string, unknown>): unknown;
}

export interface SkillsDomainFacade {
  listInstalledSkills(options?: Record<string, unknown>): unknown[];
  searchRegistry(query: string): Promise<unknown[]>;
  autoMigrateProjectSkills(projectRoot?: string | null): { migrated: number; skills?: string[]; dirs: string[] };
  scanSkillDirectory(dirPath: string): unknown;
  installSkillWithGuardian(sourceDir: string, targetDir: string, options?: Record<string, unknown>): unknown;
  readonly GUARDIAN_THRESHOLD: number;
}

export interface CodeIntelDomainFacade {
  indexRepository(options?: Record<string, unknown>): Record<string, unknown>;
  indexRepositoryAsync(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface WorkflowDomainFacade {
  readonly WORKFLOW_PHASES: readonly string[];
  readonly HITL_GATES: Readonly<Record<string, unknown>>;
  getResolvedTaskDir(taskDir?: string | null, projectPath?: string | null, sessionId?: string | null, client?: string | null): string;
  runSannin(prompt: unknown, taskDir?: unknown, projectPath?: unknown, sessionId?: unknown, options?: Record<string, unknown>): unknown;
  runMcpWorkflow(taskDir?: string | null, options?: Record<string, unknown>): string;
  sanninWorkflowInit(taskDir: string, options?: Record<string, unknown>): Promise<unknown>;
  sanninWorkflowNext(taskDir: string, options?: Record<string, unknown>): Promise<unknown>;
  sanninWorkflowStatus(taskDir: string): unknown;
  sanninWorkflowReset(taskDir: string): unknown;
}

export interface QueueDomainFacade {
  startWorker(intervalMs?: number): void;
  stopWorker(): void;
  isWorkerRunning(): boolean;
  pollAndExecute(): Promise<void>;
  isOperationalCommand(prompt: string): boolean;
  readonly DANGEROUS_PATTERNS: readonly RegExp[];
}

export interface DomainContextMap {
  agents: AgentsDomainFacade;
  skills: SkillsDomainFacade;
  code_intel: CodeIntelDomainFacade;
  workflow: WorkflowDomainFacade;
  queue: QueueDomainFacade;
}

export const DOMAIN_CONTEXTS: Readonly<Record<DomainContextId, DomainContextDescriptor>> = Object.freeze({
  agents: {
    id: 'agents',
    layer: DOMAIN_LAYER,
    entryPath: 'src/agent_manager.js',
    backingModules: [
      'src/agent_manager.js',
      'src/agent_storage.js',
      'src/agent_deployer.js',
      'src/agent_crud.js',
      'src/agent_contract.js',
      'src/agent_file_safety.js'
    ],
    summary: 'Agent lifecycle, canonical roster definitions, client deployment, and dispatch validation.'
  },
  skills: {
    id: 'skills',
    layer: DOMAIN_LAYER,
    entryPath: 'src/skill_manager.js',
    backingModules: [
      'src/skill_manager.js',
      'src/mcp/skills.js',
      'src/mcp/skills_common.js',
      'src/mcp/skills_search.js',
      'src/mcp/skills_retrieval.js'
    ],
    summary: 'Skill registry management, guardian checks, FTS5 migration, and keyword/semantic retrieval.'
  },
  code_intel: {
    id: 'code_intel',
    layer: DOMAIN_LAYER,
    entryPath: 'src/code_intel/indexer.js',
    backingModules: [
      'src/code_intel/indexer.js',
      'src/code_intel/parser.js',
      'src/code_intel/impact.js',
      'src/code_intel/genin_retrieval.js',
      'src/code_intel/capabilities.js'
    ],
    summary: 'AST/WASM indexing, symbol lookup, reverse impact traversal, and hybrid code retrieval.'
  },
  workflow: {
    id: 'workflow',
    layer: DOMAIN_LAYER,
    entryPath: 'src/mcp/workflow.js',
    backingModules: [
      'src/mcp/workflow.js',
      'src/workflow/kage-reviewer/sdlc_manager.js',
      'src/workflow/sannin-orchestrator/workflow_reminder.js',
      'src/workflow/yamanaka/state_annotation.js'
    ],
    summary: 'LangGraph orchestration, HITL gate transitions, SDLC task tracking, and Kage verification.'
  },
  queue: {
    id: 'queue',
    layer: DOMAIN_LAYER,
    entryPath: 'src/queue/worker.js',
    backingModules: ['src/queue/worker.js', 'src/queue/inbox.js'],
    summary: 'Inbound prompt inbox synchronization and background queue worker execution.'
  }
});

/** Resolve the Konoha repository root from source or compiled dist locations. */
export function resolveDomainRepoRoot(startDir: string = __dirname): string {
  let cursor = path.resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (
      fs.existsSync(path.join(cursor, 'package.json')) &&
      fs.existsSync(path.join(cursor, 'pnpm-workspace.yaml')) &&
      fs.existsSync(path.join(cursor, 'src'))
    ) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return path.resolve(startDir, '..', '..', '..');
}

export function listDomainContexts(): readonly DomainContextDescriptor[] {
  return Object.values(DOMAIN_CONTEXTS);
}

export function getDomainContextDescriptor(contextId: DomainContextId): DomainContextDescriptor {
  const descriptor = DOMAIN_CONTEXTS[contextId];
  if (!descriptor) {
    throw new Error(`Unknown domain bounded context: ${String(contextId)}`);
  }
  return descriptor;
}

export function resolveDomainEntrypoint(contextId: DomainContextId, repoRoot?: string): string {
  const descriptor = getDomainContextDescriptor(contextId);
  const root = repoRoot ? path.resolve(repoRoot) : resolveDomainRepoRoot();
  const target = path.join(root, descriptor.entryPath);
  if (!fs.existsSync(target)) {
    throw new Error(`Domain context "${contextId}" entry not found at ${target}`);
  }
  return target;
}

export function loadDomainContext<K extends DomainContextId>(contextId: K, repoRoot?: string): DomainContextMap[K] {
  const resolvedPath = resolveDomainEntrypoint(contextId, repoRoot);
  return require(resolvedPath) as DomainContextMap[K];
}

export function loadAgentsDomain(repoRoot?: string): AgentsDomainFacade {
  return loadDomainContext('agents', repoRoot);
}

export function loadSkillsDomain(repoRoot?: string): SkillsDomainFacade {
  return loadDomainContext('skills', repoRoot);
}

export function loadCodeIntelDomain(repoRoot?: string): CodeIntelDomainFacade {
  return loadDomainContext('code_intel', repoRoot);
}

export function loadWorkflowDomain(repoRoot?: string): WorkflowDomainFacade {
  return loadDomainContext('workflow', repoRoot);
}

export function loadQueueDomain(repoRoot?: string): QueueDomainFacade {
  return loadDomainContext('queue', repoRoot);
}
