'use strict';

import * as path from 'node:path';

const { C, header, log, success, warn, error } = require('../lib/format');
const codeIntelTools = require('../../src/code_intel/tools');

interface CodeRootRow {
  root?: string;
  status?: string;
  files?: number;
  symbols?: number;
  chunks?: number;
  indexed_at?: string | null;
  error?: string | null;
}

function showCodeHelp(): void {
  header('Code Intelligence CLI');
  log(`  ${C.cyan}Usage:${C.reset}  konoha code <subcommand> [options]`);
  log('');
  log(`  ${C.bold}Subcommands:${C.reset}`);
  log(`    ${C.cyan}status${C.reset} [--root <path>] [--json]              Inspect indexed roots and failure counts`);
  log(`    ${C.cyan}index${C.reset} [path] [--force] [--embed] [--json]    Index or refresh a repository AST + FTS5 index`);
  log('');
}

function parseOptionValue(args: string[], flag: string): { value: string | undefined; rest: string[] } {
  const rest: string[] = [];
  let value: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === flag && args[i + 1]) {
      value = args[i + 1];
      i += 1;
    } else if (arg.startsWith(`${flag}=`)) {
      value = arg.slice(flag.length + 1);
    } else {
      rest.push(arg);
    }
  }
  return { value, rest };
}

function summarizeRoots(roots: CodeRootRow[]) {
  let freshRoots = 0;
  let staleRoots = 0;
  let failedRoots = 0;
  let failedFiles = 0;
  let totalFiles = 0;
  for (const r of roots) {
    const f = Number(r.files || 0);
    totalFiles += f;
    if (r.status === 'fresh' || r.status === 'ready') freshRoots += 1;
    else if (r.status === 'failed') {
      failedRoots += 1;
      failedFiles += f;
    } else {
      staleRoots += 1;
    }
  }
  return {
    total_roots: roots.length,
    fresh_roots: freshRoots,
    stale_roots: staleRoots,
    failed_roots: failedRoots,
    total_files: totalFiles,
    failed_files: failedFiles
  };
}

function handleCodeStatus(args: string[]): void {
  const jsonOutput = args.includes('--json');
  const parsed = parseOptionValue(args.filter((a) => a !== '--json'), '--root');
  const rootArg = parsed.value || parsed.rest.find((a) => !a.startsWith('-'));
  const status = codeIntelTools.code_status(rootArg ? { root: path.resolve(rootArg) } : {}) as {
    fts_available?: boolean;
    semantic_status?: string;
    roots?: CodeRootRow[];
  };
  const roots = Array.isArray(status.roots) ? status.roots : [];
  const summary = summarizeRoots(roots);

  if (jsonOutput) {
    log(JSON.stringify({ ...status, ...summary }, null, 2));
    return;
  }

  header('Native Code Intelligence Status');
  log(`  FTS5: ${status.fts_available ? C.green + 'online' : C.red + 'unavailable'}${C.reset}  ·  Semantic: ${C.cyan}${status.semantic_status || 'unknown'}${C.reset}`);
  log(`  Roots: ${summary.total_roots} (${summary.fresh_roots} fresh, ${summary.stale_roots} stale, ${summary.failed_roots} failed)`);
  log(`  Total files: ${summary.total_files}  ·  Failed files: ${summary.failed_files}`);
  log('');

  if (roots.length === 0) {
    warn('No code repositories indexed yet. Run: konoha code index .');
    return;
  }

  for (const r of roots) {
    const color = r.status === 'fresh' || r.status === 'ready' ? C.green : r.status === 'failed' ? C.red : C.yellow;
    log(`  [${color}${r.status || 'unknown'}${C.reset}] ${r.root || '(unknown)'}`);
    log(`    Files: ${r.files ?? 0}  ·  Symbols: ${r.symbols ?? 0}  ·  Chunks: ${r.chunks ?? 0}  ·  Indexed: ${r.indexed_at || 'pending'}`);
    if (r.error) {
      error(`    Error: ${r.error}`);
    }
  }
}

async function handleCodeIndex(args: string[]): Promise<void> {
  const jsonOutput = args.includes('--json');
  const force = args.includes('--force');
  const embed = args.includes('--embed');
  const cleanArgs = args.filter((a) => !['--json', '--force', '--embed', '--no-embed'].includes(a));
  const parsed = parseOptionValue(cleanArgs, '--root');
  const target = parsed.value || parsed.rest.find((a) => !a.startsWith('-')) || process.cwd();
  const absTarget = path.resolve(target);

  const result = await codeIntelTools.code_index_async({
    root: absTarget,
    force,
    embed
  }) as Record<string, unknown>;

  if (jsonOutput) {
    log(JSON.stringify(result, null, 2));
    return;
  }

  success(`Indexed ${result.root} [${result.status}] in ${result.duration_ms}ms`);
  log(`  Files: ${result.files} (indexed_now=${result.indexed_now}, unchanged=${result.unchanged}, errors=${result.errors}) · Symbols: ${result.symbols} · Chunks: ${result.chunks}`);
  if (result.semantic_skipped) {
    log(`  Semantic: skipped (${result.semantic_skipped})`);
  }
}

async function cmdCode(args: string[] = []): Promise<void> {
  const sub = args[0];
  if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
    showCodeHelp();
    return;
  }
  if (sub === 'status') {
    handleCodeStatus(args.slice(1));
    return;
  }
  if (sub === 'index') {
    await handleCodeIndex(args.slice(1));
    return;
  }
  error(`Unknown code subcommand: ${sub}`);
  showCodeHelp();
  process.exitCode = 1;
}

export { cmdCode, showCodeHelp };
