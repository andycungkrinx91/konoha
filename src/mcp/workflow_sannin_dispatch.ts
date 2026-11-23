/**
 * Async Sannin & parallel slice dispatch helpers.
 * Uses `runMcpAgentAsync` and `buildDelegationEnvelopeAsync` so real MCP execution
 * runs async Tree-sitter WASM + Granite/MiniLM semantic retrieval + LSP enrichment.
 */

export interface WorkstreamSpec {
  agent?: string;
  name?: string;
  domain?: string;
  task?: string;
  prompt?: string;
  instructions?: string;
  context?: string | null;
  constraints?: string | null;
  skills?: string[];
  routed_skills?: string[];
  taste_dials?: unknown;
  tasteDials?: unknown;
  worktree?: string | null;
  worktree_path?: string | null;
}

export interface SharedDispatchOptions {
  taskId?: string;
  flowHash?: string | null;
  sessionId?: string | null;
  projectPath?: string | null;
  taskDir?: string | null;
  client?: string | null;
  context?: string | null;
  constraints?: string | null;
  tasteDials?: unknown;
}

export type ResolveRoutedSkillsFn = ((task: string, agent: string | undefined) => string[]) | null | undefined;

export interface SanninPrepareResult {
  earlyReturn?: unknown;
  selectedAgent?: string;
  resolvedProjPath?: string | null;
  effPrompt?: string | null;
  routedSkills?: string[];
  [key: string]: unknown;
}

export interface RunSanninHooks {
  prepareAsync?: (
    prompt: string | null,
    taskDir: string | null,
    projectPath: string | null,
    sessionId: string | null,
    options: Record<string, unknown>
  ) => Promise<SanninPrepareResult>;
  prepare: (
    prompt: string | null,
    taskDir: string | null,
    projectPath: string | null,
    sessionId: string | null,
    options: Record<string, unknown>
  ) => SanninPrepareResult;
  buildEnvelopeAsync: (input: {
    agentName?: string;
    projectPath?: string | null;
    prompt?: string | null;
    routedSkills?: string[];
  }) => Promise<unknown>;
  finalize: (prep: SanninPrepareResult, envelope: unknown) => unknown;
}

export interface RunSanninDispatchArgs {
  prompt?: string | null;
  taskDir?: string | null;
  projectPath?: string | null;
  sessionId?: string | null;
  options?: Record<string, unknown>;
}

function _requireModule<T>(candidates: readonly string[]): T {
  for (const candidate of candidates) {
    try {
      return require(candidate) as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error(`Module unreachable (tried ${candidates.join(', ')})`);
}

function _buildSliceArgs(
  ws: WorkstreamSpec,
  sharedOptions: SharedDispatchOptions,
  resolveRoutedSkillsFn?: ResolveRoutedSkillsFn
): { agent: string | undefined; options: Record<string, unknown> } {
  const {
    taskId = 'root',
    flowHash = null,
    sessionId = null,
    projectPath = null,
    taskDir = null,
    client = null
  } = sharedOptions;
  const agent = ws.agent || ws.name;
  const task = ws.task || ws.prompt || ws.instructions || `Execute ${ws.domain || agent} slice.`;
  const context = ws.context || sharedOptions.context || null;
  const constraints = ws.constraints || sharedOptions.constraints || null;
  const skills = Array.isArray(ws.skills) && ws.skills.length > 0
    ? ws.skills
    : (ws.routed_skills || (typeof resolveRoutedSkillsFn === 'function' ? resolveRoutedSkillsFn(task, agent) : []));
  const tasteDials = ws.taste_dials || ws.tasteDials || sharedOptions.tasteDials || null;
  const worktree = ws.worktree || ws.worktree_path || null;
  return {
    agent,
    options: { task, context, constraints, skills, tasteDials, projectPath, taskDir, sessionId, flowHash, taskId, client, worktree }
  };
}

function _parseSliceOutput(agent: string | undefined, resRaw: string): unknown {
  try {
    return JSON.parse(resRaw);
  } catch {
    return { status: 'ready', agent, output: resRaw };
  }
}

export function dispatchParallelSlices(
  workstreams: WorkstreamSpec[] = [],
  sharedOptions: SharedDispatchOptions = {},
  resolveRoutedSkillsFn: ResolveRoutedSkillsFn = null
): unknown[] {
  if (!Array.isArray(workstreams) || workstreams.length === 0) return [];
  const { runMcpAgent } = _requireModule<{ runMcpAgent: (agent: string | undefined, opts: Record<string, unknown>) => string }>([
    './memory_subagent_runner',
    '../../src/mcp/memory_subagent_runner'
  ]);
  return workstreams.map((ws) => {
    const { agent, options } = _buildSliceArgs(ws, sharedOptions, resolveRoutedSkillsFn);
    return _parseSliceOutput(agent, runMcpAgent(agent, options));
  });
}

export async function dispatchParallelSlicesAsync(
  workstreams: WorkstreamSpec[] = [],
  sharedOptions: SharedDispatchOptions = {},
  resolveRoutedSkillsFn: ResolveRoutedSkillsFn = null
): Promise<unknown[]> {
  if (!Array.isArray(workstreams) || workstreams.length === 0) return [];
  const { runMcpAgentAsync } = _requireModule<{
    runMcpAgentAsync: (agent: string | undefined, opts: Record<string, unknown>) => Promise<string>;
  }>([
    './memory_subagent_async',
    '../../src/mcp/memory_subagent_async'
  ]);
  const settled = await Promise.allSettled(
    workstreams.map(async (ws) => {
      const { agent, options } = _buildSliceArgs(ws, sharedOptions, resolveRoutedSkillsFn);
      const raw = await runMcpAgentAsync(agent, options);
      return _parseSliceOutput(agent, raw);
    })
  );
  return settled.map((item, idx) => {
    if (item.status === 'fulfilled') return item.value;
    const fallbackAgent = workstreams[idx]?.agent || workstreams[idx]?.name || 'unknown';
    const reason = item.reason as { message?: string } | null | undefined;
    return { status: 'error', agent: fallbackAgent, error: reason?.message || String(item.reason) };
  });
}

export async function runSanninAsync(
  hooks: RunSanninHooks,
  dispatchArgs: RunSanninDispatchArgs = {}
): Promise<unknown> {
  const { prompt = null, taskDir = null, projectPath = null, sessionId = null, options = {} } = dispatchArgs;
  const prep = hooks.prepareAsync
    ? await hooks.prepareAsync(prompt, taskDir, projectPath, sessionId, options)
    : hooks.prepare(prompt, taskDir, projectPath, sessionId, options);
  if (prep.earlyReturn) return prep.earlyReturn;
  const envelope = await hooks.buildEnvelopeAsync({
    agentName: prep.selectedAgent,
    projectPath: prep.resolvedProjPath,
    prompt: prep.effPrompt,
    routedSkills: prep.routedSkills
  });
  return hooks.finalize(prep, envelope);
}
