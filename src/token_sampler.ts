'use strict';

/**
 * src/token_sampler.ts
 * Deterministic cl100k_base token counting using pure-JS js-tiktoken with
 * explicit fallback chain (pure-JS -> python -> byte heuristic).
 */

import * as path from 'path';
import * as fs from 'fs';
import { spawnSync } from 'child_process';

interface TokenizerLike {
  countTokens: (text: string) => number;
}

interface TiktokenEncoderLike {
  encode: (text: string, allowedSpecial?: 'all' | string[], disallowedSpecial?: 'all' | string[]) => number[];
}

interface TiktokenLiteModule {
  Tiktoken: new (ranks: Record<string, unknown>) => TiktokenEncoderLike;
}

export interface CountTiktokenOptions {
  pureJsOnly?: boolean;
}

export interface GetDriftMetricsOptions {
  force?: boolean;
}

export interface DriftMetrics {
  sampleCount: number;
  totalBytes: number;
  totalTiktokenTokens: number;
  totalHeuristicTokens: number;
  empiricalBytesPerToken: number;
  divergencePct: number;
  status: 'healthy' | 'drift_detected';
  isHealthy: boolean;
  alertMessage: string | null;
  estimatorUsed: string;
  timestamp: string;
}

let _pureJsTokenizer: TokenizerLike | false | null = null;
let _lastEstimator = 'pure_js_cl100k';
let _cachedDrift: DriftMetrics | null = null;
let _lastSampleTime = 0;
const CACHE_TTL_MS = 60 * 1000;

function _getPureJsTokenizer(): TokenizerLike | null {
  if (_pureJsTokenizer === null) {
    try {
      const { Tiktoken } = require('js-tiktoken/lite') as TiktokenLiteModule;
      const rawRanks = require('js-tiktoken/ranks/cl100k_base') as
        | { default?: Record<string, unknown> }
        | Record<string, unknown>;
      const cl100kBase =
        rawRanks && typeof rawRanks === 'object' && 'default' in rawRanks && rawRanks.default
          ? (rawRanks.default as Record<string, unknown>)
          : (rawRanks as Record<string, unknown>);
      const encoder = new Tiktoken(cl100kBase);
      _pureJsTokenizer = {
        countTokens: (text: string): number => encoder.encode(text, [], []).length
      };
    } catch (_) {
      _pureJsTokenizer = false;
    }
  }
  return _pureJsTokenizer || null;
}

function getLastEstimatorUsed(): string {
  return _lastEstimator;
}

function _countPureJs(tokenizer: TokenizerLike | null, text: string): number | null {
  if (!tokenizer || typeof tokenizer.countTokens !== 'function') return null;
  try {
    const count = tokenizer.countTokens(text);
    if (typeof count === 'number' && !isNaN(count) && count >= 0) return count;
  } catch (_) {
    /* fallback to python */
  }
  return null;
}

function _countPython(text: string): number | null {
  try {
    const res = spawnSync('python3', [
      '-c',
      'import tiktoken, sys; enc = tiktoken.get_encoding("cl100k_base"); print(len(enc.encode(sys.stdin.read())))'
    ], {
      input: text,
      encoding: 'utf8',
      timeout: 3000
    });
    if (res.status === 0 && res.stdout) {
      const parsed = parseInt(res.stdout.trim(), 10);
      if (!isNaN(parsed) && parsed >= 0) return parsed;
    }
  } catch (_) {
    /* fallback to byte heuristic */
  }
  return null;
}

/**
 * Counts exact cl100k_base tokens for a given string using pure-JS js-tiktoken,
 * with explicit fallback chain to python and byte heuristic.
 */
function countTiktoken(text: unknown, options: CountTiktokenOptions = {}): number {
  if (!text || typeof text !== 'string') return 0;
  const byteLen = Buffer.byteLength(text, 'utf8');
  if (byteLen === 0) return 0;

  const pureCount = _countPureJs(_getPureJsTokenizer(), text);
  if (pureCount !== null) {
    _lastEstimator = 'pure_js_cl100k';
    return pureCount;
  }

  if (!options.pureJsOnly) {
    const pyCount = _countPython(text);
    if (pyCount !== null) {
      _lastEstimator = 'python_tiktoken';
      return pyCount;
    }
  }

  _lastEstimator = 'byte_heuristic';
  return Math.floor(byteLen / 4);
}

function _firstExistingPath(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function _gatherSampleCorpus(): string[] {
  const samples: string[] = [];
  for (const candidate of ['./file_tools_router', '../src/file_tools_router']) {
    try {
      const router = require(candidate) as { listToolSchemas?: () => unknown[] };
      if (typeof router.listToolSchemas === 'function') {
        samples.push(JSON.stringify(router.listToolSchemas().slice(0, 3)));
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') continue;
      break;
    }
  }

  const candidateGroups = [
    [
      path.join(__dirname, 'templates', 'skills', 'sannin-skill', 'SKILL.md'),
      path.resolve(__dirname, '..', '..', 'src', 'templates', 'skills', 'sannin-skill', 'SKILL.md'),
      path.resolve(__dirname, '..', 'src', 'templates', 'skills', 'sannin-skill', 'SKILL.md')
    ],
    [
      path.resolve(__dirname, '..', '..', 'packages', 'kernel', 'dist', 'db_savings.js'),
      path.resolve(__dirname, '..', 'packages', 'kernel', 'dist', 'db_savings.js')
    ]
  ];
  for (const group of candidateGroups) {
    const p = _firstExistingPath(group);
    if (!p) continue;
    try {
      samples.push(fs.readFileSync(p, 'utf8').slice(0, 4000));
    } catch (_) { /* ignore */ }
  }
  return samples;
}

function getDriftMetrics(options: GetDriftMetricsOptions = {}): DriftMetrics {
  const now = Date.now();
  if (!options.force && _cachedDrift && (now - _lastSampleTime < CACHE_TTL_MS)) {
    return _cachedDrift;
  }

  const samples = _gatherSampleCorpus();

  let totalBytes = 0;
  let totalTiktoken = 0;
  let totalHeuristic = 0;

  for (let i = 0; i < samples.length; i++) {
    const text = samples[i];
    const bytes = Buffer.byteLength(text, 'utf8');
    const tik = countTiktoken(text);
    const heur = Math.floor(bytes / 4);

    totalBytes += bytes;
    totalTiktoken += tik;
    totalHeuristic += heur;
  }

  if (totalTiktoken === 0) totalTiktoken = 1;
  const empiricalBytesPerToken = Number((totalBytes / totalTiktoken).toFixed(3));
  const diffTokens = totalHeuristic - totalTiktoken;
  const divergencePct = Number(((Math.abs(diffTokens) / totalTiktoken) * 100).toFixed(2));

  const isHealthy = divergencePct <= 5.0;
  const status = isHealthy ? 'healthy' : 'drift_detected';
  const alertMessage = isHealthy
    ? null
    : `Heuristic drift warning: /4 formula diverges by ${divergencePct}% from cl100k_base (ratio: ${empiricalBytesPerToken} bytes/token).`;

  _cachedDrift = {
    sampleCount: samples.length,
    totalBytes,
    totalTiktokenTokens: totalTiktoken,
    totalHeuristicTokens: totalHeuristic,
    empiricalBytesPerToken,
    divergencePct,
    status,
    isHealthy,
    alertMessage,
    estimatorUsed: _lastEstimator,
    timestamp: new Date().toISOString()
  };
  _lastSampleTime = now;

  return _cachedDrift;
}

export {
  countTiktoken,
  getLastEstimatorUsed,
  getDriftMetrics
};
