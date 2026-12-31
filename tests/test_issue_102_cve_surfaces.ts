'use strict';

/**
 * Issue #102 Phase 4 Regression Suite — CLI (`konoha cve`), Sanitized Akatsuki
 * MCP Tool (`cve_lookup`), Web API (`/api/v1/cve/*`), and SvelteKit `/cve` wiring.
 */

require('./helpers/isolate_db.ts');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function makeSyntheticVector(seed: number, dim = 384): Float32Array {
  const vec = new Float32Array(dim);
  let norm = 0;
  for (let i = 0; i < dim; i += 1) {
    const val = Math.sin((seed + 1) * (i + 1) * 0.13);
    vec[i] = val;
    norm += val * val;
  }
  const inv = norm > 0 ? 1 / Math.sqrt(norm) : 1;
  for (let i = 0; i < dim; i += 1) vec[i] *= inv;
  return vec;
}

function seedSixSeverityCves(
  conn: import('@konoha/domain/cve').CveDbConnection,
  cveDomain: typeof import('@konoha/domain').cve
): void {
  const now = '2026-12-30T10:00:00.000Z';
  const records: import('@konoha/domain/cve').CveUpsertInput[] = [
    {
      cveId: 'CVE-2026-41001',
      title: 'Critical remote code execution in acme-gateway',
      description: 'Unauthenticated RCE in acme-gateway request parser allowing arbitrary command execution.',
      cweIds: ['CWE-78'],
      aliases: ['GHSA-4101-abcd-ef01'],
      publishedAt: '2026-04-12T00:00:00Z',
      modifiedAt: '2026-04-13T00:00:00Z',
      severity: 'critical',
      cvssScore: 9.8,
      cvssVersion: '3.1',
      cvssVector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
      cvssSource: 'nvd',
      kevListed: true,
      kevDateAdded: '2026-04-15',
      kevDueDate: '2026-05-06',
      epssScore: 0.94,
      epssPercentile: 0.99,
      epssDate: '2026-12-30',
      primarySource: 'nvd',
      sourceFreshnessAt: now,
      affected: [{ vendor: 'acme', product: 'acme-gateway', packageName: 'acme-gateway', ecosystem: 'npm', versionAffected: '<2.4.1', versionFixed: '2.4.1', sourceName: 'osv' }],
      cvss: [{ version: '3.1', vector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H', baseScore: 9.8, severity: 'critical', scoringSource: 'nvd' }],
      references: [{ url: 'https://advisories.example.org/CVE-2026-41001', refType: 'advisory', sourceName: 'nvd' }],
      sourceSnapshot: {
        sourceName: 'nvd',
        sourceUrl: 'https://services.nvd.nist.gov/rest/json/cves/2.0',
        retrievedAt: now,
        schemaVersion: '2.0',
        rawPayload: { raw_internal_marker: 'MUST_NEVER_EXPOSE_RAW_PAYLOAD' }
      }
    },
    {
      cveId: 'CVE-2026-41002',
      title: 'High SSRF in py-fetcher HTTP client',
      description: 'Server-side request forgery via redirect handling in py-fetcher.',
      cweIds: ['CWE-918'],
      publishedAt: '2026-03-01T00:00:00Z',
      severity: 'high',
      cvssScore: 7.8,
      cvssVersion: '3.1',
      primarySource: 'cve_v5',
      sourceFreshnessAt: now,
      affected: [{ vendor: 'pyorg', product: 'py-fetcher', packageName: 'py-fetcher', ecosystem: 'pypi', versionAffected: '<1.9.0', versionFixed: '1.9.0', sourceName: 'osv' }]
    },
    {
      cveId: 'CVE-2026-41003',
      title: 'Medium XSS in markdown preview helper',
      description: 'Reflected cross-site scripting in optional preview plugin.',
      severity: 'medium',
      cvssScore: 5.4,
      cvssVersion: '3.1',
      publishedAt: '2025-11-10T00:00:00Z',
      primarySource: 'nvd',
      sourceFreshnessAt: now
    },
    {
      cveId: 'CVE-2026-41004',
      title: 'Low verbose header disclosure',
      description: 'Minor build metadata exposed in debug header.',
      severity: 'low',
      cvssScore: 3.1,
      cvssVersion: '3.1',
      publishedAt: '2025-07-04T00:00:00Z',
      primarySource: 'nvd',
      sourceFreshnessAt: now
    },
    {
      cveId: 'CVE-2026-41005',
      title: 'Informational zero-impact advisory',
      description: 'Scored 0.0 none severity advisory.',
      severity: 'none',
      cvssScore: 0.0,
      cvssVersion: '3.1',
      publishedAt: '2025-02-01T00:00:00Z',
      primarySource: 'cve_v5',
      sourceFreshnessAt: now
    },
    {
      cveId: 'CVE-2026-41006',
      title: 'Unscored reserved advisory',
      description: 'Awaiting CVSS scoring from assigning CNA.',
      severity: 'unknown',
      cvssScore: null,
      publishedAt: '2026-06-01T00:00:00Z',
      primarySource: 'cve_v5',
      sourceFreshnessAt: now
    }
  ];
  cveDomain.upsertCveBatch(conn, records);
  cveDomain.upsertSourceCheckpoint(conn, {
    sourceName: 'nvd',
    cursor: '6',
    lastSuccessAt: now,
    lastCompleteSyncAt: now,
    isComplete: true,
    recordCount: 6,
    schemaVersion: '2.0'
  });
}

async function runHttpRequest(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {},
  body?: unknown
): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
          ...headers
        }
      },
      (res: import('node:http').IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: Record<string, unknown> = {};
          try { json = JSON.parse(text); } catch { /* leave empty */ }
          resolve({ status: res.statusCode || 0, json, text });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-cve-p4-'));
  const dbPath = path.join(tmpDir, 'konoha.db');
  const emptyDbPath = path.join(tmpDir, 'empty.db');
  const latchDir = path.join(tmpDir, 'latches');
  fs.mkdirSync(latchDir, { recursive: true });

  const prevLatchDir = process.env.KONOHA_LEAK_LATCH_DIR;
  const prevDbPath = process.env.KONOHA_SKILLS_DB_PATH;
  process.env.KONOHA_LEAK_LATCH_DIR = latchDir;

  try {
    const kernel = require('@konoha/kernel') as typeof import('@konoha/kernel');
    const domain = require('@konoha/domain') as typeof import('@konoha/domain');
    const cveDomain = domain.cve;
    const { cmdCve } = require(path.join(ROOT, 'dist', 'bin', 'commands', 'cve.js')) as {
      cmdCve: (args: string[], deps?: Record<string, unknown>) => Promise<void>;
    };
    const { handleCveLookup } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'cve_tools.js')) as typeof import('../src/mcp/cve_tools');

    const conn = kernel.dbFacade.getConnection(dbPath, false);
    kernel.applyCveSchema(conn);
    seedSixSeverityCves(conn as import('@konoha/domain/cve').CveDbConnection, cveDomain);
    conn.close();

    const mockEmbedFn = async (texts: string[]) => texts.map((t) => makeSyntheticVector(t.length % 17));
    const runCliCapture = async (args: string[], targetDb = dbPath) => {
      const lines: string[] = [];
      process.exitCode = 0;
      await cmdCve(args, {
        dbPath: targetDb,
        embedFn: mockEmbedFn,
        stdout: (line: string) => lines.push(line)
      });
      const exitCode = Number(process.exitCode || 0);
      process.exitCode = 0;
      const text = lines.join('\n');
      let json: Record<string, unknown> | null = null;
      try { json = JSON.parse(text); } catch { /* human output */ }
      return { exitCode, text, json };
    };

    // Section A: CLI Surface Tests (all 6 levels, grammar guard, get, search, status, indexer)
    const helpRes = await runCliCapture(['--help']);
    assert.strictEqual(helpRes.exitCode, 0);
    assert.ok(helpRes.text.includes('konoha cve lists <critical|high|medium|low|none|unknown>'));

    const badGrammar = await runCliCapture(['lists', 'list', 'critical', '--json']);
    assert.strictEqual(badGrammar.exitCode, 1);
    assert.strictEqual(badGrammar.json?.ok, false);
    assert.ok(String(badGrammar.json?.error || '').includes('do not repeat'));

    for (const lvl of ['critical', 'high', 'medium', 'low', 'none', 'unknown']) {
      const listRes = await runCliCapture(['lists', lvl, '--json']);
      assert.strictEqual(listRes.exitCode, 0, `lists ${lvl} must exit 0`);
      assert.strictEqual(listRes.json?.ok, true);
      assert.strictEqual(listRes.json?.level, lvl);
      assert.strictEqual(listRes.json?.total, 1, `expected 1 record for level ${lvl}`);
    }

    const getByIdRes = await runCliCapture(['get', 'CVE-2026-41001', '--json']);
    assert.strictEqual(getByIdRes.exitCode, 0);
    assert.strictEqual(getByIdRes.json?.found, true);
    assert.strictEqual((getByIdRes.json?.record as Record<string, unknown>)?.cve_id, 'CVE-2026-41001');

    const getByAliasRes = await runCliCapture(['get', 'GHSA-4101-abcd-ef01', '--json']);
    assert.strictEqual(getByAliasRes.exitCode, 0);
    assert.strictEqual(getByAliasRes.json?.found, true);
    assert.strictEqual((getByAliasRes.json?.record as Record<string, unknown>)?.cve_id, 'CVE-2026-41001');

    const missingRes = await runCliCapture(['get', 'CVE-1999-99999', '--json']);
    assert.strictEqual(missingRes.exitCode, 1);
    assert.strictEqual(missingRes.json?.found, false);

    const searchRes = await runCliCapture(['search', 'acme-gateway', '--kev', '--json']);
    assert.strictEqual(searchRes.exitCode, 0);
    assert.strictEqual((searchRes.json?.items as unknown[]).length, 1);

    const cliStatusRes = await runCliCapture(['status', '--json']);
    assert.strictEqual(cliStatusRes.exitCode, 0);
    assert.strictEqual(cliStatusRes.json?.total_records, 6);
    assert.strictEqual(cliStatusRes.json?.kev_count, 1);

    const idxDoctorRes = await runCliCapture(['indexer', 'doctor', '--json']);
    assert.strictEqual(idxDoctorRes.exitCode, 0);
    assert.strictEqual(idxDoctorRes.json?.canonical_count, 6);
    assert.strictEqual(idxDoctorRes.json?.fts_ready, true);

    const idxBuildRes = await runCliCapture(['indexer', 'build', '--level', 'critical', '--json']);
    assert.strictEqual(idxBuildRes.exitCode, 0);
    assert.strictEqual(idxBuildRes.json?.ok, true);
    assert.ok(Number(idxBuildRes.json?.processedCount || 0) >= 1);

    const idxRebuildRes = await runCliCapture(['indexer', 'rebuild', '--json']);
    assert.strictEqual(idxRebuildRes.exitCode, 0);
    assert.strictEqual(idxRebuildRes.json?.ok, true);
    assert.strictEqual(idxRebuildRes.json?.ftsRebuilt, 6, 'Rebuild must preserve all 6 canonical CVE rows');

    const emptyStatusRes = await runCliCapture(['status', '--json'], emptyDbPath);
    assert.strictEqual(emptyStatusRes.exitCode, 0);
    assert.strictEqual(emptyStatusRes.json?.total_records, 0);
    assert.ok((emptyStatusRes.json?.warnings as string[]).some((w) => w.includes('dataset_empty')));
    console.log('  ✓ 1. CLI surface (`konoha cve lists/get/search/status/indexer`) verified across all 6 levels');

    // Section B: Narrow Sanitized Akatsuki MCP Tool (`cve_lookup`) + #105 Protocol Sanitizer Traversal
    const mcpExact = await handleCveLookup({ cve_id: 'CVE-2026-41001' }, { dbPath });
    assert.strictEqual(mcpExact.ok, true);
    assert.strictEqual(mcpExact.evidence_only, true);
    assert.ok(mcpExact.applicability_notice.includes('NOT an applicability verdict'));
    assert.strictEqual(mcpExact.found, true);
    assert.strictEqual(mcpExact.record?.cve_id, 'CVE-2026-41001');
    assert.strictEqual(JSON.stringify(mcpExact).includes('MUST_NEVER_EXPOSE_RAW_PAYLOAD'), false);

    const mcpFts = await handleCveLookup({ query: 'py-fetcher', ecosystem: 'pypi', mode: 'fts' }, { dbPath });
    assert.strictEqual(mcpFts.ok, true);
    assert.strictEqual(mcpFts.total, 1);
    assert.strictEqual(mcpFts.items?.[0]?.record.cve_id, 'CVE-2026-41002');

    const mcpEmpty = await handleCveLookup({ query: 'anything' }, { dbPath: emptyDbPath });
    assert.strictEqual(mcpEmpty.ok, true);
    assert.strictEqual(mcpEmpty.mode, 'empty');
    assert.ok(mcpEmpty.warnings.some((w) => w.includes('dataset_empty')));

    // Verify `cve_lookup` crosses #105 fail-closed sanitizer inside src/mcp/protocol.ts
    const poisonDbPath = path.join(tmpDir, 'poison.db');
    const pConn = kernel.dbFacade.getConnection(poisonDbPath, false);
    kernel.applyCveSchema(pConn);
    const syntheticToken = `sk-proj-${'Z'.repeat(32)}987654`;
    cveDomain.upsertCveBatch(pConn as import('@konoha/domain/cve').CveDbConnection, [{
      cveId: 'CVE-2026-49999',
      title: 'Synthetic secret leak test record',
      description: `Upstream text accidentally embeds ${syntheticToken} inside advisory text.`,
      severity: 'high',
      cvssScore: 7.5,
      primarySource: 'nvd'
    }]);
    pConn.close();

    process.env.KONOHA_SKILLS_DB_PATH = poisonDbPath;
    kernel.dbFacade.DB_PATH = poisonDbPath;
    const protocol = require(path.join(ROOT, 'dist', 'src', 'mcp', 'protocol.js')) as {
      createProtocolSession: (opts?: Record<string, unknown>) => {
        handleRequest: (req: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
        setInitialized: (v: boolean) => void;
        getSessionId: () => string | null;
      };
    };
    const protoSession = protocol.createProtocolSession({ syncGlobals: false, latchDir });
    await protoSession.handleRequest({
      jsonrpc: '2.0',
      id: 101,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', clientInfo: { name: 'cve-test-client' } }
    });
    const rpcRes = await protoSession.handleRequest({
      jsonrpc: '2.0',
      id: 102,
      method: 'tools/call',
      params: { name: 'cve_lookup', arguments: { cve_id: 'CVE-2026-49999' } }
    });
    const rpcSessionId = protoSession.getSessionId() || '';
    const rpcSerialized = JSON.stringify(rpcRes);
    assert.strictEqual(rpcSerialized.includes(syntheticToken), false, 'Protocol boundary MUST scrub synthetic secret from cve_lookup');
    assert.ok(rpcSerialized.includes('REDACT') || rpcSerialized.includes('quarantined') || rpcSerialized.includes('incident'), 'Protocol must emit safe redacted incident notice');
    assert.ok(rpcSessionId && kernel.getSessionLeakLatch(rpcSessionId, { latchDir }), 'Protocol must latch session on secret detection');
    kernel.clearSessionLeakLatch(rpcSessionId, { latchDir });
    console.log('  ✓ 2. MCP `cve_lookup` exact/FTS/empty/provenance/evidence-only and #105 fail-closed boundary verified');

    // Section C: Web API Controller (`/api/v1/cve/*`) with Auth + CSRF + 409 Lock Guard + CLI Parity
    const { verifyApiAuthentication, deriveCsrfToken } = require(path.join(ROOT, 'packages', 'adapters', 'dist', 'http', 'web', 'api_auth.js')) as {
      verifyApiAuthentication: (req: import('node:http').IncomingMessage, pathname: string, method: string, ctx: Record<string, unknown>) => { ok: boolean; status?: number; error?: string; session?: Record<string, unknown> | null; authMode?: string };
      deriveCsrfToken: (token: string) => string;
    };
    const { handleCveRoutes } = require(path.join(ROOT, 'packages', 'adapters', 'dist', 'http', 'web', 'controllers', 'cve_controller.js')) as typeof import('../packages/adapters/src/http/web/controllers/cve_controller');
    const sessionToken = 'test-cve-session-token-2026';
    const csrfToken = deriveCsrfToken(sessionToken);

    const server = http.createServer(async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;
      const method = req.method || 'GET';
      const ctx: Record<string, unknown> = {
        sessionToken,
        cveDeps: { dbPath, embedFn: mockEmbedFn }
      };
      const auth = verifyApiAuthentication(req, pathname, method, ctx);
      if (!auth.ok) {
        res.writeHead(auth.status || 401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: auth.error }));
        return;
      }
      ctx.authSession = auth.session || null;
      ctx.authMode = auth.authMode || 'session';
      const handled = await handleCveRoutes(req, res, ctx, parsedUrl, pathname, method);
      if (!handled) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    try {
      const unauth = await runHttpRequest(addr.port, 'GET', '/api/v1/cve/status');
      assert.strictEqual(unauth.status, 401, 'Unauthenticated GET /api/v1/cve/status must return 401');

      const postNoCsrf = await runHttpRequest(addr.port, 'POST', '/api/v1/cve/indexer/rebuild', {}, { vectors: false });
      assert.strictEqual(postNoCsrf.status, 403, 'POST without X-Konoha-Web-Token CSRF header must return 403');

      assert.ok(csrfToken && csrfToken.length === 32, 'deriveCsrfToken must produce a 32-char HMAC proof');
      const authHeaders = { 'X-Konoha-Web-Token': sessionToken };
      const apiStatus = await runHttpRequest(addr.port, 'GET', '/api/v1/cve/status', authHeaders);
      assert.strictEqual(apiStatus.status, 200);
      assert.strictEqual(apiStatus.json.total_records, cliStatusRes.json?.total_records, 'CLI and Web API canonical totals must match');
      assert.deepStrictEqual(apiStatus.json.by_severity, cliStatusRes.json?.by_severity, 'CLI and Web API severity counts must match');
      assert.strictEqual(apiStatus.json.kev_count, cliStatusRes.json?.kev_count, 'CLI and Web API KEV counts must match');

      const apiSearch = await runHttpRequest(addr.port, 'GET', '/api/v1/cve/search?q=acme-gateway&severity=critical&kev=1', authHeaders);
      assert.strictEqual(apiSearch.status, 200);
      assert.strictEqual((apiSearch.json.items as unknown[]).length, 1);
      assert.strictEqual(apiSearch.text.includes('MUST_NEVER_EXPOSE_RAW_PAYLOAD'), false);

      const apiDetail = await runHttpRequest(addr.port, 'GET', '/api/v1/cve/CVE-2026-41001', authHeaders);
      assert.strictEqual(apiDetail.status, 200);
      assert.strictEqual(apiDetail.json.found, true);
      assert.strictEqual(apiDetail.text.includes('MUST_NEVER_EXPOSE_RAW_PAYLOAD'), false, 'Web API must never expose raw upstream payloads');

      const apiIdxStatus = await runHttpRequest(addr.port, 'GET', '/api/v1/cve/indexer/status', authHeaders);
      assert.strictEqual(apiIdxStatus.status, 200);
      assert.strictEqual(apiIdxStatus.json.canonical_count, 6);
      assert.strictEqual(apiIdxStatus.json.fts_ready, true);

      const csrfHeaders = { 'X-Konoha-Web-Token': sessionToken };
      const apiRebuild = await runHttpRequest(addr.port, 'POST', '/api/v1/cve/indexer/rebuild', csrfHeaders, { vectors: false });
      assert.strictEqual(apiRebuild.status, 200);
      assert.strictEqual(apiRebuild.json.ok, true);
      assert.strictEqual(apiRebuild.json.fts_rebuilt, 6);

      // Concurrent active job guard -> 409 Conflict
      const lockConn = kernel.dbFacade.getConnection(dbPath, false);
      cveDomain.createIndexerJob(lockConn as import('@konoha/domain/cve').CveDbConnection, {
        jobId: 'active-lock-test-job',
        jobType: 'build',
        levelFilter: 'all'
      });
      lockConn.close();

      const conflictRes = await runHttpRequest(addr.port, 'POST', '/api/v1/cve/indexer/rebuild', csrfHeaders, { vectors: false });
      assert.strictEqual(conflictRes.status, 409, 'Active running job must return 409 Conflict');
      const clearConn = kernel.dbFacade.getConnection(dbPath, false);
      cveDomain.updateIndexerJob(clearConn as import('@konoha/domain/cve').CveDbConnection, 'active-lock-test-job', { status: 'completed' });
      clearConn.close();
    } finally {
      server.close();
    }
    console.log('  ✓ 3. Web API `/api/v1/cve/*` auth/CSRF, CLI parity, payload hygiene, and 409 lock guard verified');

    // Section D: SvelteKit `/cve` Dashboard & Nav Wiring + Akatsuki Blue-Team Skill Verification
    const webFiles = [
      'apps/web/src/lib/api/cve.ts',
      'apps/web/src/routes/cve/+page.svelte',
      'apps/web/src/lib/features/cve/CveIntelligenceView.svelte',
      'apps/web/src/lib/features/cve/CveDetailDrawer.svelte',
      'apps/web/src/lib/features/cve/CveIndexerPanel.svelte',
      'apps/web/src/lib/features/dashboard/CveOverviewCard.svelte'
    ];
    for (const rel of webFiles) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Expected SvelteKit file missing: ${rel}`);
    }
    const navSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/lib/shared/ui/navConfig.ts'), 'utf8');
    assert.ok(navSrc.includes("path: '/cve'") && navSrc.includes('CVE Intelligence'), 'navConfig must register /cve');
    const dashSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/components/Dashboard.svelte'), 'utf8');
    assert.ok(dashSrc.includes('CveOverviewCard'), 'Dashboard must render CveOverviewCard');

    const cveRef = fs.readFileSync(path.join(ROOT, 'src/templates/skills/akatsuki-skill/references/blue-team/cve-applicability-analysis.md'), 'utf8');
    assert.ok(cveRef.includes('cve_lookup') && cveRef.includes('evidence_only: true'));
    assert.ok(cveRef.includes('Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Report'));
    assert.ok(cveRef.includes('`matched`') && cveRef.includes('`not matched`') && cveRef.includes('`unresolved`'));
    const depRef = fs.readFileSync(path.join(ROOT, 'src/templates/skills/akatsuki-skill/references/blue-team/dependency-cve-audit.md'), 'utf8');
    assert.ok(depRef.includes('konoha.cve_lookup') && depRef.includes('konoha cve status'));
    console.log('  ✓ 4. SvelteKit `/cve` dashboard, nav, overview card, and Akatsuki skill references verified');

    console.log('\nALL ISSUE #102 PHASE 4 CVE SURFACES TESTS PASSED');
  } finally {
    if (prevLatchDir === undefined) delete process.env.KONOHA_LEAK_LATCH_DIR;
    else process.env.KONOHA_LEAK_LATCH_DIR = prevLatchDir;
    if (prevDbPath === undefined) delete process.env.KONOHA_SKILLS_DB_PATH;
    else process.env.KONOHA_SKILLS_DB_PATH = prevDbPath;
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
