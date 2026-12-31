/**
 * CLI command: `konoha cve`
 *
 * Operator-facing CVE intelligence catalog & indexer management:
 *   konoha cve lists <critical|high|medium|low|none|unknown> [--vendor ...] [--json]
 *   konoha cve get <CVE-ID> [--json]
 *   konoha cve search <query> [--severity ...] [--semantic] [--json]
 *   konoha cve status [--json]
 *   konoha cve indexer status|doctor|sync|build|rebuild|retry [--json]
 */

'use strict';

import { applyCveSchema, dbFacade } from '@konoha/kernel';
import { cve as cveDomain } from '@konoha/domain';
import type {
  CveDbConnection,
  CveEmbedFn,
  CveFetchFn,
  CveSeverity,
  CveSourceName
} from '@konoha/domain/cve';

const format = require('../lib/format') as {
  C: Record<string, string>;
  log: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
  success: (msg: string) => void;
};

export interface CmdCveDeps {
  dbPath?: string | null;
  fetchFn?: CveFetchFn;
  embedFn?: CveEmbedFn;
  stdout?: (line: string) => void;
}

const VALID_LEVELS = new Set<string>(cveDomain.CVE_SEVERITY_LEVELS);
const VALID_SOURCES = new Set<string>(cveDomain.CVE_SOURCE_NAMES);

