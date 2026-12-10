#!/usr/bin/env node
'use strict';

/**
 * Slice A regression tests covering:
 *  1. Unhandled child.stdin EPIPE crash on fast-exiting child
 *  2. String worktree preservation & no duplicate spawnDirective in systemPrompt
 *  3. POSIX process-group kill & non-swallowing parent shutdown hooks
 *  4. Prompt-budget compaction, multibyte UTF-8 clamp, retrievalOptions forwarding, and isKonohaRepository gating
 *  5. Routing & keyword scoring (declarative bug symptoms, blocked_skills separation, /@ninja, lowercase prefixes, small-fix priority, sanitized workstreams, slice context/constraints merge)
 *  6. Client harness spawning (canonicalClientKey aliases, Antigravity Workspace, pathEnv forwarding, Claude 404 multi-fallback retry, steer dedupe + post-spawn ack, role header fallback, Windows multiline stdin)
 */

require('./helpers/isolate_db.ts');
require('./helpers/seed_agents.ts');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const spawner = require('../dist/src/mcp/subagent_spawner');
const harness = require('../dist/src/mcp/subagent_spawner_harness');
const lazy = require('../dist/src/mcp/lazy_subagent');
const toolContract = require('../dist/src/mcp/subagent_tool_contract');
const runner = require('../dist/src/mcp/memory_subagent_runner');
const scoring = require('../dist/src/mcp/sannin_keyword_scoring');
const sanninRouter = require('../dist/src/mcp/sannin_router');
const routing = require('../dist/src/mcp/workflow_sannin_routing');
const dispatch = require('../dist/src/mcp/workflow_sannin_dispatch');
const steering = require('../dist/src/workflow/kage-reviewer/advisor_steering');
const { getDb } = require('../dist/src/db');

function makeTmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('1. Fast-exiting child does not crash with unhandled child.stdin EPIPE', async () => {
  const tmpDir = makeTmpDir('slice-a-epipe-');
  try {
    const fastExitBin = writeFakeCli(tmpDir, 'fast-exit', { nodeScript: 'process.exit(0);\n' });
    const res = await spawner.spawnSubagent({
      agent: 'anbu',
      client: 'claude',
      task: 'quick check',
      fullPrompt: 'x'.repeat(32 * 1024),
      projectPath: tmpDir,
      cwd: tmpDir,
      execute: true,
      harnessBin: fastExitBin
    });
    assert.equal(res.ok, true, `fast-exiting child should resolve cleanly: ${JSON.stringify(res)}`);
  } finally {
    tryRmSyncWithRetry(tmpDir, { label: 'slice-a-epipe' });
  }
});

test('2. String worktree is preserved in lazy_subagent & runner, and spawnDirective is not duplicated in instructions', () => {
  const wt = '/tmp/konoha-wt-string-probe';
  const single = lazy.buildSpawnDirective({ client: 'claude', agent: 'anbu', prompt: 'Fix auth', worktree: wt });
  assert.ok(single.includes(wt), `single directive must preserve string worktree: ${single}`);
  assert.ok(single.includes(`--cwd '${wt}'`), `CLI fallback must include --cwd for string worktree: ${single}`);

  const parallel = lazy.buildParallelSpawnDirective({
    client: 'claude',
    dispatches: [
      { agent: 'anbu', task: 'Fix backend', worktree: wt },
      { agent: 'jonin', task: 'Fix frontend', worktree: '/tmp/konoha-wt-fe' }
    ]
  });
  assert.ok(parallel.includes(wt), 'parallel directive must preserve string worktree');
  assert.ok(parallel.includes('/tmp/konoha-wt-fe'), 'parallel directive must preserve second string worktree');

  const tmpDir = makeTmpDir('slice-a-runner-wt-');
  try {
    const res = JSON.parse(runner.runMcpAgent('anbu', {
      task: 'Fix token validation',
      projectPath: tmpDir,
      client: 'claude',
      worktree: wt
    }));
    assert.equal(res.status, 'ready');
    assert.equal(res.worktree_path, wt);
    assert.ok(res.spawn_directive && res.spawn_directive.includes(wt), 'runner spawn_directive must carry worktreePath');
    assert.ok(!res.instructions.includes('## Spawn (mandatory)'), 'runner instructions must not duplicate spawn directive');
  } finally {
    tryRmSyncWithRetry(tmpDir, { label: 'slice-a-runner-wt' });
  }
});

