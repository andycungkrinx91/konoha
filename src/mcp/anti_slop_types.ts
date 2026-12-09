/**
 * src/mcp/anti_slop_types.ts — Shared scanner result/option types.
 */
'use strict';

export interface SlopFinding {
  rule?: string;
  message?: string;
  severity?: string;
  level?: string;
  file?: string;
  line?: number;
  snippet?: string;
  [key: string]: unknown;
}

export interface AislopScanResult {
  ok: boolean;
  pass: boolean;
  available: boolean;
  score: number;
  findings: SlopFinding[];
  errors: number;
  warnings: number;
  total_issues?: number;
  error: string | null;
  gate_stage?: 'intermediate' | 'final';
  scan_mode?: 'incremental' | 'full';
  scanned_files?: string[];
  configSource?: {
    client: string | null;
    source: string;
    configPath: string | null;
    ignorePath: string | null;
  };
}

export interface AislopScanOptions {
  client?: string | null;
  home?: string | null;
  konohaHome?: string | null;
  configPath?: string | null;
  ignorePath?: string | null;
  mockOutput?: unknown;
  targetFiles?: string[];
  changedFiles?: string[];
  createdFiles?: string[];
  customCmd?: string;
  timeoutMs?: number;
  changes?: boolean;
  staged?: boolean;
  verbose?: boolean;
  gateStage?: 'intermediate' | 'final';
  incremental?: boolean;
}
