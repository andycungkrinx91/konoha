#!/usr/bin/env node
'use strict';

/**
 * scripts/bench_swebench_analyze.ts
 * Pre-registered statistical analyzer for the paired 50-task SWE-bench Verified
 * benchmark (`docs/benchmarks/swebench-verified-50-medium.json`).
 *
 * Computes exact two-sided McNemar, seeded paired bootstrap 95% CI (-6.0 pp
 * non-inferiority margin), Wilcoxon signed-rank secondary tests, grouped
 * repo (`Django` / `Sphinx` / `Other`) and per-difficulty tables, plus
 * backfill/index_incomplete/impact_summary telemetry and v1/v2 variance.
 */

const fs = require('fs');
const path = require('path');
const envHelpers = require('./bench_swebench_env.ts');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_ARTIFACT_PATH = path.join(ROOT, 'docs', 'benchmarks', 'swebench-verified-50-medium.json');
const NON_INFERIORITY_MARGIN_PP = -6.0;
const TARGET_KONOHA_PCT = 95.0;

export interface ArmRecordLike {
  duration_seconds: number;
  usage: { input_tokens: number; output_tokens: number; total_tokens: number };
  nominal_cost_usd: number;
  tools_called?: string[];
  arm_telemetry?: {
    index_backfill_status: string;
    index_backfill_ms: number | null;
    index_incomplete_calls: number;
    code_symbol_calls: number;
    impact_summary_calls: number;
    raw_read_file_calls: number;
    run_command_calls: number;
  };
  grade: { resolved: boolean };
}

export interface PairedInstanceLike {
  instance_id: string;
  repo: string;
  difficulty?: string | null;
  no_konoha: ArmRecordLike;
  with_konoha: ArmRecordLike;
}

export interface McNemarResult {
  konoha_only: number;
  baseline_only: number;
  discordant_total: number;
  net_gain: number;
  p_value: number;
  significant_p05: boolean;
  interpretation: string;
}

export interface BootstrapCiResult {
  n: number;
  diff_pp: number;
  ci_low_pp: number;
  ci_high_pp: number;
  iterations: number;
  non_inferiority_margin_pp: number;
  non_inferior_at_margin: boolean;
}

export interface WilcoxonResult {
  n_total: number;
  n_nonzero: number;
  w_stat: number;
  z_score: number;
  p_value: number;
  median_delta: number;
  mean_no_konoha: number;
  mean_with_konoha: number;
}

function _mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function _erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const poly =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
    );
  return x >= 0 ? poly : 2 - poly;
}

function _normalTwoSidedP(z: number): number {
  return Math.min(1, Math.max(0, _erfc(Math.abs(z) / Math.SQRT2)));
}

function _binomalPmfHalf(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let logComb = 0;
  for (let i = 1; i <= k; i += 1) {
    logComb += Math.log(n - k + i) - Math.log(i);
  }
  return Math.exp(logComb - n * Math.LN2);
}

/** Exact two-sided McNemar test using binomial tail over discordant pairs. */
function exactMcNemarTest(konohaOnly: number, baselineOnly: number): McNemarResult {
  const b = Math.max(0, Math.floor(konohaOnly));
  const c = Math.max(0, Math.floor(baselineOnly));
  const n = b + c;
  const netGain = b - c;
  if (n === 0) {
    return {
      konoha_only: 0,
      baseline_only: 0,
      discordant_total: 0,
      net_gain: 0,
      p_value: 1,
      significant_p05: false,
      interpretation: 'not distinguishable from noise'
    };
  }
  const minor = Math.min(b, c);
  let oneTail = 0;
  for (let k = 0; k <= minor; k += 1) {
    oneTail += _binomalPmfHalf(n, k);
  }
  const pValue = Number(Math.min(1, 2 * oneTail).toFixed(6));
  const significant = pValue < 0.05;
  return {
    konoha_only: b,
    baseline_only: c,
    discordant_total: n,
    net_gain: netGain,
    p_value: pValue,
    significant_p05: significant,
    interpretation: significant ? 'statistically significant (p < 0.05)' : 'not distinguishable from noise'
  };
}

