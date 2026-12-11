'use strict';

import { Annotation } from '@langchain/langgraph';

export const SPECIALIST_AGENT_IDS = [
  'kage',
  'akatsuki',
  'anbu',
  'jonin',
  'genin',
  'chunin',
  'tokubetsu_jonin',
  'yamanaka'
] as const;

export type SpecialistAgentId = (typeof SPECIALIST_AGENT_IDS)[number];

export interface AgentGraphSpec {
  agent: SpecialistAgentId;
  graphName: string;
  role: string;
  intakeNode: string;
  domainNode: string;
  gateNode: string;
  finalizeNode: string;
}

export const AGENT_GRAPH_SPECS: Record<SpecialistAgentId, AgentGraphSpec> = {
  kage: {
    agent: 'kage',
    graphName: 'konoha_kage_graph',
    role: 'Architect & Delivery Gate',
    intakeNode: 'kage_risk_intake',
    domainNode: 'kage_architecture_and_slop_audit',
    gateNode: 'kage_confidence_gate',
    finalizeNode: 'kage_finalize'
  },
  akatsuki: {
    agent: 'akatsuki',
    graphName: 'konoha_akatsuki_graph',
    role: 'Red/Blue Security & CVE Specialist',
    intakeNode: 'akatsuki_scope_gate',
    domainNode: 'akatsuki_recon_or_lab',
    gateNode: 'akatsuki_cve_owasp_synthesis',
    finalizeNode: 'akatsuki_finalize'
  },
  anbu: {
    agent: 'anbu',
    graphName: 'konoha_anbu_graph',
    role: 'Backend, DevOps & Bugfix Specialist',
    intakeNode: 'anbu_impact_intake',
    domainNode: 'anbu_root_cause_contract',
    gateNode: 'anbu_build_e2e_gate',
    finalizeNode: 'anbu_finalize'
  },
  jonin: {
    agent: 'jonin',
    graphName: 'konoha_jonin_graph',
    role: 'UI & Frontend Specialist',
    intakeNode: 'jonin_design_brief_intake',
    domainNode: 'jonin_framework_ui_contract',
    gateNode: 'jonin_motion_a11y_gate',
    finalizeNode: 'jonin_finalize'
  },
  genin: {
    agent: 'genin',
    graphName: 'konoha_genin_graph',
    role: 'Read-Only Codebase Explorer',
    intakeNode: 'genin_readonly_guard',
    domainNode: 'genin_code_intel_retrieval',
    gateNode: 'genin_dependency_trace',
    finalizeNode: 'genin_finalize'
  },
  chunin: {
    agent: 'chunin',
    graphName: 'konoha_chunin_graph',
    role: 'Research & Intel Specialist',
    intakeNode: 'chunin_source_intake',
    domainNode: 'chunin_citation_verify',
    gateNode: 'chunin_intel_synthesis',
    finalizeNode: 'chunin_finalize'
  },
  tokubetsu_jonin: {
    agent: 'tokubetsu_jonin',
    graphName: 'konoha_tokubetsu_jonin_graph',
    role: 'Technical Writing & Document Specialist',
    intakeNode: 'tokubetsu_outline_intake',
    domainNode: 'tokubetsu_artifact_contract',
    gateNode: 'tokubetsu_anti_ai_gate',
    finalizeNode: 'tokubetsu_finalize'
  },
  yamanaka: {
    agent: 'yamanaka',
    graphName: 'konoha_yamanaka_graph',
    role: '2D & 3D Generative Art & Spatial Specialist',
    intakeNode: 'yamanaka_preset_resolve',
    domainNode: 'yamanaka_spatial_pipeline',
    gateNode: 'yamanaka_mesh_gate',
    finalizeNode: 'yamanaka_finalize'
  }
};

function lastWrite<T>(curr: T, update: T | undefined): T {
  return update === undefined ? curr : update;
}

function appendTrace(curr: string[], update: string[] | string | null | undefined): string[] {
  if (Array.isArray(update)) return [...(curr || []), ...update];
  if (update != null && update !== '') return [...(curr || []), update];
  return curr || [];
}

function mergeRecord(
  curr: Record<string, unknown>,
  update: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!update || typeof update !== 'object') return curr || {};
  return { ...curr, ...update };
}

export const AgentWorkflowState = Annotation.Root({
  agent: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  graphName: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  threadId: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  parentThreadId: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  taskId: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  taskDir: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  projectPath: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  sessionId: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  flowHash: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  client: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  callerIdentity: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  task: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  context: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  constraints: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  skills: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  tasteDials: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  worktree: Annotation<unknown>({ reducer: lastWrite, default: () => null }),
  rawArgs: Annotation<Record<string, unknown>, Record<string, unknown> | null | undefined>({
    reducer: mergeRecord,
    default: () => ({})
  }),
  phase: Annotation<string>({ reducer: lastWrite, default: () => 'intake' }),
  status: Annotation<string>({ reducer: lastWrite, default: () => 'ready' }),
  nodesVisited: Annotation<string[], string[] | string | null | undefined>({
    reducer: appendTrace,
    default: () => []
  }),
  domainChecks: Annotation<Record<string, unknown>, Record<string, unknown> | null | undefined>({
    reducer: mergeRecord,
    default: () => ({})
  }),
  rawOutput: Annotation<string>({ reducer: lastWrite, default: () => '' }),
  parsedOutput: Annotation<Record<string, unknown> | null>({ reducer: lastWrite, default: () => null }),
  reportVerdict: Annotation<Record<string, unknown> | null>({ reducer: lastWrite, default: () => null }),
  error: Annotation<string | null>({ reducer: lastWrite, default: () => null })
});
