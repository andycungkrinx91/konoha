'use strict';

const { isReadOnlyAgent } = require('@konoha/domain');
const { hasPiSubagentSupport } = require('../pi_manager');
const { normalizeAgentName } = require('@konoha/kernel');
const { canonicalClientKey, HARNESS_BINARIES } = require('./subagent_spawner_harness');

type SpawnOptions = {
  piSubagentSupported?: boolean;
  home?: string;
  agentDir?: string;
  settingsPath?: string;
};

type SpawnDescriptor = {
  supported: boolean;
  client: string | null;
  tool: string | null;
  generic?: boolean;
  headlessBin?: string;
  error_code?: string;
  error?: string;
  args?: (d: SpawnDirectiveInput) => string;
};

type SpawnDirectiveInput = {
  client?: string;
  agent: string;
  skills?: string[];
  projectPath?: string | null;
  prompt?: string | null;
  taskArg: string;
  taskDir?: string | null;
  worktreePath?: string | null;
};

const SPAWNABLE_SUBAGENTS = Object.freeze([
  'genin',
  'kage',
  'chunin',
  'jonin',
  'anbu',
  'tokubetsu-jonin',
  'akatsuki',
  'yamanaka'
]);

function _normalizeSubagentName(agentName: unknown): string {
  if (!agentName || typeof agentName !== 'string') return '';
  const cleaned = agentName.trim().replace(/^@+/, '').replace(/^mcp[_-]/i, '');
  return normalizeAgentName(cleaned);
}

function isSpawnableSubagent(agentName: unknown): boolean {
  const norm = _normalizeSubagentName(agentName);
  return Boolean(norm) && norm !== 'sannin' && SPAWNABLE_SUBAGENTS.includes(norm);
}

const SUPERVISOR_SUBAGENTS = Object.freeze(['advisor']);

function isSpawnableAdvisor(agentName: unknown): boolean {
  const norm = _normalizeSubagentName(agentName);
  return Boolean(norm) && SUPERVISOR_SUBAGENTS.includes(norm);
}

// The directive is embedded in a prompt whose ceiling the caller reserves room
// for (PROMPT_CEILING_BYTES in memory_subagent_runner.js), so the task text is
// bounded here instead of being allowed to grow the directive without limit.
const SPAWN_TASK_EXCERPT_BYTES = 1200;
const CLI_FALLBACK_EXCERPT_BYTES = 240;

function truncateSpawnTask(raw: string, maxBytes = SPAWN_TASK_EXCERPT_BYTES): string {
  const buf = Buffer.from(raw, 'utf8');
  if (buf.length <= maxBytes) return raw;
  const cut = buf.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/, '');
  return `${cut}\n[task truncated at ${maxBytes} bytes; the full task is in the delegation envelope]`;
}

/**
 * The task argument, JSON-encoded so quotes and newlines survive any harness
 * syntax. The worktree rides in the task text because only two of the nine
 * harnesses accept a working-directory argument.
 *
 * Backticks are dropped: the whole call is embedded in a markdown inline code
 * span, and markdown has no escape inside one, so a backtick in the task text
 * truncates the call the model is told to run.
 */
