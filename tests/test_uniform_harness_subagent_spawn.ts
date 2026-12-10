#!/usr/bin/env node
// DB isolation: keep workflow and spawner state inside test temp directories.
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');

const { reviewRouter } = require('../dist/src/mcp/langgraph/edges/router');
const { KonohaWorkflowState } = require('../dist/src/mcp/langgraph/state');
const { buildKonohaGraph } = require('../dist/src/mcp/langgraph');
const { executeNode } = require('../dist/src/mcp/langgraph/nodes/execute');
const { saveWorkflowStatus } = require('../dist/src/mcp/workflow_common');
const { _parseRunAgentArgs } = require('../dist/bin/commands/run_agent');
const {
  SPAWNABLE_SUBAGENTS,
  CLIENT_SPAWN,
  isSpawnableSubagent,
  buildSpawnDirective,
  buildParallelSpawnDirective,
  buildAdvisorStartupDirective
} = require('../dist/src/mcp/lazy_subagent');
const {
  validateSpawnCapability,
  buildRawHarnessInvocation,
  buildChildEnv,
  canonicalClientKey
} = require('../dist/src/mcp/subagent_spawner');
const { isReadOnlyAgent } = require('@konoha/domain').agentFileSafety;
const { evaluateProjectMcpGuardrail } = require('../dist/src/project_konoha_mcp_guardrail');

const ALL_HARNESS_CLIENTS = ['antigravity', 'claude', 'codex', 'cursor', 'opencode', 'commandcode', 'pi', 'omp'];
const ALL_NON_GENIN_NINJAS = ['anbu', 'jonin', 'kage', 'chunin', 'akatsuki', 'tokubetsu-jonin', 'yamanaka'];

