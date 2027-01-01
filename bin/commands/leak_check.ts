/**
 * CLI command: `konoha leak-check`
 *
 * Scans local Konoha session/task artifacts (or `--path <dir>`) for leaked
 * credentials using the shared deterministic sanitizer, reporting metadata-only
 * findings (`{ file, type, count, timestamp, fingerprint }`) with zero raw
 * secrets, and provides operator-only session quarantine latch clearing.
 */

'use strict';

import {
  CLIENT_REDACTION_CAPABILITIES,
  clearSessionLeakLatch,
  getClientRedactionCapability,
  runSanitizedWrappedCommand,
  runSanitizerSelfTest,
  scanArtifactsForLeaks,
  type ClearLeakLatchResult,
  type LeakScanReport
} from '@konoha/kernel';

const format = require('../lib/format') as {
  C: Record<string, string>;
  log: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
  success: (msg: string) => void;
};

interface ParsedLeakCheckArgs {
  help: boolean;
  json: boolean;
  maskPii: boolean;
  capabilities: boolean;
  client?: string;
  clientVersion?: string;
  targetPath?: string;
  latchDir?: string;
  clearLatch: boolean;
  clearSessionId?: string;
  wrap: boolean;
  wrapArgv: string[];
  sessionId?: string;
}

function parseLeakCheckArgs(args: readonly string[]): ParsedLeakCheckArgs {
  const parsed: ParsedLeakCheckArgs = {
    help: false,
    json: false,
    maskPii: false,
    capabilities: false,
    clearLatch: false,
    wrap: false,
    wrapArgv: []
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      parsed.wrapArgv = args.slice(i + 1);
      break;
    }
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
    } else if (arg === '--wrap') {
      parsed.wrap = true;
    } else if (arg === '--session' && i + 1 < args.length) {
      parsed.sessionId = args[i + 1];
      i += 1;
    } else if (arg.startsWith('--session=')) {
      parsed.sessionId = arg.slice('--session='.length);
    } else if (arg === '--json') {
      parsed.json = true;
    } else if (arg === '--mask-pii') {
      parsed.maskPii = true;
    } else if (arg === '--capabilities') {
      parsed.capabilities = true;
    } else if (arg === '--client' && i + 1 < args.length) {
      parsed.client = args[i + 1];
      i += 1;
    } else if (arg.startsWith('--client=')) {
      parsed.client = arg.slice('--client='.length);
    } else if (arg === '--version' && i + 1 < args.length) {
      parsed.clientVersion = args[i + 1];
      i += 1;
    } else if (arg.startsWith('--version=')) {
      parsed.clientVersion = arg.slice('--version='.length);
    } else if (arg === '--path' && i + 1 < args.length) {
      parsed.targetPath = args[i + 1];
      i += 1;
    } else if (arg.startsWith('--path=')) {
      parsed.targetPath = arg.slice('--path='.length);
    } else if (arg === '--latch-dir' && i + 1 < args.length) {
      parsed.latchDir = args[i + 1];
      i += 1;
    } else if (arg.startsWith('--latch-dir=')) {
      parsed.latchDir = arg.slice('--latch-dir='.length);
    } else if (arg === '--clear-latch') {
      parsed.clearLatch = true;
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        parsed.clearSessionId = next;
        i += 1;
      }
    } else if (arg.startsWith('--clear-latch=')) {
      parsed.clearLatch = true;
      const val = arg.slice('--clear-latch='.length).trim();
      if (val) parsed.clearSessionId = val;
    }
  }

  return parsed;
}

function printLeakCheckHelp(): void {
  const { C } = format;
  format.log(`
${C.bold}konoha leak-check${C.reset} — Scan local Konoha artifacts for leaked secrets & manage session latches

${C.bold}USAGE${C.reset}
  konoha leak-check [options]

${C.bold}OPTIONS${C.reset}
  ${C.cyan}--path <dir>${C.reset}                 Scan a specific directory or file (defaults to ~/.konoha/tmp)
  ${C.cyan}--json${C.reset}                       Emit metadata-only JSON report (zero raw secret values)
  ${C.cyan}--mask-pii${C.reset}                   Enable opt-in PII detection (email, phone, bank account, payee)
  ${C.cyan}--capabilities${C.reset}               Show per-client PostToolUse/tool_result redaction capability matrix & self-test
  ${C.cyan}--client <name>${C.reset}              Filter --capabilities to one harness client (optional --version <ver>)
  ${C.cyan}--clear-latch [sessionId]${C.reset}    Clear quarantine latch for one session (or all if omitted)
  ${C.cyan}--latch-dir <dir>${C.reset}            Override session latch directory
  ${C.cyan}--wrap -- <cmd...>${C.reset}           Execute command with fail-closed pre-model stdout/stderr sanitization
  ${C.cyan}--session <id>${C.reset}               Explicit session ID for --wrap latch tracking
  ${C.cyan}-h, --help${C.reset}                   Show this help message
`);
}