test('3. POSIX process-group kill terminates grandchildren on timeout and does not hang on open pipe FDs', async () => {
  if (process.platform === 'win32') return;
  const tmpDir = makeTmpDir('slice-a-pgkill-');
  const pidFile = path.join(tmpDir, 'grandchild.pid');
  try {
    const scriptBin = writeFakeCli(tmpDir, 'spawn-grandchild', {
      nodeScript: `
      const fs = require('node:fs');
      const { spawn } = require('node:child_process');
      const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000);'], { stdio: 'inherit' });
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(grand.pid));
      setInterval(() => {}, 10000);
    `
    });
    const started = Date.now();
    const res = await spawner.spawnSubagent({
      agent: 'anbu',
      client: 'claude',
      task: 'hang with grandchild',
      projectPath: tmpDir,
      cwd: tmpDir,
      execute: true,
      harnessBin: scriptBin,
      timeoutMs: 350,
      killGraceMs: 100
    });
    const elapsed = Date.now() - started;
    assert.equal(res.ok, false);
    assert.equal(res.timed_out, true);
    assert.ok(elapsed < 4000, `timed out spawn must not hang on open pipe FD (elapsed=${elapsed}ms)`);
    if (fs.existsSync(pidFile)) {
      const grandPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      if (Number.isInteger(grandPid) && grandPid > 1) {
        await new Promise((r) => setTimeout(r, 200));
        let alive = false;
        try {
          process.kill(grandPid, 0);
          // On Linux inside PID namespaces, a dead zombie still responds to signal 0
          // until PID 1 reaps it; treat 'Z' (zombie) in /proc/<pid>/stat as terminated.
          if (fs.existsSync(`/proc/${grandPid}/stat`)) {
            const statFields = fs.readFileSync(`/proc/${grandPid}/stat`, 'utf8').split(' ');
            alive = statFields[2] !== 'Z';
          } else {
            alive = true;
          }
        } catch {
          alive = false;
        }
        if (alive) {
          try { process.kill(grandPid, 'SIGKILL'); } catch { /* ignore */ }
        }
        assert.equal(alive, false, `grandchild PID ${grandPid} must be killed with process group`);
      }
    }
  } finally {
    tryRmSyncWithRetry(tmpDir, { label: 'slice-a-pgkill' });
  }
});

test('3b. Parent shutdown hooks re-signal SIGTERM instead of swallowing it', () => {
  if (process.platform === 'win32') return;
  const tmpDir = makeTmpDir('slice-a-sigterm-');
  try {
    const sleeper = writeFakeCli(tmpDir, 'sleeper', { nodeScript: 'setInterval(() => {}, 10000);\n' });
    const parentScript = `
      const spawner = require(${JSON.stringify(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'subagent_spawner.js'))});
      spawner.spawnSubagent({
        agent: 'anbu',
        client: 'claude',
        task: 'sleep',
        projectPath: ${JSON.stringify(tmpDir)},
        cwd: ${JSON.stringify(tmpDir)},
        execute: true,
        harnessBin: ${JSON.stringify(sleeper)},
        timeoutMs: 15000
      });
      setTimeout(() => process.kill(process.pid, 'SIGTERM'), 250);
    `;
    const run = spawnSync(process.execPath, ['-e', parentScript], { encoding: 'utf8', timeout: 5000 });
    assert.equal(run.signal, 'SIGTERM', `parent must terminate with SIGTERM, not swallow it (status=${run.status}, signal=${run.signal})`);
  } finally {
    tryRmSyncWithRetry(tmpDir, { label: 'slice-a-sigterm' });
  }
});