function withTempEnv(patch: Record<string, string | undefined>, fn: () => Promise<void> | void): Promise<void> | void {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(patch)) {
    prev[key] = process.env[key];
    if (patch[key] === undefined) delete process.env[key];
    else process.env[key] = patch[key];
  }
  const restore = (): void => {
    for (const key of Object.keys(prev)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(restore);
    }
    restore();
    return;
  } catch (err) {
    restore();
    throw err;
  }
}

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_non_agy_spawn_'));
  try {
    console.log('Running test_uniform_harness_subagent_spawn...');

    // reviewRouter routes delegationPending=true to node_dispatch above gateVerdict checks
    assert.strictEqual(reviewRouter({ delegationPending: true }), 'node_dispatch');
    assert.strictEqual(reviewRouter({ delegationPending: true, gateVerdict: 'remediate' }), 'node_dispatch');
    assert.strictEqual(reviewRouter({ delegationPending: false, gateVerdict: 'remediate' }), 'node_remediate');
    assert.strictEqual(reviewRouter({ delegationPending: false, gateVerdict: 'pass' }), 'node_complete');
    assert.ok('delegationPending' in KonohaWorkflowState.spec, 'KonohaWorkflowState must preserve delegationPending');
    assert.ok(buildKonohaGraph(), 'Compiled Konoha LangGraph must support node_review -> node_dispatch edge');
    console.log('  ✓ 1. reviewRouter & KonohaWorkflowState route delegationPending to node_dispatch');

    // executeNode invokes the spawner uniformly for every supported harness client
    for (const client of ALL_HARNESS_CLIENTS) {
      const taskDir = path.join(tmpRoot, `exec_${client}`);
      fs.mkdirSync(taskDir, { recursive: true });
      const captured: Array<Record<string, unknown>> = [];
      saveWorkflowStatus(taskDir, {
        task_id: `t_${client}`,
        client,
        project_path: REPO_ROOT,
        phase: 'execute',
        tasks: [{ id: `slice_${client}`, agent: 'anbu', task: `Run ${client} slice`, status: 'pending' }],
        completed_dispatches: []
      });

      const execRes = await executeNode({
        taskDir,
        projectPath: REPO_ROOT,
        client,
        subagentSpawner: async (opts: Record<string, unknown>) => {
          captured.push(opts);
          return { ok: true, status: 'completed', spawn_state: 'completed', client: opts.client, agent: opts.agent, child_pid: 42424 };
        }
      }, {});

      assert.strictEqual(captured.length, 1, `executeNode must invoke spawner for ${client}`);
      assert.strictEqual(captured[0].client, client);
      assert.strictEqual(captured[0].execute, true);
      assert.strictEqual(execRes.spawnPending, false);
      assert.strictEqual(execRes.delegationPending, false);
      assert.strictEqual(execRes.status.tasks[0].status, 'completed');
      assert.strictEqual(execRes.status.tasks[0].spawn_state, 'completed');
      assert.strictEqual(execRes.status.tasks[0].result.child_execution_verified, true);
    }

    // Also test live KONOHA_AUTO_SPAWN=1 with fake executable harness binary (zero LLM quota)
    const liveBinDir = path.join(tmpRoot, 'live_claude_bin');
    fs.mkdirSync(liveBinDir, { recursive: true });
    const fakeClaude = path.join(liveBinDir, process.platform === 'win32' ? 'claude.cmd' : 'claude');
    fs.writeFileSync(
      fakeClaude,
      process.platform === 'win32'
        ? '@echo off\r\necho {"type":"result","status":"completed","summary":"fake claude ok"}\r\n'
        : '#!/bin/sh\necho \'{"type":"result","status":"completed","summary":"fake claude ok"}\'\n',
      { mode: 0o755 }
    );
    const liveTaskDir = path.join(tmpRoot, 'exec_live_claude');
    fs.mkdirSync(liveTaskDir, { recursive: true });
    saveWorkflowStatus(liveTaskDir, {
      task_id: 't_live_claude',
      client: 'claude',
      project_path: REPO_ROOT,
      phase: 'execute',
      tasks: [{ id: 'slice_live_claude', agent: 'genin', task: 'Inspect module read-only', status: 'pending' }],
      completed_dispatches: []
    });
    await withTempEnv(
      {
        PATH: `${liveBinDir}${path.delimiter}${process.env.PATH || ''}`,
        KONOHA_AUTO_SPAWN: '1',
        KONOHA_DISABLE_AUTO_SPAWN: undefined
      },
      async () => {
        const liveRes = await executeNode({ taskDir: liveTaskDir, projectPath: REPO_ROOT, client: 'claude' }, {});
        assert.strictEqual(liveRes.spawnPending, false);
        assert.strictEqual(liveRes.status.tasks[0].status, 'completed');
        assert.strictEqual(liveRes.status.tasks[0].result.child_execution_verified, true);
        assert.strictEqual(liveRes.status.tasks[0].result.client, 'claude');
        assert.strictEqual(liveRes.status.tasks[0].result.read_only_enforced, true);
      }
    );

    // Disabled / missing binary falls back cleanly to directive_only with --client <resolvedClient>
    const emptyBinDir = path.join(tmpRoot, 'empty_bin');
    fs.mkdirSync(emptyBinDir, { recursive: true });
    const fallbackDir = path.join(tmpRoot, 'exec_fallback_codex');
    fs.mkdirSync(fallbackDir, { recursive: true });
    saveWorkflowStatus(fallbackDir, {
      task_id: 't_fallback',
      client: 'codex',
      project_path: REPO_ROOT,
      phase: 'execute',
      tasks: [{ id: 'slice_fb', agent: 'anbu', task: 'Fallback check', status: 'pending' }],
      completed_dispatches: []
    });
    await withTempEnv(
      { PATH: emptyBinDir, KONOHA_DISABLE_AUTO_SPAWN: '1', KONOHA_AUTO_SPAWN: undefined },
      async () => {
        const fbRes = await executeNode({ taskDir: fallbackDir, projectPath: REPO_ROOT, client: 'codex' }, {});
        assert.strictEqual(fbRes.spawnPending, true);
        assert.strictEqual(fbRes.status.tasks[0].spawn_state, 'directive_only');
        assert.ok(String(fbRes.status.tasks[0].spawn_directive).includes('--client codex'));
      }
    );
    console.log('  ✓ 2. All 8 harness clients auto-spawn & verify children through one path, with clean fallback');

    // run-agent --client & validateSpawnCapability never hijack to omp; read-only flags/env enforced
    assert.strictEqual(_parseRunAgentArgs(['--agent', 'genin', '--client', 'claude', '--task', 'audit', '--execute']).client, 'claude');
    assert.strictEqual(_parseRunAgentArgs(['--agent', 'chunin', '--client=codex', '--task', 'search', '--execute']).client, 'codex');

    const onlyOmpBin = path.join(tmpRoot, 'only_omp_bin');
    fs.mkdirSync(onlyOmpBin, { recursive: true });
    fs.writeFileSync(
      path.join(onlyOmpBin, process.platform === 'win32' ? 'omp.cmd' : 'omp'),
      process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n',
      { mode: 0o755 }
    );
    // Resolution also searches absolute user bin dirs, so an empty PATH alone no
    // longer means "claude is absent": pin HOME to a bare directory, or a real
    // ~/.local/bin/claude on the host would satisfy the lookup.
    const emptyHome = path.join(tmpRoot, 'empty_home');
    fs.mkdirSync(emptyHome, { recursive: true });
    const bareEnv = {
      PATH: onlyOmpBin,
      HOME: emptyHome,
      USERPROFILE: emptyHome,
      ACTIVE_CLIENT: undefined,
      KONOHA_CLIENT: undefined
    };
    await withTempEnv(bareEnv, () => {
      const claudeCap = validateSpawnCapability('claude', { execute: true });
      assert.strictEqual(claudeCap.ok, false, 'claude capability must fail closed instead of hijacking to omp');
      assert.strictEqual(claudeCap.client, 'claude');
      assert.strictEqual(claudeCap.payload?.error_code, 'HARNESS_BINARY_NOT_FOUND');

      const t0 = Date.now();
      const cliRun = spawnSync(
        process.execPath,
        [CLI_PATH, 'run-agent', '--agent', 'genin', '--client', 'claude', '--task', 'Check no hijack', '--execute'],
        { encoding: 'utf8', env: { ...process.env, PATH: onlyOmpBin, HOME: emptyHome, USERPROFILE: emptyHome }, timeout: 10000 }
      );
      const elapsedMs = Date.now() - t0;
      assert.strictEqual(cliRun.status, 1, 'run-agent --client claude must fail instead of falling back to omp');
      assert.ok(elapsedMs < 5000, `missing binary must fail fast (< 5000ms), took ${elapsedMs}ms`);
      const parsedCli = JSON.parse(cliRun.stdout.trim());
      assert.strictEqual(parsedCli.client, 'claude');
      assert.strictEqual(parsedCli.error_code, 'HARNESS_BINARY_NOT_FOUND');
    });

    // Read-only propagation for both genin and chunin, plus guardrail enforcement
    assert.strictEqual(isReadOnlyAgent('genin'), true);
    assert.strictEqual(isReadOnlyAgent('chunin'), true);
    assert.strictEqual(isReadOnlyAgent('advisor'), true);
    assert.strictEqual(isReadOnlyAgent('anbu'), false);

    for (const roAgent of ['genin', 'chunin']) {
      const envRo = buildChildEnv(roAgent, REPO_ROOT, REPO_ROOT, 'claude');
      assert.strictEqual(envRo.KONOHA_READONLY, '1');
      assert.strictEqual(envRo.KONOHA_READ_ONLY, '1');

      const codexRo = buildRawHarnessInvocation('codex', { agent: roAgent, prompt: 'inspect', readOnly: true });
      assert.ok(codexRo && codexRo.args.includes('--sandbox') && codexRo.args.includes('read-only'));
      const claudeRo = buildRawHarnessInvocation('claude', { agent: roAgent, prompt: 'inspect', readOnly: true });
      assert.ok(claudeRo && claudeRo.args.includes('--disallowedTools'));
    }
    const envAnbu = buildChildEnv('anbu', REPO_ROOT, REPO_ROOT, 'claude');
    assert.strictEqual(envAnbu.KONOHA_READONLY, '0');
    assert.strictEqual(envAnbu.KONOHA_READ_ONLY, '0');

    // Guardrail blocks write tools for chunin and KONOHA_READ_ONLY=1 / KONOHA_READONLY=1 across harnesses
    for (const harness of ['pi', 'cursor', 'commandcode', 'opencode', 'omp']) {
      const chuninDeny = evaluateProjectMcpGuardrail(
        { tool_name: 'edit_file', tool_input: { Path: path.join(REPO_ROOT, 'src', 'server.ts') }, cwd: REPO_ROOT },
        { harness, agent: 'chunin' }
      );
      assert.strictEqual(chuninDeny.allowed, false, `${harness} must block chunin write tool`);
      assert.strictEqual(chuninDeny.code, 'READ_ONLY_AGENT_WRITE_DENIED');

      const chuninShellDeny = evaluateProjectMcpGuardrail(
        { tool_name: 'Bash', tool_input: { command: 'rtk bash -c "touch pwn"' }, cwd: REPO_ROOT },
        { harness, agent: 'chunin' }
      );
      assert.strictEqual(chuninShellDeny.allowed, false, `${harness} must block chunin shell tool`);
      assert.strictEqual(chuninShellDeny.code, 'READ_ONLY_AGENT_WRITE_DENIED');

      await withTempEnv({ KONOHA_READ_ONLY: '1', KONOHA_READONLY: undefined, KONOHA_CHILD_AGENT: undefined }, () => {
        const envDeny = evaluateProjectMcpGuardrail(
          { tool_name: 'write_file', tool_input: { Path: path.join(REPO_ROOT, 'src', 'server.ts') }, cwd: REPO_ROOT },
          { harness }
        );
        assert.strictEqual(envDeny.allowed, false, `${harness} must block writes when KONOHA_READ_ONLY=1`);
        assert.strictEqual(envDeny.code, 'READ_ONLY_AGENT_WRITE_DENIED');
      });

      await withTempEnv({ KONOHA_READ_ONLY: undefined, KONOHA_READONLY: '1', KONOHA_CHILD_AGENT: undefined }, () => {
        const legacyEnvDeny = evaluateProjectMcpGuardrail(
          { tool_name: 'write', tool_input: { Path: path.join(REPO_ROOT, 'src', 'server.ts') }, cwd: REPO_ROOT },
          { harness }
        );
        assert.strictEqual(legacyEnvDeny.allowed, false, `${harness} must block writes when KONOHA_READONLY=1`);
        assert.strictEqual(legacyEnvDeny.code, 'READ_ONLY_AGENT_WRITE_DENIED');
      });
    }
    await withTempEnv({ KONOHA_READ_ONLY: undefined, KONOHA_READONLY: undefined, KONOHA_CHILD_AGENT: undefined }, () => {
      const anbuAllow = evaluateProjectMcpGuardrail(
        { tool_name: 'edit_file', tool_input: { Path: path.join(REPO_ROOT, 'src', 'server.ts') }, cwd: REPO_ROOT },
        { harness: 'omp', agent: 'anbu' }
      );
      assert.strictEqual(anbuAllow.allowed, true, 'Writable @anbu must still be allowed when not read-only');
    });
    console.log('  ✓ 3. --client preserved across CLI fallback & spawner; read-only enforced for genin & chunin');

    // Agent alias normalization across all 9 ninjas (@ prefix and underscore_aliases)
    for (const ninja of ['genin', ...ALL_NON_GENIN_NINJAS]) {
      const underscoreForm = ninja.replace(/-/g, '_');
      assert.strictEqual(isSpawnableSubagent(ninja), true, `${ninja} must be spawnable`);
      assert.strictEqual(isSpawnableSubagent(`@${ninja}`), true, `@${ninja} must be spawnable`);
      assert.strictEqual(isSpawnableSubagent(underscoreForm), true, `${underscoreForm} must be spawnable`);
      assert.strictEqual(isSpawnableSubagent(`@${underscoreForm}`), true, `@${underscoreForm} must be spawnable`);
      assert.strictEqual(isSpawnableSubagent(`mcp_${underscoreForm}`), true, `mcp_${underscoreForm} must be spawnable`);
    }
    assert.strictEqual(isSpawnableSubagent('tokubetsu_jonin'), true);
    assert.strictEqual(isSpawnableSubagent('@anbu'), true);
    assert.strictEqual(isSpawnableSubagent('sannin'), false);
    assert.strictEqual(isSpawnableSubagent('@sannin'), false);
    assert.strictEqual(SPAWNABLE_SUBAGENTS.length, 8);

    const claudeDir = buildSpawnDirective({ client: 'claude', agent: '@tokubetsu_jonin', prompt: 'Write docs' });
    assert.ok(claudeDir.includes('subagent_type="tokubetsu-jonin"'));
    assert.ok(claudeDir.includes('--agent tokubetsu-jonin --client claude --task'));
    const parallelDir = buildParallelSpawnDirective({
      client: 'codex',
      dispatches: [
        { agent: '@anbu', task: 'Fix API' },
        { agent: 'tokubetsu_jonin', task: 'Document API' }
      ]
    });
    assert.ok(parallelDir.includes('--agents anbu,tokubetsu-jonin --client codex --task'));
    assert.ok(String(buildAdvisorStartupDirective({ client: 'claude' }).cli_fallback).includes('--client claude'));
    console.log('  ✓ 4. @ and underscore agent alias normalization & --client CLI fallback verified');

    // HARD UNIFORMITY: one open-harness path, no client identity branch.
    // Pi is pinned with `piSubagentSupported: true` here because its CLI
    // fallback exists only when the `pi-subagents` extension is installed;
    // reading the live host extension state caused CI shards without it to fail.
    for (const client of ALL_HARNESS_CLIENTS) {
      const dir = buildSpawnDirective({ client, agent: 'anbu', prompt: 'Inspect fix', piSubagentSupported: true });
      assert.ok(dir.includes(`--client ${client}`), `${client} directive must carry its own --client flag`);
    }
    // Pi without the extension must report the capability gap, naming itself, and
    // must not hand out a command at all (there is nothing to fall back to).
    const piNoExt = buildSpawnDirective({ client: 'pi', agent: 'anbu', prompt: 'Inspect fix', piSubagentSupported: false });
    const piPayload = JSON.parse(piNoExt);
    assert.strictEqual(piPayload.client, 'pi', 'pi without its extension must name itself in the payload');
    assert.strictEqual(piPayload.supported, false);
    assert.ok(/pi-subagents/.test(String(piPayload.action)), 'the payload must say how to gain pi subagent support');
    assert.ok(!piNoExt.includes('--client'), 'no CLI fallback is offered, so no --client flag may appear');
    // `agy` is the Antigravity headless binary name, not a second identity: the
    // alias must resolve to the same client key everywhere, otherwise a set
    // membership check passes while capability lookup fails and the client
    // silently drops back to directive-only.
    assert.strictEqual(canonicalClientKey('agy'), 'antigravity');
    assert.strictEqual(canonicalClientKey('AGY'), 'antigravity');
    assert.strictEqual(canonicalClientKey('claudecode'), 'claude');
    assert.strictEqual(canonicalClientKey('pi-dev'), 'pi');
    assert.strictEqual(validateSpawnCapability('agy', { execute: true }).client, 'antigravity');
    assert.ok(
      String(buildSpawnDirective({ client: 'agy', agent: 'anbu', prompt: 'Inspect fix' })).includes('--client antigravity'),
      'agy alias must carry the canonical --client antigravity flag'
    );
    assert.strictEqual(CLIENT_SPAWN.antigravity.tool, 'invoke_subagent');
    assert.strictEqual(CLIENT_SPAWN.antigravity.headlessBin, 'agy');
    const agyDirective = buildSpawnDirective({ client: 'antigravity', agent: 'anbu', prompt: 'Inspect fix', taskDir: '/tmp/task-agy' });
    assert.ok(agyDirective.includes('define_subagent("anbu",write)'));
    assert.ok(agyDirective.includes('invoke_subagent({ TypeName: "anbu"'));
    assert.ok(agyDirective.includes('rtk konoha run-agent'));
    assert.ok(agyDirective.includes("--task-dir '/tmp/task-agy' --auto-report"));
    assert.ok(String(buildAdvisorStartupDirective({ client: 'antigravity' }).cli_fallback).includes('--client antigravity'));

    // Antigravity is an open harness too: the injected spawner is used exactly like the other seven
    for (const agyClient of ['antigravity', 'agy']) {
      const agyTaskDir = path.join(tmpRoot, `exec_${agyClient}`);
      fs.mkdirSync(agyTaskDir, { recursive: true });
      let spyCalls = 0;
      saveWorkflowStatus(agyTaskDir, {
        task_id: `t_${agyClient}`,
        client: agyClient,
        project_path: REPO_ROOT,
        phase: 'execute',
        tasks: [{ id: `slice_${agyClient}`, agent: 'anbu', task: 'Run uniform slice', status: 'pending' }],
        completed_dispatches: []
      });
      const agyRes = await executeNode({
        taskDir: agyTaskDir,
        projectPath: REPO_ROOT,
        client: agyClient,
        subagentSpawner: async () => {
          spyCalls += 1;
          return { ok: true, status: 'completed', spawn_state: 'completed' };
        }
      }, {});
      assert.strictEqual(spyCalls, 1, `${agyClient} must use the same injected spawner as every other client`);
      assert.strictEqual(agyRes.spawnPending, false);
      assert.strictEqual(agyRes.status.tasks[0].status, 'completed');
      assert.strictEqual(agyRes.status.tasks[0].spawn_state, 'completed');
    }
    console.log('  ✓ 5. Antigravity runs through the identical open-harness path (no client split)');
    console.log('\nAll test_uniform_harness_subagent_spawn tests passed cleanly!');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('test_uniform_harness_subagent_spawn failed:', err);
  process.exit(1);
});
