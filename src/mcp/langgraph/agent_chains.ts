'use strict';

/**
 * LangChain (@langchain/core) runnable pipelines executed inside each
 * specialist's LangGraph StateGraph node.
 *
 * Keeps cross-agent dispatch, delegation, HITL gates, and checkpointing in
 * `@langchain/langgraph` while every specialist executes a typed
 * `RunnableSequence` (intake_normalize -> specialist_execute -> gate_verify).
 */

import { PromptTemplate } from '@langchain/core/prompts';
import { RunnableLambda, RunnableSequence } from '@langchain/core/runnables';
import type { AgentGraphSpec, SpecialistAgentId } from './agent_graph_specs';
import type { SpecialistRunnerFn } from './agent_graphs';

export interface SpecialistChainInput {
  spec: AgentGraphSpec;
  task: string;
  context: unknown;
  constraints: unknown;
  skills: unknown;
  tasteDials: unknown;
  projectPath: string;
  taskDir: string;
  sessionId: string;
  flowHash: string;
  taskId: string;
  client: string;
  callerIdentity: string;
  threadId: string;
  worktree: unknown;
  rawArgs: Record<string, unknown>;
  domainChecks: Record<string, unknown>;
  runner: SpecialistRunnerFn;
}

export interface SpecialistChainResult {
  rawOutput: string;
  parsedOutput: Record<string, unknown> | null;
  status: string;
  gateVerified: boolean;
  langchainMeta: {
    engine: '@langchain/core';
    runnable: 'RunnableSequence';
    specialist: SpecialistAgentId;
    stages: string[];
    prompt_contract: string;
    gate_verified: boolean;
  };
}

const SPECIALIST_CONTRACT_TEMPLATE = PromptTemplate.fromTemplate(
  '[{specialist}|{role}] task={task_preview}'
);

interface NormalizedStagePayload extends SpecialistChainInput {
  promptContract: string;
  stages: string[];
}

interface ExecutedStagePayload extends NormalizedStagePayload {
  rawOutput: string;
  parsedOutput: Record<string, unknown> | null;
  status: string;
}

async function _executeYamanakaDirect(input: NormalizedStagePayload): Promise<string> {
  const args = input.rawArgs || {};
  const modeRaw = String(args.mode || args.output_type || '').trim().toLowerCase();
  const is2D = Boolean(
    args.run_2d_graph ||
    args.execute_2d_graph ||
    modeRaw === '2d' ||
    modeRaw === '2d_image' ||
    modeRaw === '2d_video'
  );
  const is3D = Boolean(
    args.run_3d_graph ||
    args.execute_3d_graph ||
    modeRaw === '3d_image' ||
    modeRaw === '3d_video' ||
    (modeRaw === '3d' && Boolean(args.execute || args.run))
  );

  if (is2D || is3D) {
    const workflows = require('../../workflow/yamanaka/workflows') as {
      dispatchYamanakaCreativeWorkflow?: (opts: Record<string, unknown>) => Promise<unknown>;
      runYamanaka3DGraph?: (opts: Record<string, unknown>) => Promise<unknown>;
    };
    const payload = {
      ...args,
      prompt: input.task || String(args.prompt || ''),
      projectPath: input.projectPath || undefined,
      taskDir: input.taskDir || undefined,
      threadId: input.threadId || undefined
    };
    const res = typeof workflows.dispatchYamanakaCreativeWorkflow === 'function'
      ? await workflows.dispatchYamanakaCreativeWorkflow(payload)
      : await workflows.runYamanaka3DGraph!(payload);
    return typeof res === 'string' ? res : JSON.stringify(res);
  }
  return '';
}

