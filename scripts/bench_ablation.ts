#!/usr/bin/env node
'use strict';

/**
 * scripts/bench_ablation.ts
 * Isolated token-optimization ablations on the unchanged bench_trust workload.
 * Each variant toggles exactly one optimization; the no-Konoha baseline is
 * re-measured per repeat so every delta is paired.
 *
 * Usage:
 *   node scripts/bench_ablation.ts --run [--repeats 2] [--model <id>] [--limit 1] [--variant <name>]
 *
 * Token source is provider-reported opencode JSON telemetry only.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT_PATH = path.join(ROOT, 'docs', 'benchmarks', 'token-optimization-ablation.json');
const COMMAND_FILE = path.join(os.homedir(), '.config', 'opencode', 'command', 'konoha.md');
const FASTPATH_PREFIX = '0. Fast-path:';
const bench = require('./bench_trust.ts');

interface Variant {
  name: string;
  tracks: string[];
  profile: 'full' | 'core';
  tight: boolean;
  fastPath: boolean;
  prefix?: 'command' | 'none';
  agent?: string;
}

const VARIANTS: Variant[] = [
  { name: 'full_58tools', tracks: [], profile: 'full', tight: false, fastPath: false },
  { name: 'track1_core_tools', tracks: ['1'], profile: 'core', tight: false, fastPath: false },
  { name: 'track2_fastpath', tracks: ['2'], profile: 'full', tight: false, fastPath: true },
  { name: 'track3_tight_bounds', tracks: ['3'], profile: 'full', tight: true, fastPath: false },
  { name: 'combined_tracks_1_2_3', tracks: ['1', '2', '3'], profile: 'core', tight: true, fastPath: true },
  { name: 'lazy_optin_default_turn', tracks: ['lazy'], profile: 'core', tight: false, fastPath: true, prefix: 'none' },
  { name: 'konoha_workflow_agent', tracks: ['lazy'], profile: 'core', tight: false, fastPath: true, agent: 'konoha-workflow' }
];

interface ArmRun {
  variant: string;
  repeat: number;
  task: string;
  arm: 'no_konoha' | 'with_konoha';
  total_tokens: number;
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  turns: number;
  duration_ms: number;
  attempts: number;
  exit_code: number;
  passed: boolean;
  reason: string;
  actual?: string;
  error?: string;
}

function readCommandBody(): string | null {
  if (!fs.existsSync(COMMAND_FILE)) return null;
  const body = fs.readFileSync(COMMAND_FILE, 'utf8');
  return /^generated_by:\s*konoha\s*$/m.test(body) ? body : null;
}

function writeFastPath(original: string, enabled: boolean): void {
  const body = enabled
    ? original
    : original.split('\n').filter((line) => !line.startsWith(FASTPATH_PREFIX)).join('\n');
  fs.writeFileSync(COMMAND_FILE, body, 'utf8');
}

function invoke(prompt: string, model: string, env: Record<string, string>, konoha: boolean, agent?: string) {
  const cfg = {
    mcp: { konoha: { enabled: konoha }, aislop: { enabled: process.env.KONOHA_BENCH_AISLOP === '1' } },
    ...bench.benchProviderConfig()
  };
  const args = ['run', '--model', model, '--format', 'json'];
  if (agent) args.push('--agent', agent);
  args.push(prompt);
  const started = Date.now();
  const res = spawnSync('opencode', args, {
    cwd: ROOT,
    encoding: 'utf8',
    input: '',
    timeout: 90000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(cfg), ...env }
  });
  return {
    durationMs: Date.now() - started,
    exitCode: typeof res.status === 'number' ? res.status : 1,
    stdout: res.stdout || '',
    stderr: res.stderr || ''
  };
}

function variantEnv(variant: Variant): Record<string, string> {
  const env: Record<string, string> = { KONOHA_MCP_PROFILE: variant.profile };
  if (variant.tight) env.KONOHA_TIGHT_BOUNDED = '1';
  return env;
}

function apiErrorFrom(stdout: string): string | null {
  for (const line of String(stdout || '').split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const evt = JSON.parse(line);
      if (evt.type === 'error') return String(evt.error?.data?.message || evt.error?.name || 'api error').slice(0, 200);
    } catch {
      continue;
    }
  }
  return null;
}

function runArm(opts: {
  variant: Variant | null;
  repeat: number;
  task: { id: string; prompt: string; expected: Record<string, unknown> };
  model: string;
}): ArmRun {
  const konoha = opts.variant !== null;
  const prompt = konoha
    ? ((opts.variant?.prefix ?? 'command') === 'none' ? opts.task.prompt : `/konoha ${opts.task.prompt}`)
    : opts.task.prompt;
  const env = opts.variant ? variantEnv(opts.variant) : {};
  // The owner's 9router rotates upstream connections, so a stable route can
  // answer 404/429 on one attempt. Retry only when no provider turn arrived.
  let raw = invoke(prompt, opts.model, env, konoha, opts.variant?.agent);
  let parsed = bench.parseOpenCodeJsonStream(raw.stdout);
  let attempts = 1;
  while (parsed.turns.length === 0 && attempts < 3) {
    attempts += 1;
    process.stderr.write(`[ablation]   retry ${attempts} (${apiErrorFrom(raw.stdout) || 'no turns'})\n`);
    raw = invoke(prompt, opts.model, env, konoha, opts.variant?.agent);
    parsed = bench.parseOpenCodeJsonStream(raw.stdout);
  }
  const totals = bench.sumTurns(parsed.turns);
  const grade = bench.gradeResponse(parsed.text, opts.task.expected);
  const run: ArmRun = {
    variant: opts.variant ? opts.variant.name : 'no_konoha_baseline',
    repeat: opts.repeat,
    task: opts.task.id,
    arm: konoha ? 'with_konoha' : 'no_konoha',
    total_tokens: totals.total_tokens,
    input_tokens: totals.input_tokens,
    cache_read_tokens: totals.cache_read_tokens,
    cache_write_tokens: totals.cache_write_tokens,
    output_tokens: totals.output_tokens,
    reasoning_tokens: totals.reasoning_tokens,
    turns: totals.turns,
    duration_ms: raw.durationMs,
    attempts,
    exit_code: raw.exitCode,
    passed: grade.passed,
    reason: grade.reason
  };
  const err = apiErrorFrom(raw.stdout) || (raw.stderr ? raw.stderr.trim().slice(0, 300) : null);
  if (err) run.error = err;
  if (!run.passed) run.actual = String(grade.actual).slice(0, 500);
  return run;
}

function pct(base: number, yes: number): number | null {
  return base > 0 ? Number((((yes - base) / base) * 100).toFixed(2)) : null;
}

function aggregate(name: string, variant: Variant | null, runs: ArmRun[], baselines: ArmRun[]) {
  const yes = runs.filter((r) => r.arm === 'with_konoha');
  const no = baselines.filter((r) => r.arm === 'no_konoha');
  const fieldSum = (list: ArmRun[], field: keyof ArmRun): number =>
    list.reduce((sum, r) => sum + Number(r[field] || 0), 0);
  const breakdown = (list: ArmRun[]) => ({
    uncached_input_tokens: fieldSum(list, 'input_tokens'),
    cache_read_tokens: fieldSum(list, 'cache_read_tokens'),
    cache_write_tokens: fieldSum(list, 'cache_write_tokens'),
    output_tokens: fieldSum(list, 'output_tokens'),
    reasoning_tokens: fieldSum(list, 'reasoning_tokens'),
    total_tokens: fieldSum(list, 'total_tokens'),
    turns: fieldSum(list, 'turns')
  });
  const yesTokens = yes.reduce((sum, r) => sum + r.total_tokens, 0);
  const noTokens = no.reduce((sum, r) => sum + r.total_tokens, 0);
  const series = yes.length ? yes : no;
  const perTask = [...new Set(series.map((r) => r.task))].map((task) => {
    const t = yes.filter((r) => r.task === task);
    const b = no.filter((r) => r.task === task);
    return {
      task,
      with_konoha_tokens: t.reduce((s, r) => s + r.total_tokens, 0),
      no_konoha_tokens: b.reduce((s, r) => s + r.total_tokens, 0),
      delta_pct: pct(
        b.reduce((s, r) => s + r.total_tokens, 0),
        t.reduce((s, r) => s + r.total_tokens, 0)
      ),
      turns_with: t.reduce((s, r) => s + r.turns, 0),
      turns_without: b.reduce((s, r) => s + r.turns, 0),
      accuracy_with: `${t.filter((r) => r.passed).length}/${t.length}`,
      accuracy_without: `${b.filter((r) => r.passed).length}/${b.length}`
    };
  });
  const perRepeat = [...new Set(series.map((r) => r.repeat))].map((repeat) => {
    const t = yes.filter((r) => r.repeat === repeat).reduce((s, r) => s + r.total_tokens, 0);
    const b = no.filter((r) => r.repeat === repeat).reduce((s, r) => s + r.total_tokens, 0);
    return { repeat, with_konoha_tokens: t, no_konoha_tokens: b, delta_pct: pct(b, t) };
  });
  return {
    name,
    tracks: variant ? variant.tracks : [],
    env: variant ? variantEnv(variant) : {},
    runs: yes.length + no.length,
    token_breakdown: {
      with_konoha: breakdown(yes),
      no_konoha: breakdown(no),
      delta: {
        uncached_input_tokens: fieldSum(yes, 'input_tokens') - fieldSum(no, 'input_tokens'),
        cache_read_tokens: fieldSum(yes, 'cache_read_tokens') - fieldSum(no, 'cache_read_tokens'),
        cache_write_tokens: fieldSum(yes, 'cache_write_tokens') - fieldSum(no, 'cache_write_tokens'),
        output_tokens: fieldSum(yes, 'output_tokens') - fieldSum(no, 'output_tokens'),
        reasoning_tokens: fieldSum(yes, 'reasoning_tokens') - fieldSum(no, 'reasoning_tokens'),
        total_tokens: yesTokens - noTokens
      }
    },
    totals: {
      with_konoha_tokens: yesTokens,
      no_konoha_tokens: noTokens,
      delta_tokens: yesTokens - noTokens,
      delta_pct: pct(noTokens, yesTokens)
    },
    per_repeat: perRepeat,
    per_task: perTask,
    accuracy: {
      with_konoha: `${yes.filter((r) => r.passed).length}/${yes.length}`,
      no_konoha: `${no.filter((r) => r.passed).length}/${no.length}`
    },
    failures: runs
      .filter((r) => r.exit_code !== 0 || r.turns === 0)
      .map((r) => ({ variant: r.variant, repeat: r.repeat, task: r.task, arm: r.arm, exit_code: r.exit_code, error: r.error }))
  };
}

function runArmSet(
  tasks: ReturnType<typeof bench.getGroundTruthTasks>,
  variant: (typeof VARIANTS)[number] | null,
  repeat: number,
  model: string,
  rawRuns: ArmRun[]
): void {
  for (const task of tasks) {
    const label = variant ? `${task.id} ${variant.name}` : `${task.id} baseline`;
    process.stderr.write(`[ablation] r${repeat} ${label}...\n`);
    rawRuns.push(runArm({ variant, repeat, task, model }));
  }
}

function runRepeatPass(
  tasks: ReturnType<typeof bench.getGroundTruthTasks>,
  repeat: number,
  model: string,
  only: string[] | null,
  original: string,
  rawRuns: ArmRun[]
): void {
  runArmSet(tasks, null, repeat, model, rawRuns);
  for (const variant of VARIANTS) {
    if (only && !only.includes(variant.name)) continue;
    writeFastPath(original, variant.fastPath);
    runArmSet(tasks, variant, repeat, model, rawRuns);
    writeFastPath(original, true);
  }
}

function runAblation(model: string, repeats: number, limit: number, only: string[] | null) {
  const original = readCommandBody();
  if (!original) throw new Error(`Konoha command file missing or not Konoha-owned: ${COMMAND_FILE}`);
  const rawRuns: ArmRun[] = [];
  try {
    const tasks = bench.getGroundTruthTasks().slice(0, limit > 0 ? limit : undefined);
    for (let repeat = 1; repeat <= repeats; repeat += 1) {
      runRepeatPass(tasks, repeat, model, only, original, rawRuns);
    }
  } finally {
    fs.writeFileSync(COMMAND_FILE, original, 'utf8');
  }
  const vars = only ? VARIANTS.filter((v) => only.includes(v.name)) : VARIANTS;
  return {
    benchmark: 'konoha-token-optimization-ablation',
    generated_at: new Date().toISOString(),
    git_head: spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim(),
    token_source: 'provider_reported',
    byte_inference_used: false,
    harness: {
      client: 'opencode',
      version: (spawnSync('opencode', ['--version'], { encoding: 'utf8' }).stdout || '').trim(),
      model
    },
    sample_size: { tasks: limit > 0 ? limit : 6, repeats, variants: vars.length, excluded_delegates: ['yamanaka'] },
    baseline: aggregate('no_konoha_baseline', null, rawRuns.filter((r) => r.arm === 'no_konoha'), rawRuns.filter((r) => r.arm === 'no_konoha')),
    variants: vars.map((v) =>
      aggregate(
        v.name,
        v,
        rawRuns.filter((r) => r.arm === 'with_konoha' && r.variant === v.name),
        rawRuns.filter((r) => r.arm === 'no_konoha')
      )
    ),
    runs: rawRuns,
    limitations: [
      'Short read-only tasks with a 100% accuracy ceiling on both arms; does not generalize to long refactors.',
      'Prompt-cache warmth varies between invocations; per-repeat spread reports that variance.',
      'Gemini was not used for any arm (owner restriction).',
      'Yamanaka delegate is excluded while withheld as experimental on 2.2.* (docs/architecture/SCOPE.md; tests/run_all.ts UNRELEASED_PREFIXES).'
    ]
  };
}

if (require.main === module) {
  const arg = (flag: string, fallback: string | null): string | null => {
    const i = process.argv.indexOf(flag);
    return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
  };
  try {
    if (!process.argv.includes('--run')) {
      console.error('Usage: node scripts/bench_ablation.ts --run [--repeats 2] [--model <id>] [--limit 6] [--variant <name>]');
      process.exit(1);
    }
    const model = arg('--model', process.env.KONOHA_BENCH_MODEL || 'opencode/deepseek-v4.1-flash-free') as string;
    const repeats = Number(arg('--repeats', '2'));
    const limit = Number(arg('--limit', '6'));
    const only = arg('--variant', null);
    const result = runAblation(model, repeats, limit, only ? only.split(',') : null);
    const outPath = arg('--out', OUT_PATH) as string;
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    for (const v of result.variants) {
      console.log(`${v.name}: ${v.totals.with_konoha_tokens} vs ${v.totals.no_konoha_tokens} (${v.totals.delta_pct}%), accuracy ${v.accuracy.with_konoha} / ${v.accuracy.no_konoha}`);
    }
    process.exit(0);
  } catch (err) {
    console.error('Ablation failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}