interface FlagBag {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseFlags(args: readonly string[]): FlagBag {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const booleanFlags = new Set(['json', 'help', 'h', 'kev', 'semantic', 'vectors', 'failed']);

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const raw = arg.slice(2);
    const eqIdx = raw.indexOf('=');
    if (eqIdx > 0) {
      flags[raw.slice(0, eqIdx)] = raw.slice(eqIdx + 1);
      continue;
    }
    if (booleanFlags.has(raw)) {
      flags[raw] = true;
      continue;
    }
    if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
      flags[raw] = args[i + 1];
      i += 1;
    } else {
      flags[raw] = true;
    }
  }
  return { positionals, flags };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function numFlag(flags: Record<string, string | boolean>, key: string): number | undefined {
  const raw = strFlag(flags, key);
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function printCveHelp(out: (line: string) => void): void {
  out(`
Konoha CVE Intelligence — Native SQLite FTS5 + Hybrid Semantic Store

USAGE
  konoha cve lists <critical|high|medium|low|none|unknown> [filters] [--json]
  konoha cve get <CVE-ID> [--json]
  konoha cve search <query> [filters] [--semantic] [--json]
  konoha cve status [--json]
  konoha cve indexer status [--json]
  konoha cve indexer doctor [--json]
  konoha cve indexer sync [--source <all|cve_v5|nvd|cisa_kev|first_epss|osv>] [--max-pages <n>] [--json]
  konoha cve indexer build --level <critical|high|medium|low|none|unknown|all> [--batch-size <n>] [--json]
  konoha cve indexer rebuild [--vectors] [--json]
  konoha cve indexer retry --failed [--job-id <id>] [--json]

FILTERS
  --severity <level>    critical | high | medium | low | none | unknown | all
  --year <YYYY>         Filter by publication or CVE year
  --vendor <name>       Filter by affected vendor substring
  --product <name>      Filter by affected product or package substring
  --ecosystem <name>    Filter by ecosystem (npm, pypi, go, cargo, ...)
  --kev                 Only CISA Known Exploited Vulnerabilities
  --semantic            Enable hybrid vector + FTS5 fusion on search
  --limit <n>           Maximum results to return
  --offset <n>          Pagination offset
  --json                Emit machine-readable JSON output
`.trim());
}

function emit(out: (line: string) => void, payload: unknown, asJson: boolean, humanLines: string[]): void {
  if (asJson) {
    out(JSON.stringify(payload, null, 2));
  } else {
    for (const line of humanLines) out(line);
  }
}

function formatCveRow(r: {
  cve_id: string;
  severity: string;
  cvss_score: number | null;
  kev_listed: boolean;
  title: string;
}): string {
  const score = r.cvss_score !== null ? r.cvss_score.toFixed(1) : 'n/a';
  const kev = r.kev_listed ? ' [KEV]' : '';
  return `  ${r.cve_id}  ${r.severity.toUpperCase().padEnd(8)} CVSS:${score.padEnd(4)}${kev}  ${r.title.slice(0, 90)}`;
}

function handleListsCommand(
  conn: CveDbConnection,
  rest: string[],
  out: (line: string) => void
): void {
  const { positionals, flags } = parseFlags(rest);
  const asJson = Boolean(flags.json);
  const rawLevel = (positionals[0] || '').trim().toLowerCase();

  if (rawLevel === 'list') {
    const msg = 'Invalid syntax: use `konoha cve lists <critical|high|medium|low|none|unknown>` (do not repeat `list`).';
    emit(out, { ok: false, error: msg }, asJson, [`Error: ${msg}`]);
    process.exitCode = 1;
    return;
  }
  if (!rawLevel || !VALID_LEVELS.has(rawLevel)) {
    const msg = `Invalid or missing severity level "${rawLevel || ''}". Expected one of: ${cveDomain.CVE_SEVERITY_LEVELS.join(', ')}.`;
    emit(out, { ok: false, error: msg }, asJson, [`Error: ${msg}`]);
    process.exitCode = 1;
    return;
  }

  const level = rawLevel as CveSeverity;
  const res = cveDomain.listCvesByLevelService(conn, level, {
    year: strFlag(flags, 'year'),
    vendor: strFlag(flags, 'vendor'),
    product: strFlag(flags, 'product'),
    ecosystem: strFlag(flags, 'ecosystem'),
    kevOnly: Boolean(flags.kev),
    limit: numFlag(flags, 'limit') ?? 25,
    offset: numFlag(flags, 'offset') ?? 0
  });

  const payload = { ok: true, ...res };
  const lines = [
    `CVE Level: ${level.toUpperCase()} (${res.items.length} shown / ${res.total} total)`,
    ...res.items.map(formatCveRow)
  ];
  if (res.items.length === 0) lines.push('  (no matching records)');
  for (const w of res.warnings) lines.push(`  [warn] ${w}`);
  emit(out, payload, asJson, lines);
}

function handleGetCommand(
  conn: CveDbConnection,
  rest: string[],
  out: (line: string) => void
): void {
  const { positionals, flags } = parseFlags(rest);
  const asJson = Boolean(flags.json);
  const cveId = (positionals[0] || '').trim();
  if (!cveId) {
    const msg = 'Missing CVE identifier. Usage: konoha cve get <CVE-ID>';
    emit(out, { ok: false, error: msg }, asJson, [`Error: ${msg}`]);
    process.exitCode = 1;
    return;
  }

  const res = cveDomain.lookupCve(conn, cveId);
  const payload = { ok: res.found, ...res };
  if (!res.found || !res.record) {
    const lines = [`CVE not found in local store: ${res.query || cveId}`];
    for (const w of res.warnings) lines.push(`  [warn] ${w}`);
    emit(out, payload, asJson, lines);
    process.exitCode = 1;
    return;
  }

  const r = res.record;
  const lines = [
    `${r.cve_id} (${r.lifecycle_status}) — ${r.title}`,
    `  Severity: ${r.severity.toUpperCase()} | CVSS: ${r.cvss_score ?? 'n/a'} (${r.cvss_version || 'n/a'}) ${r.cvss_vector || ''}`,
    `  KEV: ${r.kev_listed ? `YES (added ${r.kev_date_added || 'n/a'}, due ${r.kev_due_date || 'n/a'})` : 'no'} | EPSS: ${r.epss_score ?? 'n/a'} (${r.epss_percentile ?? 'n/a'}%)`,
    `  Aliases: ${r.aliases.length > 0 ? r.aliases.join(', ') : 'none'} | CWE: ${r.cwe_ids.length > 0 ? r.cwe_ids.join(', ') : 'none'}`,
    `  Primary Source: ${r.primary_source || 'unknown'} | Freshness: ${r.source_freshness_at || 'unknown'}`,
    `  Affected (${r.affected.length}): ${r.affected.slice(0, 5).map((a) => `${a.vendor || a.ecosystem}/${a.product || a.package_name}${a.version_fixed ? ` (fixed ${a.version_fixed})` : ''}`).join('; ') || 'none'}`,
    `  References (${r.references.length}): ${r.references.slice(0, 3).map((ref) => ref.url).join(', ') || 'none'}`
  ];
  for (const w of res.warnings) lines.push(`  [warn] ${w}`);
  emit(out, payload, asJson, lines);
}

async function handleSearchCommand(
  conn: CveDbConnection,
  rest: string[],
  out: (line: string) => void,
  deps: CmdCveDeps
): Promise<void> {
  const { positionals, flags } = parseFlags(rest);
  const asJson = Boolean(flags.json);
  const query = positionals.join(' ').trim();
  const sevRaw = strFlag(flags, 'severity')?.toLowerCase();
  if (sevRaw && sevRaw !== 'all' && !VALID_LEVELS.has(sevRaw)) {
    const msg = `Invalid --severity "${sevRaw}". Expected one of: ${cveDomain.CVE_SEVERITY_LEVELS.join(', ')}, all.`;
    emit(out, { ok: false, error: msg }, asJson, [`Error: ${msg}`]);
    process.exitCode = 1;
    return;
  }

  const limit = numFlag(flags, 'limit') ?? 20;
  const offset = numFlag(flags, 'offset') ?? 0;
  const res = await cveDomain.searchCveHybrid(
    conn,
    query,
    {
      severity: sevRaw ? (sevRaw as CveSeverity | 'all') : undefined,
      year: strFlag(flags, 'year'),
      vendor: strFlag(flags, 'vendor'),
      product: strFlag(flags, 'product'),
      ecosystem: strFlag(flags, 'ecosystem'),
      kevOnly: Boolean(flags.kev),
      limit,
      offset
    },
    {
      enableVector: Boolean(flags.semantic),
      embedFn: deps.embedFn
    }
  );

  const payload = { ok: true, ...res, limit, offset };
  const lines = [
    `CVE Search "${res.query}" — mode: ${res.mode} (${res.items.length} hit(s))`,
    ...res.items.map((hit) => `${formatCveRow(hit.record)}  [${hit.match_mode} ${hit.score.toFixed(3)}]`)
  ];
  if (res.items.length === 0) lines.push('  (no matching CVEs)');
  for (const w of res.warnings) lines.push(`  [warn] ${w}`);
  emit(out, payload, asJson, lines);
}

function handleStatusCommand(
  conn: CveDbConnection,
  rest: string[],
  out: (line: string) => void
): void {
  const { flags } = parseFlags(rest);
  const asJson = Boolean(flags.json);
  const status = cveDomain.getCveDatasetStatusService(conn);
  const payload = { ok: true, ...status };
  const sevSummary = cveDomain.CVE_SEVERITY_LEVELS.map((lvl) => `${lvl}=${status.by_severity[lvl]}`).join(' ');
  const lines = [
    `CVE Dataset Status: ${status.total_records} canonical record(s) | KEV: ${status.kev_count}`,
    `  Severity: ${sevSummary}`,
    `  Indexes: FTS5=${status.fts_ready ? `ready (${status.fts_count})` : 'unavailable'} | Chunks=${status.chunk_count} | Vectorized CVEs=${status.vectorized_cve_count}`,
    `  Active Indexer Jobs: ${status.active_indexer_jobs}`
  ];
  for (const src of status.sources) {
    lines.push(`  Source ${src.source_name}: ${src.is_complete ? 'complete' : 'incomplete'} (${src.record_count} recs, last=${src.last_success_at || 'never'})`);
  }
  for (const w of status.warnings) lines.push(`  [warn] ${w}`);
  emit(out, payload, asJson, lines);
}

async function handleIndexerCommand(
  conn: CveDbConnection,
  rest: string[],
  out: (line: string) => void,
  deps: CmdCveDeps
): Promise<void> {
  const sub = (rest[0] || '').trim().toLowerCase();
  const { flags } = parseFlags(rest.slice(1));
  const asJson = Boolean(flags.json);

  if (!sub || sub === 'help' || flags.help) {
    printCveHelp(out);
    return;
  }

  if (sub === 'status' || sub === 'doctor') {
    const doctor = await cveDomain.getCveIndexerDiagnostics(conn, {
      probeRuntime: sub === 'doctor',
      embedFn: deps.embedFn
    });
    const status = cveDomain.getCveDatasetStatusService(conn);
    const recentJobs = cveDomain.listIndexerJobs(conn, 10);
    const failedJobs = recentJobs.filter((j) => j.status === 'failed' || j.status === 'partial');
    const payload = {
      ...doctor,
      ok: true,
      failed_jobs: failedJobs,
      recent_jobs: recentJobs,
      sources: status.sources,
      warnings: status.warnings
    };
    const lines = [
      `CVE Indexer ${sub === 'doctor' ? 'Doctor' : 'Status'}:`,
      `  Provider: ${doctor.provider_selected} (attempted: ${doctor.attempted_providers.join(', ') || 'none'})`,
      `  Fallback: ${doctor.fallback_reason || 'none'}`,
      `  Readiness: canonical=${doctor.canonical_count}, fts_ready=${doctor.fts_ready}, model_ready=${doctor.model_ready}, vector_ready=${doctor.vector_ready} (${doctor.vectorized_count}/${doctor.chunk_count} chunks)`,
      `  Jobs: active=${doctor.active_jobs}, failed=${doctor.failed_jobs}`
    ];
    for (const w of status.warnings) lines.push(`  [warn] ${w}`);
    emit(out, payload, asJson, lines);
    return;
  }

  if (sub === 'sync') {
    const rawSource = (strFlag(flags, 'source') || 'all').toLowerCase();
    let sources: CveSourceName[] | undefined;
    if (rawSource !== 'all') {
      const list = rawSource.split(',').map((s) => s.trim()).filter(Boolean);
      const invalid = list.filter((s) => !VALID_SOURCES.has(s));
      if (invalid.length > 0) {
        const msg = `Invalid --source "${invalid.join(', ')}". Expected all or subset of: ${cveDomain.CVE_SOURCE_NAMES.join(', ')}.`;
        emit(out, { ok: false, error: msg }, asJson, [`Error: ${msg}`]);
        process.exitCode = 1;
        return;
      }
      sources = list as CveSourceName[];
    }
    const res = await cveDomain.syncCveSources(conn, {
      sources,
      maxPages: numFlag(flags, 'max-pages'),
      fetchFn: deps.fetchFn
    });
    const lines = [
      `CVE Sync ${res.ok ? 'completed' : 'finished with errors'}: ingested=${res.totalIngested}, skipped_malformed=${res.totalSkippedMalformed}`,
      ...res.sources.map((s) => `  ${s.source}: ${s.ok ? 'ok' : 'error'} | complete=${s.isComplete} | ingested=${s.ingested} | pages=${s.pagesFetched}${s.error ? ` | ${s.error}` : ''}`)
    ];
    emit(out, res, asJson, lines);
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (sub === 'build') {
    const rawLevel = (strFlag(flags, 'level') || 'all').toLowerCase();
    if (rawLevel !== 'all' && !VALID_LEVELS.has(rawLevel)) {
      const msg = `Invalid --level "${rawLevel}". Expected all or one of: ${cveDomain.CVE_SEVERITY_LEVELS.join(', ')}.`;
      emit(out, { ok: false, error: msg }, asJson, [`Error: ${msg}`]);
      process.exitCode = 1;
      return;
    }
    const res = await cveDomain.buildCveIndexService(conn, {
      levelFilter: rawLevel as CveSeverity | 'all',
      batchSize: numFlag(flags, 'batch-size'),
      embedFn: deps.embedFn
    });
    const lines = [
      `CVE Index Build [${res.jobId}]: status=${res.status}, processed=${res.processedCount}, failed=${res.failedCount}, skipped=${res.skippedCount}, provider=${res.providerSelected}`,
      ...(res.fallbackReason ? [`  fallback: ${res.fallbackReason}`] : []),
      ...(res.errorSummary ? [`  error: ${res.errorSummary}`] : [])
    ];
    emit(out, res, asJson, lines);
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (sub === 'rebuild') {
    const res = await cveDomain.rebuildCveIndex(conn, {
      skipVectors: !flags.vectors,
      embedFn: deps.embedFn
    });
    const lines = [
      `CVE Derived Index Rebuild [${res.jobId}]: status=${res.status}, fts_rebuilt=${res.ftsRebuilt}, vectors_processed=${res.processedCount}, failed=${res.failedCount}`
    ];
    emit(out, res, asJson, lines);
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (sub === 'retry') {
    if (!flags.failed && !strFlag(flags, 'job-id')) {
      const msg = 'Specify `--failed` or `--job-id <id>` with `konoha cve indexer retry`.';
      emit(out, { ok: false, error: msg }, asJson, [`Error: ${msg}`]);
      process.exitCode = 1;
      return;
    }
    const res = await cveDomain.retryCveIndex(conn, {
      jobId: strFlag(flags, 'job-id'),
      embedFn: deps.embedFn
    });
    const lines = [
      `CVE Index Retry [${res.jobId}]: status=${res.status}, processed=${res.processedCount}, failed=${res.failedCount}, provider=${res.providerSelected}`
    ];
    emit(out, res, asJson, lines);
    if (!res.ok) process.exitCode = 1;
    return;
  }

  const msg = `Unknown indexer subcommand "${sub}". Expected: status, doctor, sync, build, rebuild, retry.`;
  emit(out, { ok: false, error: msg }, asJson, [`Error: ${msg}`]);
  process.exitCode = 1;
}

export async function cmdCve(args: string[] = [], deps: CmdCveDeps = {}): Promise<void> {
  const out = deps.stdout || ((line: string) => format.log(line));
  const sub = (args[0] || '').trim().toLowerCase();

  if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
    printCveHelp(out);
    return;
  }

  const conn = dbFacade.getConnection(deps.dbPath ?? null, false);
  try {
    applyCveSchema(conn);
    const rest = args.slice(1);
    if (sub === 'lists') {
      handleListsCommand(conn, rest, out);
      return;
    }
    if (sub === 'get') {
      handleGetCommand(conn, rest, out);
      return;
    }
    if (sub === 'search') {
      await handleSearchCommand(conn, rest, out, deps);
      return;
    }
    if (sub === 'status') {
      handleStatusCommand(conn, rest, out);
      return;
    }
    if (sub === 'indexer') {
      await handleIndexerCommand(conn, rest, out, deps);
      return;
    }
    const { flags } = parseFlags(rest);
    const msg = `Unknown \`konoha cve\` subcommand "${sub}". Run \`konoha cve --help\` for usage.`;
    emit(out, { ok: false, error: msg }, Boolean(flags.json), [`Error: ${msg}`]);
    process.exitCode = 1;
  } finally {
    conn.close();
  }
}

module.exports = { cmdCve };
