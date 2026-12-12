#!/usr/bin/env node
'use strict';

/**
 * scripts/bench_migration.ts — require/dispatch cost of the module layout.
 *
 * Runs one fixed workload against a checkout given as the first argument, so the
 * pre-migration revision and the current tree are measured by the same script,
 * the same Node binary and the same iteration counts. It measures the interface
 * every caller uses (`require('./src/file_tools_router')`), which is the part the
 * JS-to-TS migration changed: a direct module before, a shim into `dist/` after.
 *
 * Usage: node scripts/bench_migration.ts <repo-root> [--json]
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const RUNS = 7;
const DISPATCH_ITERATIONS = 200;

function resolveRouterTarget(root: string): string {
  if (fs.existsSync(path.join(root, 'dist', 'src', 'file_tools_router.js'))) {
    return './dist/src/file_tools_router.js';
  }
  if (fs.existsSync(path.join(root, 'src', 'file_tools_router.js'))) {
    return './src/file_tools_router';
  }
  return './src/file_tools_router.ts';
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function round(value) {
  return Math.round(value * 100) / 100;
}

/** One cold require measured in a fresh process, so module cache cannot help. */
function coldRequireMs(root) {
  const target = resolveRouterTarget(root);
  const probe = `
const started = process.hrtime.bigint();
const mod = require(${JSON.stringify(target)});
const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
process.stdout.write(JSON.stringify({ ms: elapsed, tools: mod.listToolSchemas().length }));
`;
  const res = spawnSync(process.execPath, ['-e', probe], { cwd: root, encoding: 'utf8', timeout: 120000 });
  if (res.status !== 0) throw new Error(`cold require failed in ${root}: ${(res.stderr || '').slice(0, 400)}`);
  return JSON.parse(res.stdout);
}

/** Dispatch cost inside one warm process. */
function dispatchBench(root) {
  const target = resolveRouterTarget(root);
  const probe = `
const { dispatchTool } = require(${JSON.stringify(target)});
const args = { path: 'README.md', max_lines: 50 };
const started = process.hrtime.bigint();
let ok = 0;
for (let i = 0; i < ${DISPATCH_ITERATIONS}; i++) {
  const out = dispatchTool('read_file_head', args);
  if (out && typeof out.text === 'string') ok++;
}
const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
process.stdout.write(JSON.stringify({ totalMs: elapsed, ok }));
`;
  const res = spawnSync(process.execPath, ['-e', probe], { cwd: root, encoding: 'utf8', timeout: 180000 });
  if (res.status !== 0) throw new Error(`dispatch bench failed in ${root}: ${(res.stderr || '').slice(0, 400)}`);
  return JSON.parse(res.stdout);
}

function measure(root: string) {
  const requireSamples: number[] = [];
  let tools = 0;
  for (let i = 0; i < RUNS; i++) {
    const sample = coldRequireMs(root);
    requireSamples.push(sample.ms);
    tools = sample.tools;
  }
  const dispatch = dispatchBench(root);
  return {
    root,
    runs: RUNS,
    canonical_tools: tools,
    cold_require_ms: { samples: requireSamples.map(round), median: round(median(requireSamples)) },
    dispatch: {
      iterations: DISPATCH_ITERATIONS,
      total_ms: round(dispatch.totalMs),
      per_call_ms: round(dispatch.totalMs / DISPATCH_ITERATIONS),
      ok: dispatch.ok
    },
    node: process.version,
    platform: `${process.platform}-${process.arch}`
  };
}

if (require.main === module) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
  const result = measure(root);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

module.exports = { measure, median };