function printClearLatchOutput(result: ClearLeakLatchResult, asJson: boolean): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ok: true, action: 'clear_latch', ...result }, null, 2)}\n`);
    return;
  }
  if (result.cleared === 0) {
    format.log('No active session quarantine latches found to clear.');
    return;
  }
  format.success(`Cleared ${result.cleared} session quarantine latch(es): ${result.sessionIds.join(', ')}`);
}

function printScanReport(report: LeakScanReport, asJson: boolean): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  const { C } = format;
  format.log(`${C.bold}Konoha Local Artifact Leak Check${C.reset}`);
  format.log(`  Path scanned:     ${report.scannedPath}`);
  format.log(`  Files scanned:    ${report.filesScanned} (skipped: ${report.filesSkipped})`);
  format.log(`  Files with leaks: ${report.filesWithFindings} (total hits: ${report.totalHits})`);
  format.log(`  Active latches:   ${report.activeLatches.length}`);

  if (report.findings.length === 0) {
    format.success('No leaked credentials detected in scanned artifacts.');
  } else {
    format.warn(`Detected ${report.findings.length} metadata finding(s) (raw values withheld):`);
    for (const f of report.findings) {
      format.log(`  - file=${f.file} type=${f.type} count=${f.count} timestamp=${f.timestamp} fingerprint=${f.fingerprint}`);
    }
  }

  if (report.activeLatches.length > 0) {
    format.warn('Quarantined session latches:');
    for (const latch of report.activeLatches) {
      format.log(`  - session=${latch.sessionId} tool=${latch.toolName} latched_at=${latch.latchedAt} reason=${latch.reason} findings=${latch.findings.length}`);
    }
  }
}

function printCapabilities(opts: ParsedLeakCheckArgs): void {
  const selfTest = runSanitizerSelfTest();
  if (opts.client) {
    const queried = getClientRedactionCapability(opts.client, opts.clientVersion);
    const payload = { ok: selfTest.ok, selfTest, ...queried };
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      format.log(`${format.C.bold}Konoha Client Redaction Capability (${queried.client})${format.C.reset}`);
      format.log(`  Sanitizer self-test: ${selfTest.ok ? 'PASS' : `FAIL (${selfTest.reason || 'unknown'})`}`);
      if (queried.capability) {
        const cap = queried.capability;
        format.log(`  Hook event:          ${cap.hookEvent}`);
        format.log(`  Mutation field:      ${cap.mutationField || '(none — advisory only)'}`);
        format.log(`  Native replacement:  ${cap.nativeReplacement} (shell=${cap.shellReplacement}, mcp=${cap.mcpReplacement})`);
      }
      if (queried.warning) format.warn(`  Warning: ${queried.warning}`);
    }
    if (!selfTest.ok) process.exitCode = 1;
    return;
  }

  const clients = Object.values(CLIENT_REDACTION_CAPABILITIES);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ ok: selfTest.ok, selfTest, clients }, null, 2)}\n`);
  } else {
    format.log(`${format.C.bold}Konoha 8-Harness PostToolUse Redaction Capability Matrix${format.C.reset}`);
    format.log(`  Sanitizer self-test: ${selfTest.ok ? 'PASS' : `FAIL (${selfTest.reason || 'unknown'})`}`);
    for (const cap of clients) {
      format.log(`  - ${cap.client}: ${cap.hookEvent} -> ${cap.mutationField || 'advisory-only'} [${cap.nativeReplacement}] (shell=${cap.shellReplacement}, mcp=${cap.mcpReplacement})`);
      if (cap.warning) format.warn(`    ! ${cap.warning}`);
    }
  }
  if (!selfTest.ok) process.exitCode = 1;
}

export async function cmdLeakCheck(args: string[] = []): Promise<void> {
  const opts = parseLeakCheckArgs(args);
  if (opts.help) {
    printLeakCheckHelp();
    return;
  }

  if (opts.capabilities) {
    printCapabilities(opts);
    return;
  }

  if (opts.clearLatch) {
    const result = clearSessionLeakLatch(opts.clearSessionId, { latchDir: opts.latchDir });
    printClearLatchOutput(result, opts.json);
    return;
  }

  if (opts.wrap) {
    const res = runSanitizedWrappedCommand({
      argv: opts.wrapArgv,
      sessionId: opts.sessionId,
      latchDir: opts.latchDir,
      maskPii: opts.maskPii
    });
    if (res.stdout) process.stdout.write(res.stdout.endsWith('\n') ? res.stdout : `${res.stdout}\n`);
    if (res.stderr) process.stderr.write(res.stderr.endsWith('\n') ? res.stderr : `${res.stderr}\n`);
    process.exitCode = res.exitCode;
    return;
  }

  const report = scanArtifactsForLeaks({
    targetPath: opts.targetPath,
    latchDir: opts.latchDir,
    maskPii: opts.maskPii
  });
  printScanReport(report, opts.json);
  if (!report.ok) {
    process.exitCode = 1;
  }
}