test('4. Compact MCP block, multibyte UTF-8 clamp, retrievalOptions forwarding, and isKonohaRepository gating', () => {
  const attached = toolContract.buildSubagentMcpBlock('omp', 'anbu', { mcpAttached: true });
  assert.ok(Buffer.byteLength(attached, 'utf8') < 1800, `MCP block should be compact (<1800B), got ${Buffer.byteLength(attached, 'utf8')}B`);

  const tmpDir = makeTmpDir('slice-a-budget-');
  try {
    const cjkTask = '修正認証エラー確認テスト'.repeat(400); // ~12KB UTF-8, ~4400 UTF-16 chars
    const externalRes = JSON.parse(runner.runMcpAgent('anbu', {
      task: cjkTask,
      projectPath: tmpDir,
      client: 'universal'
    }));
    assert.equal(externalRes.status, 'ready');
    assert.ok(
      Buffer.byteLength(externalRes.instructions, 'utf8') <= runner.PROMPT_CEILING_BYTES,
      `multibyte prompt exceeded ceiling: ${Buffer.byteLength(externalRes.instructions, 'utf8')}B`
    );
    assert.ok(!externalRes.instructions.includes('andycungkrinx91'), 'external project must not leak Konoha git author');
    assert.ok(!externalRes.instructions.includes('port 19999'), 'external project must not leak Konoha proxy port 19999');

    const konohaRes = JSON.parse(runner.runMcpAgent('anbu', {
      task: 'Inspect router logic',
      projectPath: REPO_ROOT,
      client: 'universal'
    }));
    assert.ok(konohaRes.instructions.includes('andycungkrinx91'), 'Konoha repo must retain local author rule');
    assert.ok(konohaRes.instructions.includes('port 19999'), 'Konoha repo must retain proxy port rule');

    const prep = runner._prepareAgentRun('genin', {
      task: 'Find auth handlers',
      projectPath: tmpDir,
      retrievalOptions: { maxHits: 2, customFlag: true }
    });
    assert.ok(!('earlyReturn' in prep && prep.earlyReturn));
    assert.deepEqual(prep.opts.retrievalOptions, { maxHits: 2, customFlag: true });
  } finally {
    tryRmSyncWithRetry(tmpDir, { label: 'slice-a-budget' });
  }
});

test('5. Routing & keyword scoring regressions', () => {
  // Declarative bug symptoms must not strip domain keywords
  const bugClean = scoring.sanitizePromptForRouting('Users cannot authenticate with OAuth in backend API');
  assert.ok(bugClean.includes('authenticate') && bugClean.includes('oauth') && bugClean.includes('backend') && bugClean.includes('api'), bugClean);
  const doesntClean = scoring.sanitizePromptForRouting("Login form doesn't submit when token did not refresh and won't retry");
  assert.ok(doesntClean.includes('login') && doesntClean.includes('submit') && doesntClean.includes('refresh') && doesntClean.includes('retry'), doesntClean);
  // Imperative exclusions still stripped
  const exclClean = scoring.sanitizePromptForRouting('Refactor API; do not create a 3d model');
  assert.ok(!exclClean.includes('3d model') && exclClean.includes('refactor'));

  // Blocked red skills separated from dropped_skills & never advertised under On-demand skills
  const conn = getDb();
  try {
    conn.prepare(`
      INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
      VALUES (?, ?, 'skill', 'red-team,offensive', '# Red Skill', 11, 1, '/tmp/red-test/SKILL.md')
    `).run('custom-db-red-skill', 'custom-db-red-skill');
    const env = sanninRouter.buildDelegationEnvelope({
      agentName: 'anbu',
      prompt: 'Fix auth bug',
      routedSkills: ['anbu-skill', 'custom-db-red-skill', 'akatsuki-skill']
    });
    assert.deepEqual(env.dropped_skills, []);
    assert.ok(env.blocked_skills.includes('custom-db-red-skill'), `DB-tagged red skill must be blocked: ${JSON.stringify(env.blocked_skills)}`);
    assert.ok(env.blocked_skills.includes('akatsuki-skill'), 'named red skill must be blocked');
    assert.ok(!env.text.includes('On-demand skills'), 'denied red skills must never appear under On-demand skills');
    assert.ok(env.text.includes('SKILL_AUTHORIZATION_DENIED'));
  } finally {
    conn.prepare('DELETE FROM skills WHERE name = ?').run('custom-db-red-skill');
    conn.close();
  }

  // /@<ninja> parsing & lowercase track prefixes & small-fix priority
  const slashAtAnbu = routing.parseKonohaCommandInvocation('/@anbu fix null pointer');
  assert.equal(slashAtAnbu.invocationMode, 'direct_subagent');
  assert.equal(slashAtAnbu.targetAgent, 'anbu');
  assert.equal(slashAtAnbu.cleanPrompt, 'fix null pointer');
  assert.equal(routing.classifyExecutionTrack('/@anbu fix null pointer'), 'fast_track');

  const slashAtKonoha = routing.parseKonohaCommandInvocation('/@konoha fix typo');
  assert.equal(slashAtKonoha.invocationMode, 'konoha_orchestrator');
  assert.equal(routing.classifyExecutionTrack('/@konoha fix typo'), 'full_sdlc');

  assert.equal(routing.classifyExecutionTrack('direct: build a fullstack app'), 'fast_track');
  assert.equal(routing.classifyExecutionTrack('[direct] refactor api'), 'fast_track');
  assert.equal(routing.classifyExecutionTrack('FAST_TRACK: build dashboard'), 'fast_track');
  assert.equal(routing.classifyExecutionTrack('FULL_SDLC: quick question'), 'full_sdlc');
  assert.equal(routing.classifyExecutionTrack('fix typo in landing page'), 'fast_track');
  assert.equal(routing.classifyExecutionTrack('bump version in dashboard'), 'fast_track');

  // detectParallelWorkstreams respects exclusions for security audit and artifact reports
  const wsNeg = routing.detectParallelWorkstreams('Refactor backend API; do not run a security audit and do not generate a PDF report');
  assert.ok(wsNeg.some((w: { agent: string }) => w.agent === 'anbu'));
  assert.ok(!wsNeg.some((w: { agent: string }) => w.agent === 'akatsuki'), 'excluded security audit must not add akatsuki');
  assert.ok(!wsNeg.some((w: { agent: string }) => w.agent === 'tokubetsu-jonin'), 'excluded PDF report must not add tokubetsu-jonin');

  // dispatchParallelSlices concatenates context/constraints & forwards owned_files/goal
  const tmpDir = makeTmpDir('slice-a-dispatch-');
  try {
    const results = dispatch.dispatchParallelSlices(
      [{
        agent: 'anbu',
        task: 'Fix endpoint',
        context: 'Slice context',
        constraints: 'Slice constraint',
        owned_files: ['src/a.ts'],
        goal: 'Fix slice A'
      }],
      {
        projectPath: tmpDir,
        client: 'universal',
        context: 'Shared context',
        constraints: 'Shared constraint'
      }
    );
    assert.equal(results.length, 1);
    const out = results[0] as { instructions?: string };
    assert.ok(out.instructions && out.instructions.includes('Shared context') && out.instructions.includes('Slice context'), 'both shared and slice context must be preserved');
    assert.ok(out.instructions && out.instructions.includes('Shared constraint') && out.instructions.includes('Slice constraint'), 'both shared and slice constraints must be preserved');
  } finally {
    tryRmSyncWithRetry(tmpDir, { label: 'slice-a-dispatch' });
  }
});

