#!/usr/bin/env node
'use strict';

/**
 * scripts/bench_swebench.ts
 * Paired 30-task SWE-bench Verified Mini benchmark for Konoha (`feat/v2.2.28`)
 * using Antigravity CLI (`agy`) and Docker `swebench.harness.run_evaluation`.
 *
 * Strictly uses provider-reported telemetry from `agy --output-format stream-json`.
 * Never infers tokens from byte counts and never modifies live `~/.konoha/` or `~/.gemini/`.
 *
 * Usage:
 *   node scripts/bench_swebench.ts --smoke [--instance <id>]
 *   node scripts/bench_swebench.ts --run [--max-workers 4] [--run-id <id>] [--no-resume]
 *   node scripts/bench_swebench.ts --check
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const lib = require('./bench_swebench_lib.ts');
const dockerEval = require('./bench_swebench_docker.ts');

import type { ArmExecutionResult, DatasetInstance, SandboxMode, TokenUsage } from './bench_swebench_lib.ts';
import type { DockerCleanupResult, DockerGradeOutcome } from './bench_swebench_docker.ts';

const ARTIFACT_PATH = path.join(lib.ROOT, 'docs', 'benchmarks', 'swebench-verified-30-low.json');

interface PairedInstanceRecord {
  instance_id: string;
  repo: string;
  base_commit: string;
  difficulty: string | null;
  no_konoha: Omit<ArmExecutionResult, 'model_patch'> & { grade: DockerGradeOutcome };
  with_konoha: Omit<ArmExecutionResult, 'model_patch'> & { grade: DockerGradeOutcome };
  delta: {
    resolved_delta: number;
    total_tokens_delta: number | null;
    total_tokens_pct: number | null;
    input_tokens_delta: number | null;
    output_tokens_delta: number | null;
    cost_usd_delta: number | null;
  };
}

interface SweBenchArtifact {
  benchmark: 'konoha-swebench-verified-30';
  script: 'scripts/bench_swebench.ts';
  generated_at: string;
  git_head: string;
  token_source: 'provider_reported';
  byte_inference_used: false;
  sandbox_mode: SandboxMode;
  harness: {
    client: 'antigravity-cli';
    cli_binary: 'agy';
    cli_version: string;
    model: string;
    mode_flag: string;
    docker_workers: number;
  };
  dataset: {
    source: 'MariusHobbhahn/swe-bench-verified-mini';
    eval_spec_source: 'SWE-bench/SWE-bench_Verified';
    total_source_rows: number;
    source_repo_distribution: Record<string, number>;
    selection_rule: string;
    selected_count: number;
    selected_by_repo: Record<string, string[]>;
  };
  summary: {
    no_konoha: TokenUsage & {
      resolved: number;
      total: number;
      resolved_pct: number;
      total_cost_usd: number;
    };
    with_konoha: TokenUsage & {
      resolved: number;
      total: number;
      resolved_pct: number;
      total_cost_usd: number;
    };
    paired_delta: {
      resolved_delta: number;
      both_resolved: number;
      konoha_only_resolved: number;
      baseline_only_resolved: number;
      both_unresolved: number;
      total_tokens: number;
      total_tokens_pct: number | null;
      cost_usd_delta: number;
    };
  };
  docker_cleanup?: {
    no_konoha: DockerCleanupResult;
    with_konoha: DockerCleanupResult;
  };
  instances: PairedInstanceRecord[];
}

function getArgValue(flag: string, fallback: string | null): string | null {
  const eq = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--')
    ? process.argv[idx + 1]
    : fallback;
}

function stripPatch(res: ArmExecutionResult): Omit<ArmExecutionResult, 'model_patch'> {
  const { model_patch: _unused, ...rest } = res;
  void _unused;
  return rest;
}

function pctChange(base: number, cur: number): number | null {
  return base > 0 ? Number((((cur - base) / base) * 100).toFixed(2)) : null;
}

function buildPairedRecord(
  task: DatasetInstance,
  armA: ArmExecutionResult,
  gradeA: DockerGradeOutcome,
  armB: ArmExecutionResult,
  gradeB: DockerGradeOutcome
): PairedInstanceRecord {
  const bothTel = armA.telemetry_available && armB.telemetry_available;
  return {
    instance_id: task.instance_id,
    repo: task.repo,
    base_commit: task.base_commit,
    difficulty: task.difficulty || null,
    no_konoha: { ...stripPatch(armA), grade: gradeA },
    with_konoha: { ...stripPatch(armB), grade: gradeB },
    delta: {
      resolved_delta: (gradeB.resolved ? 1 : 0) - (gradeA.resolved ? 1 : 0),
      total_tokens_delta: bothTel ? armB.usage.total_tokens - armA.usage.total_tokens : null,
      total_tokens_pct: bothTel ? pctChange(armA.usage.total_tokens, armB.usage.total_tokens) : null,
      input_tokens_delta: bothTel ? armB.usage.input_tokens - armA.usage.input_tokens : null,
      output_tokens_delta: bothTel ? armB.usage.output_tokens - armA.usage.output_tokens : null,
      cost_usd_delta: bothTel ? Number((armB.nominal_cost_usd - armA.nominal_cost_usd).toFixed(6)) : null
    }
  };
}

function sumArmSummary(records: Array<Omit<ArmExecutionResult, 'model_patch'> & { grade: DockerGradeOutcome }>) {
  const u: TokenUsage = lib.emptyUsage();
  let resolved = 0;
  let cost = 0;
  for (const r of records) {
    u.input_tokens += r.usage.input_tokens;
    u.output_tokens += r.usage.output_tokens;
    u.thinking_tokens += r.usage.thinking_tokens;
    u.cache_read_tokens += r.usage.cache_read_tokens;
    u.total_tokens += r.usage.total_tokens;
    if (r.grade.resolved) resolved += 1;
    cost += r.nominal_cost_usd;
  }
  return {
    ...u,
    resolved,
    total: records.length,
    resolved_pct: records.length > 0 ? Number(((resolved / records.length) * 100).toFixed(2)) : 0,
    total_cost_usd: Number(cost.toFixed(6))
  };
}

function buildArtifact(opts: {
  cliVersion: string;
  gitHead: string;
  dockerWorkers: number;
  selection: ReturnType<typeof lib.selectDeterministicSubset>;
  paired: PairedInstanceRecord[];
  sandboxMode?: SandboxMode;
  dockerCleanup?: { no_konoha: DockerCleanupResult; with_konoha: DockerCleanupResult };
}): SweBenchArtifact {
  const noSummary = sumArmSummary(opts.paired.map((p) => p.no_konoha));
  const yesSummary = sumArmSummary(opts.paired.map((p) => p.with_konoha));
  const bothRes = opts.paired.filter((p) => p.no_konoha.grade.resolved && p.with_konoha.grade.resolved).length;
  const konohaOnly = opts.paired.filter((p) => !p.no_konoha.grade.resolved && p.with_konoha.grade.resolved).length;
  const baseOnly = opts.paired.filter((p) => p.no_konoha.grade.resolved && !p.with_konoha.grade.resolved).length;
  const bothFail = opts.paired.filter((p) => !p.no_konoha.grade.resolved && !p.with_konoha.grade.resolved).length;

  const artifact: SweBenchArtifact = {
    benchmark: 'konoha-swebench-verified-30',
    script: 'scripts/bench_swebench.ts',
    generated_at: new Date().toISOString(),
    git_head: opts.gitHead,
    token_source: 'provider_reported',
    byte_inference_used: false,
    sandbox_mode: opts.sandboxMode || 'bwrap',
    harness: {
      client: 'antigravity-cli',
      cli_binary: 'agy',
      cli_version: opts.cliVersion,
      model: lib.MODEL_NAME,
      mode_flag: '--dangerously-skip-permissions',
      docker_workers: opts.dockerWorkers
    },
    dataset: {
      source: 'MariusHobbhahn/swe-bench-verified-mini',
      eval_spec_source: 'SWE-bench/SWE-bench_Verified',
      total_source_rows: opts.selection.total_dataset_rows,
      source_repo_distribution: opts.selection.repo_distribution,
      selection_rule: 'Group by repo ascending, sort by instance_id ascending, take first 15 per repo (30 total)',
      selected_count: opts.selection.selected.length,
      selected_by_repo: opts.selection.selected_by_repo
    },
    summary: {
      no_konoha: noSummary,
      with_konoha: yesSummary,
      paired_delta: {
        resolved_delta: yesSummary.resolved - noSummary.resolved,
        both_resolved: bothRes,
        konoha_only_resolved: konohaOnly,
        baseline_only_resolved: baseOnly,
        both_unresolved: bothFail,
        total_tokens: yesSummary.total_tokens - noSummary.total_tokens,
        total_tokens_pct: pctChange(noSummary.total_tokens, yesSummary.total_tokens),
        cost_usd_delta: Number((yesSummary.total_cost_usd - noSummary.total_cost_usd).toFixed(6))
      }
    },
    instances: opts.paired
  };
  if (opts.dockerCleanup) artifact.docker_cleanup = opts.dockerCleanup;
  return artifact;
}

function loadSavedArmResult(runId: string, instanceId: string, arm: 'no_konoha' | 'with_konoha'): ArmExecutionResult | null {
  const armDir = path.join(lib.RUNS_BASE, 'runs', runId, instanceId, arm);
  const resPath = path.join(armDir, 'arm_result.json');
  if (!fs.existsSync(resPath)) return null;
  try {
    const saved = JSON.parse(fs.readFileSync(resPath, 'utf8')) as ArmExecutionResult;
    if (!saved || saved.telemetry_available !== true || saved.exit_code !== 0) return null;
    if (typeof saved.model_patch !== 'string') {
      const patchPath = path.join(armDir, 'model.patch');
      if (fs.existsSync(patchPath)) {
        saved.model_patch = fs.readFileSync(patchPath, 'utf8');
      } else if (!saved.patch_non_empty) {
        saved.model_patch = '';
      } else {
        return null;
      }
    }
    return saved;
  } catch {
    return null;
  }
}

function saveArmResultCheckpoint(runId: string, res: ArmExecutionResult): void {
  if (!res.telemetry_available) return;
  const armDir = path.join(lib.RUNS_BASE, 'runs', runId, res.instance_id, res.arm);
  fs.mkdirSync(armDir, { recursive: true });
  fs.writeFileSync(path.join(armDir, 'arm_result.json'), `${JSON.stringify(stripPatch(res), null, 2)}\n`, 'utf8');
}

function runOrResumeArm(runId: string, task: DatasetInstance, arm: 'no_konoha' | 'with_konoha', allowResume: boolean): ArmExecutionResult {
  if (allowResume) {
    const cached = loadSavedArmResult(runId, task.instance_id, arm);
    if (cached) {
      process.stderr.write(`[bench_swebench] Resumed ${task.instance_id} (${arm}) from arm_result.json\n`);
      return cached;
    }
  }
  process.stderr.write(`[bench_swebench] Running ${task.instance_id} (${arm})...\n`);
  const res = lib.runAgyArm({ runId, task, arm });
  saveArmResultCheckpoint(runId, res);
  return res;
}

function executeRepoBatch(
  runId: string,
  repo: string,
  tasks: DatasetInstance[],
  maxWorkers: number,
  allowResume: boolean
): { paired: PairedInstanceRecord[]; cleanup: { no_konoha: DockerCleanupResult; with_konoha: DockerCleanupResult } } {
  const checkpointPath = path.join(lib.RUNS_BASE, 'checkpoints', `${runId}_${repo.replace('/', '__')}.json`);
  fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });
  if (allowResume && fs.existsSync(checkpointPath)) {
    const saved = JSON.parse(fs.readFileSync(checkpointPath, 'utf8')) as {
      paired: PairedInstanceRecord[];
      cleanup?: { no_konoha: DockerCleanupResult; with_konoha: DockerCleanupResult };
    };
    if (Array.isArray(saved.paired) && saved.paired.length === tasks.length) {
      return {
        paired: saved.paired,
        cleanup: saved.cleanup
          ? {
              no_konoha: {
                removed_containers: saved.cleanup.no_konoha.removed_containers || [],
                removed_images: saved.cleanup.no_konoha.removed_images || [],
                cleanup_errors: saved.cleanup.no_konoha.cleanup_errors || []
              },
              with_konoha: {
                removed_containers: saved.cleanup.with_konoha.removed_containers || [],
                removed_images: saved.cleanup.with_konoha.removed_images || [],
                cleanup_errors: saved.cleanup.with_konoha.cleanup_errors || []
              }
            }
          : {
              no_konoha: { removed_containers: [], removed_images: [], cleanup_errors: [] },
              with_konoha: { removed_containers: [], removed_images: [], cleanup_errors: [] }
            }
      };
    }
  }

  const armResults: Array<{ task: DatasetInstance; noKonoha: ArmExecutionResult; withKonoha: ArmExecutionResult }> = [];
  for (const task of tasks) {
    const armA = runOrResumeArm(runId, task, 'no_konoha', allowResume);
    const armB = runOrResumeArm(runId, task, 'with_konoha', allowResume);
    armResults.push({ task, noKonoha: armA, withKonoha: armB });
  }

  const images = tasks.map((t) => t.image);
  const repoSlug = repo.replace('/', '_');
  const evalIdA = `${runId}_${repoSlug}_no_konoha`;
  const evalIdB = `${runId}_${repoSlug}_with_konoha`;
  let resA: { outcomes: Record<string, DockerGradeOutcome>; cleanup: DockerCleanupResult };
  let resB: { outcomes: Record<string, DockerGradeOutcome>; cleanup: DockerCleanupResult };
  try {
    resA = dockerEval.gradePredictionsInDocker({
      runsBase: lib.RUNS_BASE,
      cacheDatasetPath: lib.CACHE_DATASET_PATH,
      swebenchPython: lib.SWEBENCH_PYTHON,
      evalRunId: evalIdA,
      modelNameForPath: 'agy_no_konoha',
      predictions: armResults.map((r) => ({
        instance_id: r.task.instance_id,
        model_name_or_path: 'agy_no_konoha',
        model_patch: r.noKonoha.model_patch || ''
      })),
      maxWorkers,
      instanceImages: images,
      pruneImages: false
    });
    resB = dockerEval.gradePredictionsInDocker({
      runsBase: lib.RUNS_BASE,
      cacheDatasetPath: lib.CACHE_DATASET_PATH,
      swebenchPython: lib.SWEBENCH_PYTHON,
      evalRunId: evalIdB,
      modelNameForPath: 'agy_with_konoha',
      predictions: armResults.map((r) => ({
        instance_id: r.task.instance_id,
        model_name_or_path: 'agy_with_konoha',
        model_patch: r.withKonoha.model_patch || ''
      })),
      maxWorkers,
      instanceImages: images,
      pruneImages: true
    });
  } finally {
    dockerEval.cleanupSwebenchDockerResources(evalIdA, [], false);
    dockerEval.cleanupSwebenchDockerResources(evalIdB, images, true);
  }

  const paired = armResults.map((r) =>
    buildPairedRecord(
      r.task,
      r.noKonoha,
      resA.outcomes[r.task.instance_id],
      r.withKonoha,
      resB.outcomes[r.task.instance_id]
    )
  );
  const cleanup = { no_konoha: resA.cleanup, with_konoha: resB.cleanup };
  fs.writeFileSync(checkpointPath, `${JSON.stringify({ runId, repo, paired, cleanup }, null, 2)}\n`, 'utf8');
  return { paired, cleanup };
}

function validateArtifact(raw: unknown): SweBenchArtifact {
  if (!raw || typeof raw !== 'object') throw new Error('Artifact must be a JSON object');
  const doc = raw as SweBenchArtifact;
  if (doc.benchmark !== 'konoha-swebench-verified-30') throw new Error('Invalid benchmark identifier');
  if (doc.token_source !== 'provider_reported') throw new Error('token_source must be provider_reported');
  if (doc.byte_inference_used !== false) throw new Error('byte_inference_used must be false');
  if (doc.sandbox_mode !== 'host_isolated' && doc.sandbox_mode !== 'bwrap') {
    throw new Error("sandbox_mode must be 'host_isolated' or 'bwrap'");
  }
  lib.assertNoHostLeaks(JSON.stringify(doc), 'swebench-verified-30-low.json');

  if (!Array.isArray(doc.instances) || doc.instances.length === 0) {
    throw new Error('instances array must be non-empty');
  }
  for (const inst of doc.instances) {
    for (const armKey of ['no_konoha', 'with_konoha'] as const) {
      const rec = inst[armKey];
      if (!rec.telemetry_available) throw new Error(`${inst.instance_id}.${armKey} missing telemetry`);
      const recomputed = lib.sumTurnsUsage(rec.turns);
      if (rec.turns.length > 0 && !lib.usageEquals(rec.usage, recomputed)) {
        throw new Error(`${inst.instance_id}.${armKey} totals != sum(turns)`);
      }
    }
  }
  const checkNo = sumArmSummary(doc.instances.map((i) => i.no_konoha));
  const checkYes = sumArmSummary(doc.instances.map((i) => i.with_konoha));
  if (doc.summary.no_konoha.total_tokens !== checkNo.total_tokens || doc.summary.with_konoha.total_tokens !== checkYes.total_tokens) {
    throw new Error('summary token totals do not match instances sum');
  }
  if (doc.summary.no_konoha.resolved !== checkNo.resolved || doc.summary.with_konoha.resolved !== checkYes.resolved) {
    throw new Error('summary resolved counts do not match instances');
  }
  return doc;
}

function runMain(): void {
  const isSmoke = process.argv.includes('--smoke');
  const isRun = process.argv.includes('--run');
  const isCheck = process.argv.includes('--check');

  if (isCheck) {
    if (!fs.existsSync(ARTIFACT_PATH)) throw new Error(`Missing artifact: ${ARTIFACT_PATH}`);
    const doc = validateArtifact(JSON.parse(fs.readFileSync(ARTIFACT_PATH, 'utf8')));
    console.log(
      `✓ Validated ${path.relative(lib.ROOT, ARTIFACT_PATH)} (${doc.instances.length} instances, resolved ${doc.summary.no_konoha.resolved} vs ${doc.summary.with_konoha.resolved})`
    );
    return;
  }

  if (!isSmoke && !isRun) {
    console.error('Usage: node scripts/bench_swebench.ts --smoke [--instance <id>] | --run [--max-workers 4] [--run-id <id>] [--no-resume] | --check');
    process.exit(1);
  }

  const maxWorkers = Math.max(1, Number(getArgValue('--max-workers', '4')) || 4);
  const runId = getArgValue('--run-id', `${isSmoke ? 'smoke' : 'run'}_${Date.now()}`) as string;
  const allowResume = !isSmoke && !process.argv.includes('--no-resume');
  const allRows = lib.ensureDatasetCache();
  const selection = lib.selectDeterministicSubset(allRows);
  const cliVersion = (spawnSync('agy', ['--version'], { encoding: 'utf8', env: lib.buildCleanBaseEnv() }).stdout || '').trim() || 'unknown';
  const gitHead = (spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: lib.ROOT, encoding: 'utf8' }).stdout || '').trim() || 'unknown';

  if (isSmoke) {
    const smokeTask = lib.pickSmokeTask(selection.selected, getArgValue('--instance', null));
    const batch = executeRepoBatch(runId, smokeTask.repo, [smokeTask], 1, false);
    const report = buildArtifact({
      cliVersion,
      gitHead,
      dockerWorkers: 1,
      selection,
      paired: batch.paired,
      dockerCleanup: batch.cleanup
    });
    const smokeOutPath = path.join(lib.RUNS_BASE, 'runs', runId, 'smoke_summary.json');
    fs.mkdirSync(path.dirname(smokeOutPath), { recursive: true });
    fs.writeFileSync(smokeOutPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const byRepo = new Map<string, DatasetInstance[]>();
  for (const task of selection.selected) {
    const arr = byRepo.get(task.repo) || [];
    arr.push(task);
    byRepo.set(task.repo, arr);
  }
  const allPaired: PairedInstanceRecord[] = [];
  const totalCleanup: { no_konoha: DockerCleanupResult; with_konoha: DockerCleanupResult } = {
    no_konoha: { removed_containers: [], removed_images: [], cleanup_errors: [] },
    with_konoha: { removed_containers: [], removed_images: [], cleanup_errors: [] }
  };
  for (const [repo, tasks] of byRepo.entries()) {
    const batch = executeRepoBatch(runId, repo, tasks, maxWorkers, allowResume);
    allPaired.push(...batch.paired);
    totalCleanup.no_konoha.removed_containers.push(...batch.cleanup.no_konoha.removed_containers);
    totalCleanup.no_konoha.removed_images.push(...batch.cleanup.no_konoha.removed_images);
    totalCleanup.no_konoha.cleanup_errors.push(...(batch.cleanup.no_konoha.cleanup_errors || []));
    totalCleanup.with_konoha.removed_containers.push(...batch.cleanup.with_konoha.removed_containers);
    totalCleanup.with_konoha.removed_images.push(...batch.cleanup.with_konoha.removed_images);
    totalCleanup.with_konoha.cleanup_errors.push(...(batch.cleanup.with_konoha.cleanup_errors || []));
  }
  const artifact = buildArtifact({
    cliVersion,
    gitHead,
    dockerWorkers: maxWorkers,
    selection,
    paired: allPaired,
    dockerCleanup: totalCleanup
  });
  const rawSerialized = JSON.stringify(artifact, null, 2);
  lib.assertNoHostLeaks(rawSerialized, 'swebench-verified-30-low.json');
  fs.mkdirSync(path.dirname(ARTIFACT_PATH), { recursive: true });
  fs.writeFileSync(ARTIFACT_PATH, `${rawSerialized}\n`, 'utf8');
  console.log(`✓ Wrote ${allPaired.length} paired SWE-bench results to docs/benchmarks/swebench-verified-30-low.json`);
}

if (require.main === module) {
  try {
    runMain();
  } catch (err) {
    console.error('bench_swebench failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

module.exports = {
  ARTIFACT_PATH,
  validateArtifact,
  buildArtifact
};