function _parseJsonSafe(raw: string): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function buildSpecialistLangChain(spec: AgentGraphSpec) {
  const intakeNormalize = RunnableLambda.from(async (input: SpecialistChainInput): Promise<NormalizedStagePayload> => {
    const preview = String(input.task || '').replace(/\s+/g, ' ').trim().slice(0, 140) || 'execute specialist task';
    const promptContract = await SPECIALIST_CONTRACT_TEMPLATE.format({
      specialist: spec.agent,
      role: spec.role,
      task_preview: preview
    });
    return {
      ...input,
      promptContract,
      stages: ['intake_normalize']
    };
  });

  const specialistExecute = RunnableLambda.from(async (input: NormalizedStagePayload): Promise<ExecutedStagePayload> => {
    const args = input.rawArgs || {};
    let rawOutput = '';

    if (spec.agent === 'akatsuki' && input.domainChecks?.explicit_lab_mode === true) {
      const { dispatchAkatsuki } = require('../../workflow/akatsuki/workflows') as {
        dispatchAkatsuki: (a: Record<string, unknown>) => string;
      };
      rawOutput = String(dispatchAkatsuki({ ...args, agentName: input.callerIdentity || null }));
    } else if (spec.agent === 'yamanaka' && (
      input.domainChecks?.explicit_3d_graph === true ||
      input.domainChecks?.explicit_2d_graph === true
    )) {
      rawOutput = await _executeYamanakaDirect(input);
    }

    if (!rawOutput) {
      rawOutput = String(await input.runner(spec.agent, {
        task: input.task,
        context: input.context,
        constraints: input.constraints,
        skills: input.skills,
        tasteDials: input.tasteDials,
        projectPath: input.projectPath,
        taskDir: input.taskDir || undefined,
        sessionId: input.sessionId || undefined,
        flowHash: input.flowHash || undefined,
        taskId: input.taskId || undefined,
        client: input.client || undefined,
        worktree: input.worktree || undefined
      }));
    }

    const parsedOutput = _parseJsonSafe(rawOutput);
    const status = parsedOutput && typeof parsedOutput.status === 'string' ? parsedOutput.status : 'ready';
    return {
      ...input,
      rawOutput,
      parsedOutput,
      status,
      stages: [...input.stages, 'specialist_execute']
    };
  });

  const gateVerify = RunnableLambda.from(async (input: ExecutedStagePayload): Promise<SpecialistChainResult> => {
    const parsed = input.parsedOutput ? { ...input.parsedOutput } : null;
    const hasError = Boolean(parsed && (parsed.error || parsed.status === 'error' || parsed.status === 'blocked'));
    const gateVerified = !hasError && Boolean(parsed || input.rawOutput);
    const stages = [...input.stages, 'gate_verify'];
    const langchainMeta = {
      engine: '@langchain/core' as const,
      runnable: 'RunnableSequence' as const,
      specialist: spec.agent,
      stages,
      prompt_contract: input.promptContract,
      gate_verified: gateVerified
    };

    let rawOutput = input.rawOutput;
    let parsedOutput = parsed;
    if (parsedOutput) {
      parsedOutput.langchain = langchainMeta;
      rawOutput = JSON.stringify(parsedOutput);
    } else if (rawOutput) {
      parsedOutput = {
        status: input.status || 'ready',
        agent: spec.agent,
        output: rawOutput,
        langchain: langchainMeta
      };
      rawOutput = JSON.stringify(parsedOutput);
    }

    return {
      rawOutput,
      parsedOutput,
      status: hasError ? 'error' : input.status,
      gateVerified,
      langchainMeta
    };
  });

  return RunnableSequence.from([intakeNormalize, specialistExecute, gateVerify]);
}

const _chainCache = new Map<SpecialistAgentId, ReturnType<typeof buildSpecialistLangChain>>();

export async function runSpecialistLangChain(input: SpecialistChainInput): Promise<SpecialistChainResult> {
  let chain = _chainCache.get(input.spec.agent);
  if (!chain) {
    chain = buildSpecialistLangChain(input.spec);
    _chainCache.set(input.spec.agent, chain);
  }
  return await chain.invoke(input);
}