test('6. Client harness spawning: aliases, pathEnv, role header, Claude 404 multi-fallback, steer dedupe + post-spawn ack', async () => {
  // canonicalClientKey aliases
  const aliasCases: Array<[string, string]> = [
    ['claude-code', 'claude'],
    ['claudecode', 'claude'],
    ['command-code', 'commandcode'],
    ['open-code', 'opencode'],
    ['oh-my-pi', 'omp'],
    ['antigravity-cli', 'antigravity'],
    ['antigravity-ide', 'antigravity'],
    ['pi-dev', 'pi'],
    ['pi.dev', 'pi'],
    ['agy', 'antigravity']
  ];
  for (const [raw, expected] of aliasCases) {
    assert.equal(harness.canonicalClientKey(raw), expected, `canonicalClientKey(${raw})`);
  }

  // Harnesses lacking --append-system-prompt / --agent prepend concise role header when !fullPrompt
  // (on win32, multi-line prompts travel via stdinPayload so cmd.exe does not truncate them).
  for (const c of ['codex', 'cursor', 'commandcode', 'antigravity']) {
    const spec = harness.harnessInvocation(c, { agent: 'genin', prompt: 'Inspect routes', readOnly: true });
    assert.ok(spec, `${c} must produce spec`);
    const delivered = [spec.args.join(' '), spec.stdinPayload || ''].join('\n');
    assert.ok(delivered.includes('[Konoha Subagent] @genin | mode=read-only'), `${c} missing role header: ${delivered}`);
    if (process.platform === 'win32') {
      assert.ok(
        typeof spec.stdinPayload === 'string' && spec.stdinPayload.includes('[Konoha Subagent] @genin | mode=read-only'),
        `${c} must deliver multi-line role prompt via stdinPayload on win32`
      );
    }
  }

  // pathEnv forwarding returns absolute executablePath
  const tmpDir = makeTmpDir('slice-a-harness-');
  try {
    const customBin = writeFakeCli(tmpDir, 'codex', { nodeScript: 'process.exit(0);\n' });
    const cmd = harness.buildHarnessCommand('codex', { agent: 'anbu', prompt: 'run check', pathEnv: tmpDir });
    assert.ok(cmd);
    if (process.platform !== 'win32') {
      assert.equal(cmd.command, customBin);
    }

    // Claude 404 multi-fallback loop (error on stderr, 1st + 2nd fail, 3rd succeeds)
    const callsLog = path.join(tmpDir, 'claude-calls.json');
    const mockClaude = writeFakeCli(tmpDir, 'mock-claude', {
      nodeScript: `
      const fs = require('node:fs');
      const idx = process.argv.indexOf('--model');
      const model = idx !== -1 ? process.argv[idx + 1] : 'none';
      const logPath = ${JSON.stringify(callsLog)};
      const prev = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : [];
      prev.push(model);
      fs.writeFileSync(logPath, JSON.stringify(prev));
      if (prev.length < 3) {
        process.stderr.write('api_error_status: 404 model_not_found selected model (' + model + ')\\n');
        process.exit(1);
      }
      console.log(JSON.stringify({ type: 'result', status: 'completed', used_model: model }));
    `
    });
    const retryRes = await spawner.spawnSubagent({
      agent: 'anbu',
      client: 'claude',
      task: 'Run fallback probe',
      model: 'nonexistent-model-v1',
      projectPath: tmpDir,
      cwd: tmpDir,
      execute: true,
      harnessBin: mockClaude
    });
    assert.equal(retryRes.ok, true, `expected 2nd fallback to succeed: ${JSON.stringify(retryRes)}`);
    const modelsTried = JSON.parse(fs.readFileSync(callsLog, 'utf8')) as string[];
    assert.equal(modelsTried.length, 3, `expected 3 attempts (initial + 2 fallbacks), got ${JSON.stringify(modelsTried)}`);
    assert.equal(modelsTried[0], 'nonexistent-model-v1');

    // Advisor steer dedupe + post-spawn ack (ENOENT must not ack; successful spawn must ack)
    const steerTaskDir = path.join(tmpDir, 'steer-task');
    fs.mkdirSync(steerTaskDir, { recursive: true });
    steering.enqueueAdvisorSteer({
      taskDir: steerTaskDir,
      client: 'claude',
      targetAgent: 'anbu',
      violations: [{ type: 'todo_drift', detail: 'missed check' }],
      directive: 'UNIQUE_STEER_DIRECTIVE_42'
    });
    assert.equal(steering.peekPendingAdvisorSteers(steerTaskDir, 'anbu').length, 1);

    // Failed spawn (nonexistent binary) must NOT acknowledge steers
    const failSpawn = await spawner.spawnSubagent({
      agent: 'anbu',
      client: 'claude',
      task: 'run check',
      taskDir: steerTaskDir,
      projectPath: tmpDir,
      cwd: tmpDir,
      execute: true,
      harnessBin: path.join(tmpDir, 'definitely-missing-bin-xyz')
    });
    assert.equal(failSpawn.ok, false);
    assert.equal(steering.peekPendingAdvisorSteers(steerTaskDir, 'anbu').length, 1, 'failed spawn must not acknowledge steers');

    // Successful spawn with directive already in constraints must dedupe and acknowledge after launch
    const argsLog = path.join(tmpDir, 'steer-args.txt');
    const mockEcho = writeFakeCli(tmpDir, 'mock-echo', {
      nodeScript: `
      const fs = require('node:fs');
      let stdinBuf = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => { stdinBuf += chunk; });
      process.stdin.on('end', () => {
        fs.writeFileSync(${JSON.stringify(argsLog)}, process.argv.slice(2).join(' ') + '\\n' + stdinBuf);
        console.log(JSON.stringify({ status: 'completed' }));
      });
    `
    });
    const okSpawn = await spawner.spawnSubagent({
      agent: 'anbu',
      client: 'claude',
      task: 'run check',
      constraints: 'Already contains UNIQUE_STEER_DIRECTIVE_42',
      taskDir: steerTaskDir,
      projectPath: tmpDir,
      cwd: tmpDir,
      execute: true,
      harnessBin: mockEcho
    });
    assert.equal(okSpawn.ok, true);
    const seenArgs = fs.readFileSync(argsLog, 'utf8');
    const occurrences = seenArgs.split('UNIQUE_STEER_DIRECTIVE_42').length - 1;
    assert.equal(occurrences, 1, `steer directive must be deduplicated, found ${occurrences} occurrences`);
    assert.equal(steering.peekPendingAdvisorSteers(steerTaskDir, 'anbu').length, 0, 'successful spawn must acknowledge steers');
  } finally {
    tryRmSyncWithRetry(tmpDir, { label: 'slice-a-harness' });
  }
});
