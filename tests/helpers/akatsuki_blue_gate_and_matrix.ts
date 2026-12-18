'use strict';

/**
 * Shared fixture, 9-agent/8-client spawn matrix, and Akatsuki Blue Mode gate
 * verification helpers consolidated from the master verification suite.
 */

const assert = require('node:assert');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry, tryRmSyncWithRetry } = require('./fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function writeAkatsukiFixture(skillsRoot: string, secretMarker: string): void {
  const dir = path.join(skillsRoot, 'pentest-fixture');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), [
    '---',
    'name: pentest-fixture',
    'description: fixture red skill for authorization tests',
    'tags:',
    '  - akatsuki',
    '  - red-team',
    'mode: red',
    'requires_lab: true',
    '---',
    '',
    '# Fixture',
    '',
    secretMarker
  ].join('\n'), 'utf8');
}

async function runNineAgentEightClientSpawnMatrix(): Promise<void> {
  const dbMod = require(path.join(REPO_ROOT, 'dist/src/db'));
  const { CANONICAL_AGENT_NAMES } = require('@konoha/kernel');
  const { SPAWNABLE_SUBAGENTS } = require(path.join(REPO_ROOT, 'dist/src/mcp/lazy_subagent'));
  const { executeTool } = require(path.join(REPO_ROOT, 'dist/src/mcp/tool_dispatch'));
  const { runMcpAgent } = require(path.join(REPO_ROOT, 'dist/src/mcp/memory_subagent_runner'));

  const specialists = ['akatsuki', 'kage', 'tokubetsu-jonin', 'anbu', 'chunin', 'genin', 'jonin', 'yamanaka'];
  assert.strictEqual(CANONICAL_AGENT_NAMES.length, 9, 'Canonical Konoha roster must have 9 agents (@sannin router + 8 specialists)');
  assert.deepStrictEqual([...SPAWNABLE_SUBAGENTS].sort(), [...specialists].sort(), 'Spawnable specialists must include all 8 specialists including jonin and yamanaka');

  const clients = ['antigravity', 'cursor', 'claude', 'opencode', 'commandcode', 'codex', 'pi', 'omp'];
  const cliPath = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');
  const spawnTaskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_spawn_matrix_'));
  const piSupportedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pi_ext_home_'));
  const barePiHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pi_bare_home_'));
  const matrixDbPath = path.join(spawnTaskDir, 'matrix.db');
  const prevDbEnv = process.env.KONOHA_DB_PATH;
  const origDbProp = dbMod.DB_PATH;

  fs.mkdirSync(path.join(piSupportedHome, '.pi', 'agent', 'extensions', 'subagent'), { recursive: true });
  fs.writeFileSync(path.join(piSupportedHome, '.pi', 'agent', 'extensions', 'subagent', 'index.ts'), '// test pi-subagents marker\n', 'utf8');

  let verifiedSpawns = 0;
  try {
    dbMod.DB_PATH = matrixDbPath;
    process.env.KONOHA_DB_PATH = matrixDbPath;
    const conn = dbMod.getConnection(matrixDbPath, false);
    dbMod.setupSchema(conn);
    conn.close();

    await new Promise<void>((resolve) => {
      execFile(
        process.execPath,
        [cliPath, 'run-agent', '--agent', 'jonin', '--client', 'pi', '--task', 'Bare Pi check', '--project-path', spawnTaskDir],
        {
          encoding: 'utf8',
          timeout: 20000,
          env: { ...process.env, HOME: barePiHome, USERPROFILE: barePiHome, KONOHA_DB_PATH: matrixDbPath }
        },
        (err: Error & { code?: number } | null, stdout: string) => {
          assert.ok(err && err.code !== 0, 'Bare Pi without pi-subagents must fail closed');
          const parsed = JSON.parse(String(stdout || '{}').trim());
          assert.strictEqual(parsed.error_code, 'UNSUPPORTED_NATIVE_SPAWN');
          resolve();
        }
      );
    });

    for (const [idx, agent] of specialists.entries()) {
      const client = clients[idx % clients.length];
      const dispatchId = `disp_${agent}_${client}`;
      const childEnv = client === 'pi'
        ? { ...process.env, HOME: piSupportedHome, USERPROFILE: piSupportedHome, KONOHA_DB_PATH: matrixDbPath }
        : { ...process.env, KONOHA_DB_PATH: matrixDbPath };
      await new Promise((resolve, reject) => {
        execFile(
          process.execPath,
          [
            cliPath, 'run-agent', '--agent', agent, '--client', client,
            '--task', `Verify ${agent} specialist execution on ${client}`,
            '--project-path', spawnTaskDir, '--task-dir', spawnTaskDir,
            '--dispatch-id', dispatchId, '--auto-report'
          ],
          { encoding: 'utf8', timeout: 120000, env: childEnv },
          (err: import('node:child_process').ExecFileException | null, stdout: string, stderr: string) => {
            if (err) {
              return reject(new Error(`Spawn failed for ${agent}@${client} (signal=${err.signal ?? 'none'}, killed=${Boolean(err.killed)}): ${stderr || err.message}`));
            }
            try {
              const payload = JSON.parse(stdout.trim());
              assert.ok(payload.status === 'dispatched' || payload.status === 'ready', `Unexpected status ${payload.status}`);
              assert.strictEqual(payload.client, client);
              assert.strictEqual(payload.task_context_received, true);
              assert.ok(payload.child_pid && payload.child_pid !== process.pid, 'Must run in a real child process PID');
              assert.strictEqual(payload.auto_reported, true, 'Child process must record correlated evidence');
              resolve(payload);
            } catch (parseErr) {
              reject(parseErr);
            }
          }
        );
      });
    }

    for (const agent of specialists) {
      for (const client of clients) {
        if (client === 'pi') {
          const bareRaw = runMcpAgent(agent, {
            task: `Execute ${agent} specialist verification`,
            projectPath: REPO_ROOT,
            taskDir: spawnTaskDir,
            sessionId: 'test_session_id',
            client: 'pi',
            piSubagentSupported: false
          });
          const bareParsed = JSON.parse(bareRaw);
          assert.strictEqual(bareParsed.status, 'unsupported_native_spawn', `Bare pi must fail closed for ${agent}`);
          assert.strictEqual(bareParsed.spawn_error?.error_code, 'UNSUPPORTED_NATIVE_SPAWN');
        }
        const raw = runMcpAgent(agent, {
          task: `Execute ${agent} specialist verification`,
          projectPath: REPO_ROOT,
          taskDir: spawnTaskDir,
          sessionId: 'test_session_id',
          client,
          ...(client === 'pi' ? { piSubagentSupported: true } : {})
        });
        const parsed = JSON.parse(raw);
        assert.ok(parsed.status === 'dispatched' || parsed.status === 'ready');
        assert.ok(parsed.instructions || parsed.prompt || parsed.review_checklist, `Missing instructions for ${agent}@${client}`);
        verifiedSpawns++;
      }
    }
    assert.strictEqual(verifiedSpawns, 64, 'All 8 specialists x 8 clients (64 spawns) must succeed');

    const evRaw = await Promise.resolve(executeTool('get_task_evidence', {
      task_id: path.basename(spawnTaskDir),
      task_dir: spawnTaskDir
    }));
    const ev = JSON.parse(evRaw);
    assert.strictEqual(ev.task_id, path.basename(spawnTaskDir), 'Correlated task_id must match');
    assert.ok(ev.evidence && ev.evidence.verified === true, 'Correlated task evidence must be verified in sdlc_tasks');
  } finally {
    if (typeof dbMod.closePooledConnections === 'function') dbMod.closePooledConnections();
    dbMod.DB_PATH = origDbProp;
    if (prevDbEnv === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbEnv;
    const cleanupOpts = { maxRetries: 10, retryDelayMs: 50, maxDelayMs: 500, ignoreRetryablePlatforms: ['win32'] as const };
    tryRmSyncWithRetry(spawnTaskDir, { ...cleanupOpts, label: 'konoha_spawn_matrix' });
    tryRmSyncWithRetry(piSupportedHome, { ...cleanupOpts, label: 'konoha_pi_ext_home' });
    tryRmSyncWithRetry(barePiHome, { ...cleanupOpts, label: 'konoha_pi_bare_home' });
  }
}

async function runAkatsukiBlueModeGateChecks(): Promise<void> {
  const { runKonohaGraph } = require(path.join(REPO_ROOT, 'dist/src/mcp/workflow'));
  const gateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_blue_gate_'));
  const failDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_blue_fail_'));
  try {
    fs.writeFileSync(path.join(gateDir, 'status.json'), JSON.stringify({
      project_path: gateDir,
      plan: '1. Harden authentication module',
      plan_approved: true,
      human_signed_off: true,
      confidence: 100,
      ai_slop_clean: true,
      ai_slop_findings: 0,
      phase: 'execute',
      tasks: [{ id: 't_sec', agent: 'anbu', task: 'Harden auth session validation', status: 'pending', owned_files: ['src/auth.js'] }]
    }, null, 2), 'utf8');

    const gateRes = await runKonohaGraph({
      prompt: '/konoha Harden authentication session validation',
      taskDir: gateDir,
      projectPath: gateDir,
      threadId: `blue_gate_${Date.now()}`,
      sliceExecutor: async (task: { id: string }) => ({ task_id: task.id, status: 'completed', summary: `Hardened ${task.id}`, child_execution_verified: true })
    });
    const gateStatus = gateRes.workflow_status || JSON.parse(fs.readFileSync(path.join(gateDir, 'status.json'), 'utf8'));
    assert.strictEqual(gateStatus.phase, 'done');
    assert.ok(gateStatus.akatsuki_review && gateStatus.akatsuki_review.mode === 'blue', 'Akatsuki Blue Mode must execute');
    assert.strictEqual(gateStatus.akatsuki_review.executed_before_kage, true);
    assert.strictEqual(gateStatus.blue_mode_before_kage_verified, true);
    assert.ok(fs.existsSync(path.join(gateDir, 'akatsuki_review.json')), 'akatsuki_review.json evidence artifact must exist');

    fs.writeFileSync(path.join(failDir, 'status.json'), JSON.stringify({
      project_path: failDir,
      plan: '1. Skip security test',
      plan_approved: true,
      human_signed_off: true,
      skip_akatsuki_blue_mode: true,
      confidence: 100,
      ai_slop_clean: true,
      ai_slop_findings: 0,
      phase: 'review',
      tasks: [{ id: 't1', agent: 'anbu', task: 'Test', status: 'completed' }]
    }, null, 2), 'utf8');
    const failRes = await runKonohaGraph({
      prompt: '/konoha Test fail closed Blue Mode',
      taskDir: failDir,
      projectPath: failDir,
      threadId: `blue_fail_${Date.now()}`
    });
    const failStatus = failRes.workflow_status || JSON.parse(fs.readFileSync(path.join(failDir, 'status.json'), 'utf8'));
    assert.notStrictEqual(failStatus.phase, 'done', 'Skipped Akatsuki Blue Mode must fail closed and trigger remediation');
    assert.strictEqual(failStatus.remediation_reason, 'akatsuki_blue_mode_skipped');
  } finally {
    rmSyncWithRetry(gateDir, { recursive: true, force: true });
    rmSyncWithRetry(failDir, { recursive: true, force: true });
  }
}

module.exports = {
  writeAkatsukiFixture,
  runNineAgentEightClientSpawnMatrix,
  runAkatsukiBlueModeGateChecks
};