/** Deterministic paired bootstrap 95% confidence interval for resolve-rate delta (pp). */
function pairedBootstrapDiffCi(
  pairs: Array<{ noResolved: boolean; withResolved: boolean }>,
  iterations = 10_000,
  seed = 20261208
): BootstrapCiResult {
  const n = pairs.length;
  if (n === 0) {
    return {
      n: 0,
      diff_pp: 0,
      ci_low_pp: 0,
      ci_high_pp: 0,
      iterations,
      non_inferiority_margin_pp: NON_INFERIORITY_MARGIN_PP,
      non_inferior_at_margin: false
    };
  }
  const deltas = pairs.map((p) => (p.withResolved ? 1 : 0) - (p.noResolved ? 1 : 0));
  const observedMean = (deltas.reduce((a, b) => a + b, 0) / n) * 100;
  const rng = _mulberry32(seed);
  const samples: number[] = [];
  for (let it = 0; it < iterations; it += 1) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      sum += deltas[Math.floor(rng() * n)];
    }
    samples.push((sum / n) * 100);
  }
  samples.sort((a, b) => a - b);
  const lowIdx = Math.max(0, Math.floor(0.025 * (iterations - 1)));
  const highIdx = Math.min(iterations - 1, Math.ceil(0.975 * (iterations - 1)));
  const ciLow = Number(samples[lowIdx].toFixed(2));
  const ciHigh = Number(samples[highIdx].toFixed(2));
  return {
    n,
    diff_pp: Number(observedMean.toFixed(2)),
    ci_low_pp: ciLow,
    ci_high_pp: ciHigh,
    iterations,
    non_inferiority_margin_pp: NON_INFERIORITY_MARGIN_PP,
    non_inferior_at_margin: ciLow >= NON_INFERIORITY_MARGIN_PP
  };
}

function _median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Two-sided paired Wilcoxon signed-rank test (with_konoha - no_konoha). */
function wilcoxonSignedRank(pairs: Array<[number, number]>): WilcoxonResult {
  const nTotal = pairs.length;
  const meanNo = nTotal > 0 ? pairs.reduce((s, [a]) => s + a, 0) / nTotal : 0;
  const meanYes = nTotal > 0 ? pairs.reduce((s, [, b]) => s + b, 0) / nTotal : 0;
  const allDiffs = pairs.map(([a, b]) => b - a);
  const nonzero = allDiffs.filter((d) => d !== 0).map((d) => ({ sign: d > 0 ? 1 : -1, abs: Math.abs(d) }));
  const n = nonzero.length;
  if (n === 0) {
    return {
      n_total: nTotal,
      n_nonzero: 0,
      w_stat: 0,
      z_score: 0,
      p_value: 1,
      median_delta: Number(_median(allDiffs).toFixed(6)),
      mean_no_konoha: Number(meanNo.toFixed(6)),
      mean_with_konoha: Number(meanYes.toFixed(6))
    };
  }
  nonzero.sort((a, b) => a.abs - b.abs);
  let wPlus = 0;
  let wMinus = 0;
  let tieCorrection = 0;
  for (let i = 0; i < n; ) {
    let j = i + 1;
    while (j < n && nonzero[j].abs === nonzero[i].abs) j += 1;
    const avgRank = (i + 1 + j) / 2;
    const count = j - i;
    if (count > 1) tieCorrection += count * count * count - count;
    for (let k = i; k < j; k += 1) {
      if (nonzero[k].sign > 0) wPlus += avgRank;
      else wMinus += avgRank;
    }
    i = j;
  }
  const wStat = Math.min(wPlus, wMinus);
  const meanW = (n * (n + 1)) / 4;
  const varianceW = (n * (n + 1) * (2 * n + 1) - tieCorrection / 2) / 24;
  const z = varianceW > 0 ? (wPlus - meanW) / Math.sqrt(varianceW) : 0;
  return {
    n_total: nTotal,
    n_nonzero: n,
    w_stat: Number(wStat.toFixed(4)),
    z_score: Number(z.toFixed(4)),
    p_value: Number(_normalTwoSidedP(z).toFixed(6)),
    median_delta: Number(_median(allDiffs).toFixed(6)),
    mean_no_konoha: Number(meanNo.toFixed(6)),
    mean_with_konoha: Number(meanYes.toFixed(6))
  };
}

function _rawReadFileCount(arm: ArmRecordLike): number {
  if (arm.arm_telemetry && typeof arm.arm_telemetry.raw_read_file_calls === 'number') {
    return arm.arm_telemetry.raw_read_file_calls;
  }
  return Array.isArray(arm.tools_called) ? arm.tools_called.filter((t) => t === 'read_file').length : 0;
}

function _runCommandCount(arm: ArmRecordLike): number {
  if (arm.arm_telemetry && typeof arm.arm_telemetry.run_command_calls === 'number') {
    return arm.arm_telemetry.run_command_calls;
  }
  return Array.isArray(arm.tools_called) ? arm.tools_called.filter((t) => t === 'run_command').length : 0;
}