function spawnTaskArg(prompt: string | null | undefined, worktreePath: string | null | undefined): string {
  const raw = typeof prompt === 'string' ? prompt.trim() : '';
  const body = raw ? truncateSpawnTask(raw).replace(/`/g, '') : '(no task text supplied by the dispatcher)';
  return JSON.stringify(worktreePath ? `${body}\n[worktree: ${worktreePath}]` : body);
}

const CLIENT_SPAWN: Record<string, { tool: string; headlessBin: string; generic?: boolean; args: (d: SpawnDirectiveInput) => string }> = {
  omp: {
    tool: 'task',
    headlessBin: 'omp',
    // OMP's `task` schema is `{context, tasks:[{name?, agent, task, solutionSpace,
    // outputSchema?, schemaMode?, tools?, isolated?}]}` with `"+" : "delete"`, so
    // every key outside that set is dropped without complaint: a `cwd` key would
    // silently lose the worktree, and `solutionSpace` is required, not optional.
    // `isolated` is deliberately not set — it provisions a second checkout, while
    // Konoha has already prepared the worktree named in the task text.
    // `context` is the shared envelope and must not repeat the per-task body, so it
    // names the delegation only; the slice and its worktree stay in `task`.
    args: (d) => `task(context="Konoha @${d.agent}", tasks=[{name:"${d.agent}", agent:"${d.agent}", task:${d.taskArg}, solutionSpace:"envelope"}])`
  },
  cursor: {
    tool: 'Task',
    headlessBin: 'cursor-agent',
    args: (d) => `Task(subagent_type="${d.agent}", description="Execute ${d.agent} task", prompt=${d.taskArg})`
  },
  claude: {
    tool: 'Agent',
    headlessBin: 'claude',
    args: (d) => `Agent(subagent_type="${d.agent}", description="Execute ${d.agent} task", prompt=${d.taskArg})`
  },
  commandcode: {
    tool: 'Task',
    headlessBin: 'command-code',
    args: (d) => `Task(subagent_type="${d.agent}", description="Execute ${d.agent} task", prompt=${d.taskArg})`
  },
  opencode: {
    tool: 'task',
    headlessBin: 'opencode',
    args: (d) => `task(subagent_type="${d.agent}", description="Execute ${d.agent} task", prompt=${d.taskArg})`
  },
  codex: {
    tool: 'spawn_agent',
    headlessBin: 'codex',
    args: (d) => `spawn_agent(agent_type="${d.agent}", message=${d.taskArg})`
  },
  antigravity: {
    tool: 'invoke_subagent',
    headlessBin: 'agy',
    args: (d) => {
      const readOnly = isReadOnlyAgent(d.agent) || d.agent === 'kage';
      // When Konoha already prepared a worktree, inherit the parent workspace so
      // Antigravity does not provision a second isolated checkout on top of it.
      const ws = (readOnly || d.worktreePath) ? 'inherit' : 'share';
      const def = readOnly ? `define_subagent("${d.agent}")` : `define_subagent("${d.agent}",write)`;
      return `${def} then invoke_subagent({ TypeName: "${d.agent}", Role: "${d.agent}", Prompt: ${d.taskArg}, Workspace: "${ws}" })`;
    }
  },
};

function buildUnsupportedSpawnPayload(client: string | null | undefined, reason: string): Record<string, unknown> {
  return {
    ok: false,
    supported: false,
    // Nothing was started, so there is no child to report on. This is a
    // capability gap, not a failed run.
    spawn_state: 'directive_only',
    error_code: 'UNSUPPORTED_NATIVE_SPAWN',
    client: client || 'unknown',
    error: reason,
    action: client === 'pi' || client === 'pi-dev' || client === 'pi.dev'
      ? 'Install the `pi-subagents` extension (`~/.pi/agent/extensions/subagent` or `pi-subagents` package) or run through a harness with native subagent support.'
      : 'Use a supported client harness (claude, cursor, codex, opencode, commandcode, omp, antigravity).'
  };
}

function resolveSpawnDescriptor(client: string | null | undefined, options: SpawnOptions = {}): SpawnDescriptor {
  if (!client || typeof client !== 'string') {
    return {
      supported: false,
      client: null,
      tool: null,
      generic: true,
      error_code: 'UNSUPPORTED_NATIVE_SPAWN',
      error: 'No client harness specified; native subagent spawning capability cannot be verified.'
    };
  }
  const canonical = canonicalClientKey(client);
  if (CLIENT_SPAWN[canonical]) {
    return { supported: true, client: canonical, ...CLIENT_SPAWN[canonical] };
  }
  if (canonical === 'universal' || canonical === 'cli') {
    return {
      supported: true,
      client: canonical,
      tool: 'run-agent',
      generic: true,
      headlessBin: 'konoha',
      args: (d) => `rtk konoha run-agent --agent ${_safeAgentToken(d.agent)}${d.worktreePath ? ` --cwd ${_shellQuotePosix(d.worktreePath)}` : ''}${d.taskDir ? ` --task-dir ${_shellQuotePosix(d.taskDir)} --auto-report` : ''} --task ${_cliTaskExcerpt(d.prompt)} --execute`
    };
  }
  if (canonical === 'pi' || canonical === 'pi-dev' || canonical === 'pi.dev') {
    const hasExtension = options.piSubagentSupported === true
      || (!('piSubagentSupported' in options) && hasPiSubagentSupport(options));
    if (hasExtension) {
      return {
        supported: true,
        client: 'pi',
        tool: 'subagent',
        headlessBin: 'pi',
        args: (d) => `subagent(agent="${d.agent}", task=${d.taskArg})`
      };
    }
    return {
      supported: false,
      client: 'pi',
      tool: null,
      generic: false,
      error_code: 'UNSUPPORTED_NATIVE_SPAWN',
      error: 'Pi has no built-in native subagent tool without the `pi-subagents` extension installed.'
    };
  }
  return {
    supported: false,
    client: canonical,
    tool: null,
    generic: true,
    error_code: 'UNSUPPORTED_NATIVE_SPAWN',
    error: `Client harness "${client}" does not support native subagent spawning.`
  };
}

function _shellQuotePosix(value: string | null | undefined): string {
  return `'${String(value ?? '').replace(/'/g, "'\\''")}'`;
}

/**
 * Task text for the CLI-fallback command. The command is embedded in a markdown
 * inline code span, so a backtick inside the task text would terminate the span
 * and truncate the command the model is told to run. Backticks carry no meaning
 * to the child (the text is already inside POSIX single quotes), so they are
 * dropped rather than escaped — markdown offers no escape inside a code span.
 */
function _cliTaskExcerpt(prompt: string | null | undefined, maxBytes = SPAWN_TASK_EXCERPT_BYTES): string {
  const raw = typeof prompt === 'string' && prompt.trim() ? prompt.trim() : '(no task text supplied by the dispatcher)';
  return _shellQuotePosix(truncateSpawnTask(raw, maxBytes).replace(/`/g, ''));
}

// Agent tokens must survive to the deployed profile name verbatim. The previous
// sanitizer stripped every non `[a-z0-9-]` character, so `tokubetsu_jonin` became
// `tokubetsujonin` while the profile on disk is `tokubetsu-jonin.md`; the native
// spawn then named an agent no client could resolve and the CLI fallback failed
// the same way. normalizeAgentName is the single canonical mapping (`_`/space ->
// `-`, `@` stripped, lowercase), so every directive and the profile agree.
function _cliFallbackClientFlag(client: string | null | undefined): string {
  if (!client || typeof client !== 'string') return '';
  // One registry decides who has a harness binary: a client absent from it gets
  // no flag, and no branch here names a particular client.
  const canonical = canonicalClientKey(client);
  if (!HARNESS_BINARIES[canonical]) return '';
  return ` --client ${canonical}`;
}

function _safeAgentToken(raw: unknown): string {
  const cleaned = _normalizeSubagentName(raw);
  return cleaned || 'subagent';
}

type BuildSpawnDirectiveInput = {
  client?: string;
  agent?: string;
  skills?: string[] | string;
  projectPath?: string;
  prompt?: string;
  taskDir?: string;
  worktreePath?: string | null;
  worktree?: string | { worktree_path?: string } | null;
  piSubagentSupported?: boolean;
  home?: string;
  agentDir?: string;
  settingsPath?: string;
  languageAnchor?: string | null;
};

function buildSpawnDirective(input: BuildSpawnDirectiveInput = {}): string {
  const { client, agent, skills, projectPath, prompt, taskDir, worktreePath, worktree,
    piSubagentSupported, home, agentDir, settingsPath, languageAnchor } = input;
  const effPrompt = (languageAnchor && (!prompt || !prompt.includes(languageAnchor)))
    ? `${languageAnchor}\n${prompt || ''}`.trim()
    : prompt;
  const resolvedWt = worktreePath || (typeof worktree === 'string' ? worktree : worktree?.worktree_path) || null;
  const resolveOpts: SpawnOptions = {};
  if (typeof piSubagentSupported === 'boolean') resolveOpts.piSubagentSupported = piSubagentSupported;
  if (home) resolveOpts.home = home;
  if (agentDir) resolveOpts.agentDir = agentDir;
  if (settingsPath) resolveOpts.settingsPath = settingsPath;
  const desc = resolveSpawnDescriptor(client, resolveOpts);
  const rawAgent = _safeAgentToken(agent);
  const targetAgent = rawAgent === 'sannin' ? 'kage' : rawAgent;
  const taskArg = spawnTaskArg(effPrompt, resolvedWt);
  const clientFlag = _cliFallbackClientFlag(desc.client);
  // `--execute` is what turns this into a real child process: without it the CLI
  // only prints another spawn directive, so a harness that cannot spawn natively
  // (the case this fallback exists for) would loop forever. `--task` is required
  // by the parser, and the raw text is POSIX-quoted instead of reusing the
  // JSON-encoded taskArg, whose `$` and backticks a shell would expand.
  const cliExcerptBytes = desc && desc.generic ? SPAWN_TASK_EXCERPT_BYTES : CLI_FALLBACK_EXCERPT_BYTES;
  const cliBase = `rtk konoha run-agent --agent ${targetAgent}${clientFlag} --task ${_cliTaskExcerpt(effPrompt, cliExcerptBytes)} --execute${resolvedWt ? ` --cwd ${_shellQuotePosix(resolvedWt)}` : ''}${taskDir ? ` --task-dir ${_shellQuotePosix(taskDir)} --auto-report` : ''}`;

  // Red skills are @akatsuki-only: a spawn for any other agent never carries them.
  const skillAuthz = require('@konoha/domain');
  const requestedSkills = Array.isArray(skills) ? skills : (skills ? [skills] : []);
  const skillsForTarget = requestedSkills.filter(
    (s) => skillAuthz.authorizeSkillAccess({ skillName: s, agentName: targetAgent }).authorized
  );
  const deniedSkills = requestedSkills.filter((s) => !skillsForTarget.includes(s));

  if (deniedSkills.length > 0) {
    return JSON.stringify(
      require('@konoha/domain').authorizationDeniedResult(
        {
          identity: targetAgent,
          reason: `Delegation to @${targetAgent} requested red skill(s) ${deniedSkills.map((s) => `"${s}"`).join(', ')}; red skills may only be delegated to @akatsuki.`
        },
        deniedSkills[0]
      )
    );
  }

  if (desc && desc.supported && desc.tool && typeof desc.args === 'function') {
    if (desc.generic) {
      return [
        '## Spawn (mandatory)',
        `Spawn \`${targetAgent}\` via CLI fallback: \`${cliBase}\`.`
      ].join('\n');
    }
    const callStr = desc.args({ client, agent: targetAgent, skills: skillsForTarget, projectPath, prompt: effPrompt, taskArg, taskDir, worktreePath: resolvedWt });
    return [
      '## Spawn (mandatory)',
      `Spawn \`${targetAgent}\` via \`${callStr}\` (CLI fallback: \`${cliBase}\`).`
    ].join('\n');
  }
  return JSON.stringify(
    buildUnsupportedSpawnPayload(client, (desc && desc.error) || `Unsupported harness "${client || 'unknown'}" for native spawning.`)
  );
}

type ParallelDispatch = {
  agent?: string;
  name?: string;
  task?: string;
  prompt?: string;
  skills?: string[] | string;
  domain?: string;
  phase?: string;
  worktree_path?: string | null;
  worktree?: string | { worktree_path?: string } | null;
};

function buildParallelSpawnDirective(input: {
  client?: string;
  dispatches?: ParallelDispatch[];
  taskDir?: string | null;
  projectPath?: string | null;
  piSubagentSupported?: boolean;
  home?: string;
  agentDir?: string;
  settingsPath?: string;
  languageAnchor?: string | null;
} = {}): string {
  const { client, dispatches = [], taskDir = null, projectPath = null,
    piSubagentSupported, home, agentDir, settingsPath, languageAnchor } = input;
  if (!Array.isArray(dispatches) || dispatches.length === 0) return '';
  const validDispatches = dispatches.filter((d) => {
    const ag = _normalizeSubagentName(d.agent || d.name || '');
    return ag && ag !== 'sannin';
  });
  if (validDispatches.length === 0) return '';

  const skillAuthz = require('@konoha/domain');
  for (const d of validDispatches) {
    const ag = _safeAgentToken(d.agent || d.name);
    const requested = Array.isArray(d.skills) ? d.skills : (d.skills ? [d.skills] : []);
    const denied = requested.filter((s) => !skillAuthz.authorizeSkillAccess({ skillName: s, agentName: ag }).authorized);
    if (denied.length > 0) {
      return JSON.stringify(
        skillAuthz.authorizationDeniedResult(
          {
            identity: ag,
            reason: `Parallel delegation to @${ag} requested red skill(s) ${denied.map((s) => `"${s}"`).join(', ')}; red skills may only be delegated to @akatsuki.`
          },
          denied[0]
        )
      );
    }
  }

  const resolveOpts: SpawnOptions = {};
  if (typeof piSubagentSupported === 'boolean') resolveOpts.piSubagentSupported = piSubagentSupported;
  if (home) resolveOpts.home = home;
  if (agentDir) resolveOpts.agentDir = agentDir;
  if (settingsPath) resolveOpts.settingsPath = settingsPath;

  const desc = resolveSpawnDescriptor(client, resolveOpts);
  if (!desc || !desc.supported || !desc.tool || typeof desc.args !== 'function') {
    return JSON.stringify(
      buildUnsupportedSpawnPayload(client, (desc && desc.error) || `Unsupported harness "${client || 'unknown'}" for native parallel spawning.`)
    );
  }

  const lines: string[] = [
    '## Parallel Spawn Wave (mandatory concurrent execution)',
    `Launch all ${validDispatches.length} independent worker subagents CONCURRENTLY (do NOT run them sequentially; @sannin acts strictly as router):`,
    ...(languageAnchor ? [`- Language Contract: ${languageAnchor}`] : [])
  ];

  for (const d of validDispatches) {
    const ag = _safeAgentToken(d.agent || d.name);
    const wtPath = d.worktree_path || (typeof d.worktree === 'string' ? d.worktree : d.worktree?.worktree_path) || null;
    const taskArg = spawnTaskArg(d.task || d.prompt || '', wtPath);
    const callStr = desc.args({ client, agent: ag, projectPath, prompt: d.task || d.prompt || '', taskArg, worktreePath: wtPath });
    lines.push(`- **@${ag}** (${d.domain || d.phase || 'slice'}): \`${callStr}\`${wtPath ? ` [Worktree: \`${wtPath}\`]` : ''}`);
  }

  const agentNames = validDispatches.map((d) => _safeAgentToken(d.agent || d.name));
  const cliParallelTask = _shellQuotePosix(`Execute the ${agentNames.join(', ')} slice(s) of the current task as independent workstreams.`);
  const clientFlag = _cliFallbackClientFlag(desc.client || client);
  const cliParallel = `rtk konoha run-agent --parallel --agents ${agentNames.join(',')}${clientFlag} --task ${cliParallelTask} --execute${taskDir ? ` --task-dir ${_shellQuotePosix(taskDir)} --auto-report` : ''}`;
  lines.push(`- **CLI Parallel Batch Fallback**: \`${cliParallel}\``);
  lines.push('Wait for all parallel branches to complete and report via `konoha.report_from_agent` before advancing.');
  return lines.join('\n');
}

function buildAdvisorStartupDirective(input: {
  client?: string;
  projectPath?: string | null;
  taskDir?: string | null;
  piSubagentSupported?: boolean;
  home?: string;
  agentDir?: string;
  settingsPath?: string;
} = {}): Record<string, unknown> {
  const { client, projectPath = null, taskDir = null,
    piSubagentSupported, home, agentDir, settingsPath } = input;
  const { buildClientSteerCall } = require('../workflow/kage-reviewer/advisor_steering');
  const resolveOpts: SpawnOptions = {};
  if (typeof piSubagentSupported === 'boolean') resolveOpts.piSubagentSupported = piSubagentSupported;
  if (home) resolveOpts.home = home;
  if (agentDir) resolveOpts.agentDir = agentDir;
  if (settingsPath) resolveOpts.settingsPath = settingsPath;

  const desc = resolveSpawnDescriptor(client, resolveOpts);
  const advisorPrompt = 'Idle @advisor: watch Plan/TODO/Goals.';
  const taskArg = spawnTaskArg(advisorPrompt, null);
  // `--execute` is load-bearing: without it `run-agent` only prints another
  // spawn directive, so the harnesses that fall back here (pi, gemini,
  // universal, cli) would be handed a command that never starts a supervisor.
  // `--idle` supplies the task text for an advisor, so no `--task` is needed.
  const advisorClientFlag = _cliFallbackClientFlag(desc.client || client);
  const cliFallback = `rtk konoha run-agent --agent advisor --idle${advisorClientFlag} --execute`;
  const sampleSteer = buildClientSteerCall({
    client: client || 'universal',
    targetAgent: '<drifting-agent>',
    directive: '[ADVISOR STEER] Realign with Plan/TODO/Goals.',
    piSubagentSupported: resolveOpts.piSubagentSupported
  });

  if (desc && desc.supported && desc.tool && typeof desc.args === 'function') {
    const isUniversalCli = desc.client === 'universal' || desc.client === 'cli';
    const callStr = isUniversalCli
      ? cliFallback
      : desc.args({
          client,
          agent: 'advisor',
          skills: [],
          projectPath,
          prompt: advisorPrompt,
          taskArg,
          taskDir,
          worktreePath: null
        });
    return {
      agent: 'advisor',
      state: 'idle',
      mode: 'realtime-idle',
      started_from_beginning: true,
      review_scope: 'all_agents',
      watch_targets: ['plan', 'todo', 'goals'],
      supported_native: true,
      client: desc.client,
      tool: desc.tool,
      spawn_call: callStr,
      cli_fallback: cliFallback,
      steer_protocol: sampleSteer
    };
  }

  return {
    agent: 'advisor',
    state: 'idle',
    mode: 'realtime-idle',
    started_from_beginning: true,
    review_scope: 'all_agents',
    watch_targets: ['plan', 'todo', 'goals'],
    supported_native: false,
    client: client || 'unknown',
    tool: null,
    spawn_call: null,
    cli_fallback: cliFallback,
    steer_protocol: sampleSteer
  };
}

function buildDirectSteerDirective(options: Record<string, unknown> = {}): unknown {
  const { buildClientSteerCall } = require('../workflow/kage-reviewer/advisor_steering');
  return buildClientSteerCall(options);
}

module.exports = {
  SPAWNABLE_SUBAGENTS,
  SUPERVISOR_SUBAGENTS,
  isSpawnableSubagent,
  isSpawnableAdvisor,
  CLIENT_SPAWN,
  buildUnsupportedSpawnPayload,
  resolveSpawnDescriptor,
  buildSpawnDirective,
  buildParallelSpawnDirective,
  buildAdvisorStartupDirective,
  buildDirectSteerDirective
};