function _summarizeBucket(items: PairedInstanceLike[]) {
  const n = items.length;
  const noResolved = items.filter((i) => i.no_konoha.grade.resolved).length;
  const yesResolved = items.filter((i) => i.with_konoha.grade.resolved).length;
  const noTokens = items.reduce((s, i) => s + i.no_konoha.usage.input_tokens + i.no_konoha.usage.output_tokens, 0);
  const yesTokens = items.reduce((s, i) => s + i.with_konoha.usage.input_tokens + i.with_konoha.usage.output_tokens, 0);
  return {
    total: n,
    no_konoha_resolved: noResolved,
    with_konoha_resolved: yesResolved,
    no_konoha_pct: n > 0 ? Number(((noResolved / n) * 100).toFixed(2)) : 0,
    with_konoha_pct: n > 0 ? Number(((yesResolved / n) * 100).toFixed(2)) : 0,
    no_konoha_billed_tokens: noTokens,
    with_konoha_billed_tokens: yesTokens
  };
}

/** Analyze a 50-task artifact (plus optional repeat v2 artifact for flip variance). */
function analyzeArtifact(
  v1Doc: { instances: PairedInstanceLike[]; harness?: { model?: string }; git_head?: string },
  v2Doc?: { instances: PairedInstanceLike[] } | null
) {
  const instances = v1Doc.instances || [];
  const n = instances.length;
  const noRes = instances.filter((i) => i.no_konoha.grade.resolved).length;
  const yesRes = instances.filter((i) => i.with_konoha.grade.resolved).length;
  const konohaOnly = instances.filter((i) => !i.no_konoha.grade.resolved && i.with_konoha.grade.resolved).length;
  const baseOnly = instances.filter((i) => i.no_konoha.grade.resolved && !i.with_konoha.grade.resolved).length;

  const mcnemar = exactMcNemarTest(konohaOnly, baseOnly);
  const bootstrapCi = pairedBootstrapDiffCi(
    instances.map((i) => ({ noResolved: i.no_konoha.grade.resolved, withResolved: i.with_konoha.grade.resolved }))
  );

  const noCostSum = instances.reduce((s, i) => s + i.no_konoha.nominal_cost_usd, 0);
  const yesCostSum = instances.reduce((s, i) => s + i.with_konoha.nominal_cost_usd, 0);
  const noCostPerResolved = noRes > 0 ? Number((noCostSum / noRes).toFixed(6)) : null;
  const yesCostPerResolved = yesRes > 0 ? Number((yesCostSum / yesRes).toFixed(6)) : null;
  const noRawReadSum = instances.reduce((s, i) => s + _rawReadFileCount(i.no_konoha), 0);
  const yesRawReadSum = instances.reduce((s, i) => s + _rawReadFileCount(i.with_konoha), 0);

  const yesPct = n > 0 ? Number(((yesRes / n) * 100).toFixed(2)) : 0;
  const noPct = n > 0 ? Number(((noRes / n) * 100).toFixed(2)) : 0;
  const costReduced = yesCostPerResolved !== null && noCostPerResolved !== null ? yesCostPerResolved <= noCostPerResolved : yesCostSum <= noCostSum;
  const rawReadsReduced = yesRawReadSum < noRawReadSum;

  const headlineClaim = mcnemar.significant_p05 && mcnemar.net_gain > 0
    ? 'statistically significant paired resolve gain with Konoha'
    : bootstrapCi.non_inferior_at_margin && costReduced && rawReadsReduced
      ? 'accuracy not reduced (non-inferiority within a stated margin), cost per resolved task and raw read_file calls reduced'
      : 'not distinguishable from noise';

  const byGroup: Record<string, ReturnType<typeof _summarizeBucket>> = {};
  for (const grp of ['Django', 'Sphinx', 'Other'] as const) {
    byGroup[grp] = _summarizeBucket(instances.filter((i) => envHelpers.classifyRepoGroup(i.repo) === grp));
  }

  const byDifficulty: Record<string, ReturnType<typeof _summarizeBucket>> = {};
  const diffKeys = [...new Set(instances.map((i) => (i.difficulty || 'unknown').trim() || 'unknown'))].sort();
  for (const key of diffKeys) {
    byDifficulty[key] = _summarizeBucket(instances.filter((i) => ((i.difficulty || 'unknown').trim() || 'unknown') === key));
  }

  const backfillStatuses: Record<string, number> = {};
  const backfillMsList: number[] = [];
  let incompleteCalls = 0;
  let impactPresentCalls = 0;
  let codeSymbolCalls = 0;
  for (const inst of instances) {
    const tel = inst.with_konoha.arm_telemetry;
    if (!tel) continue;
    backfillStatuses[tel.index_backfill_status] = (backfillStatuses[tel.index_backfill_status] || 0) + 1;
    if (typeof tel.index_backfill_ms === 'number') backfillMsList.push(tel.index_backfill_ms);
    incompleteCalls += tel.index_incomplete_calls;
    impactPresentCalls += tel.impact_summary_calls;
    codeSymbolCalls += tel.code_symbol_calls;
  }

  let repeatVariance: Record<string, unknown> | null = null;
  if (v2Doc && Array.isArray(v2Doc.instances)) {
    const v2ById = new Map(v2Doc.instances.map((x) => [x.instance_id, x]));
    const noFlips: string[] = [];
    const yesFlips: string[] = [];
    for (const inst of instances) {
      const r2 = v2ById.get(inst.instance_id);
      if (!r2) continue;
      if (inst.no_konoha.grade.resolved !== r2.no_konoha.grade.resolved) noFlips.push(inst.instance_id);
      if (inst.with_konoha.grade.resolved !== r2.with_konoha.grade.resolved) yesFlips.push(inst.instance_id);
    }
    repeatVariance = { no_konoha_flips: noFlips.length, with_konoha_flips: yesFlips.length, no_flip_ids: noFlips, with_flip_ids: yesFlips };
  }

  return {
    model: v1Doc.harness?.model || 'unknown',
    git_head: v1Doc.git_head || 'unknown',
    n,
    target_konoha_pct: TARGET_KONOHA_PCT,
    target_met: yesPct >= TARGET_KONOHA_PCT,
    no_konoha: { resolved: noRes, resolved_pct: noPct, total_cost_usd: Number(noCostSum.toFixed(6)), cost_per_resolved_usd: noCostPerResolved, raw_read_file_calls: noRawReadSum },
    with_konoha: { resolved: yesRes, resolved_pct: yesPct, total_cost_usd: Number(yesCostSum.toFixed(6)), cost_per_resolved_usd: yesCostPerResolved, raw_read_file_calls: yesRawReadSum },
    mcnemar,
    bootstrap_95_ci: bootstrapCi,
    headline_claim: headlineClaim,
    wilcoxon: {
      billed_tokens: wilcoxonSignedRank(instances.map((i) => [i.no_konoha.usage.input_tokens + i.no_konoha.usage.output_tokens, i.with_konoha.usage.input_tokens + i.with_konoha.usage.output_tokens])),
      total_tokens: wilcoxonSignedRank(instances.map((i) => [i.no_konoha.usage.total_tokens, i.with_konoha.usage.total_tokens])),
      nominal_cost_usd: wilcoxonSignedRank(instances.map((i) => [i.no_konoha.nominal_cost_usd, i.with_konoha.nominal_cost_usd])),
      duration_seconds: wilcoxonSignedRank(instances.map((i) => [i.no_konoha.duration_seconds, i.with_konoha.duration_seconds])),
      raw_read_file_calls: wilcoxonSignedRank(instances.map((i) => [_rawReadFileCount(i.no_konoha), _rawReadFileCount(i.with_konoha)])),
      run_command_calls: wilcoxonSignedRank(instances.map((i) => [_runCommandCount(i.no_konoha), _runCommandCount(i.with_konoha)]))
    },
    grouped_repos: byGroup,
    per_difficulty: byDifficulty,
    konoha_telemetry: {
      backfill_statuses: backfillStatuses,
      median_backfill_ms: backfillMsList.length > 0 ? Number(_median(backfillMsList).toFixed(1)) : null,
      index_incomplete_calls: incompleteCalls,
      code_symbol_calls: codeSymbolCalls,
      impact_summary_calls: impactPresentCalls
    },
    repeat_variance: repeatVariance
  };
}

function _getArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--') ? process.argv[idx + 1] : null;
}

if (require.main === module) {
  const artPath = path.resolve(ROOT, _getArg('--artifact') || DEFAULT_ARTIFACT_PATH);
  if (!fs.existsSync(artPath)) {
    console.error(`Missing SWE-bench artifact: ${artPath}`);
    process.exit(1);
  }
  const v2Arg = _getArg('--v2');
  const v1 = JSON.parse(fs.readFileSync(artPath, 'utf8'));
  let v2 = null;
  if (v2Arg) {
    const v2Path = path.resolve(ROOT, v2Arg);
    if (!fs.existsSync(v2Path)) {
      console.error(`Missing v2 SWE-bench artifact: ${v2Path}`);
      process.exit(1);
    }
    v2 = JSON.parse(fs.readFileSync(v2Path, 'utf8'));
  }
  console.log(JSON.stringify(analyzeArtifact(v1, v2), null, 2));
}

module.exports = {
  NON_INFERIORITY_MARGIN_PP,
  TARGET_KONOHA_PCT,
  exactMcNemarTest,
  pairedBootstrapDiffCi,
  wilcoxonSignedRank,
  analyzeArtifact
};
