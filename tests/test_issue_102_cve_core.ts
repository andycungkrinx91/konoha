'use strict';

require('./helpers/isolate_db.ts');
const assert: typeof import('node:assert') = require('node:assert');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const kernel = require('@konoha/kernel');
const domain = require('@konoha/domain');

const { SqliteDatabase, dbSchemaFacade, applyCveSchema, CVE_SCHEMA_TABLES } = kernel;
const { cve } = domain;

function makeDeterministicVector(seed: number, dim = 8): Float32Array {
  const vec = new Float32Array(dim);
  let normSq = 0;
  for (let i = 0; i < dim; i += 1) {
    vec[i] = Math.sin(seed * 13.7 + i * 2.3) + 1.1;
    normSq += vec[i] * vec[i];
  }
  const inv = 1 / Math.sqrt(normSq);
  for (let i = 0; i < dim; i += 1) vec[i] *= inv;
  return vec;
}

async function runTests(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-issue102-'));
  const dbPath = path.join(tmpDir, 'cve_test.db');
  const conn = new SqliteDatabase(dbPath);

  try {
    // Populated v12 -> v13 additive migration preserves all existing tables and data
    {
      dbSchemaFacade.setupSchema(conn);
      // Simulate a populated v12 database by dropping only cve_* tables (children before parent) and setting user_version = 12
      for (const tbl of [...CVE_SCHEMA_TABLES].reverse()) {
        conn.exec(`DROP TABLE IF EXISTS ${tbl};`);
      }
      conn.exec('PRAGMA user_version = 12;');

      conn.prepare(`
        INSERT INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
        VALUES ('pre-v13-skill', 'pre-v13-skill', 'skill', 'security', 'Existing skill body', 19, 1, '/tmp/pre/SKILL.md')
      `).run();
      conn.prepare(`
        INSERT INTO agents (name, title, purpose) VALUES ('pre-v13-agent', 'Pre Agent', 'Keep me')
      `).run();
      conn.prepare(`
        INSERT INTO projects (project_hash, project_path, project_name, tech_stack, created_at, updated_at)
        VALUES ('projhash_v12', '/tmp/proj_v12', 'proj_v12', '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
      `).run();
      conn.prepare(`
        INSERT INTO vault_credentials (id, name, kind, payload_enc, created_at, updated_at)
        VALUES ('vc_1', 'demo-cred', 'token', 'enc:v3:dummy', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
      `).run();
      conn.prepare(`
        INSERT INTO code_index_roots (root_hash, root_path, indexed_at, updated_at)
        VALUES ('root_v12', '/tmp/proj_v12', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
      `).run();
      conn.prepare(`
        INSERT INTO code_files (root_hash, rel_path, language, content_hash, indexed_at, mtime_ms, byte_size, line_count)
        VALUES ('root_v12', 'src/app.ts', 'typescript', 'abc123', '2026-01-01T00:00:00Z', 1000, 50, 5)
      `).run();
      const fileRow = conn.prepare("SELECT id FROM code_files WHERE rel_path = 'src/app.ts'").get() as { id: number };
      conn.prepare(`
        INSERT INTO code_chunks (root_hash, file_id, rel_path, language, chunk_index, start_line, end_line, chunk_kind, body, content_hash)
        VALUES ('root_v12', ?, 'src/app.ts', 'typescript', 0, 1, 5, 'function', 'export function keepMe() {}', 'chunkhash1')
      `).run(fileRow.id);

      // Run additive migration to v13
      dbSchemaFacade.setupSchema(conn);
      assert.strictEqual(dbSchemaFacade.getCurrentUserVersion(conn), 13, 'Schema must migrate cleanly to user_version = 13');
      const canon = dbSchemaFacade.validateCanonicalSchema(conn);
      assert.strictEqual(canon.valid, true, `Canonical schema validation failed: ${canon.errors.join('; ')}`);

      // Assert 100% preservation of pre-existing tables and data
      assert.strictEqual((conn.prepare("SELECT COUNT(*) c FROM skills WHERE name = 'pre-v13-skill'").get() as { c: number }).c, 1);
      assert.strictEqual((conn.prepare("SELECT COUNT(*) c FROM skills_fts WHERE skills_fts MATCH 'Existing'").get() as { c: number }).c, 1);
      assert.strictEqual((conn.prepare("SELECT COUNT(*) c FROM agents WHERE name = 'pre-v13-agent'").get() as { c: number }).c, 1);
      assert.strictEqual((conn.prepare("SELECT COUNT(*) c FROM projects WHERE project_hash = 'projhash_v12'").get() as { c: number }).c, 1);
      assert.strictEqual((conn.prepare("SELECT COUNT(*) c FROM vault_credentials WHERE id = 'vc_1'").get() as { c: number }).c, 1);
      assert.strictEqual((conn.prepare("SELECT COUNT(*) c FROM code_chunks WHERE content_hash = 'chunkhash1'").get() as { c: number }).c, 1);

      // Graceful FTS5 disabled mode check on separate DB
      const noFtsDb = new SqliteDatabase(':memory:');
      (noFtsDb as unknown as { _mockFts5Disabled: boolean })._mockFts5Disabled = true;
      applyCveSchema(noFtsDb, false);
      assert.strictEqual(cve.hasCveFtsTable(noFtsDb), false);
      noFtsDb.close();
      console.log('  ✓ 1. Populated v12 -> v13 additive migration preserves all existing tables and data');
    }

    // Authoritative ingestion for all 5 sources with retries, partial pagination, malformed items, aliases & lifecycle
    {
      let nvdCalls = 0;
      let epssCalls = 0;

      const mockFetch = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => {
        if (url.includes('mock.cvev5')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              records: [
                {
                  dataVersion: '5.1',
                  cveMetadata: { cveId: 'CVE-2025-10001', state: 'PUBLISHED', datePublished: '2025-03-10T00:00:00Z', dateUpdated: '2025-03-12T00:00:00Z' },
                  containers: {
                    cna: {
                      title: 'Critical Remote Code Execution in OpenSSL TLS Parser',
                      descriptions: [{ lang: 'en', value: 'Heap buffer overflow in TLS handshake parser allows unauthenticated RCE.\u0000' }],
                      problemTypes: [{ descriptions: [{ cweId: 'CWE-787' }] }],
                      metrics: [{ cvssV3_1: { version: '3.1', baseScore: 9.8, baseSeverity: 'CRITICAL', vectorString: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' } }],
                      affected: [{ vendor: 'openssl', product: 'openssl', versions: [{ version: '3.1.0', lessThan: '3.1.5', status: 'affected' }] }],
                      references: [
                        { url: 'https://openssl.org/news/secadv/20250310.txt', tags: ['vendor-advisory'] },
                        { url: 'javascript:alert(1)', tags: ['malicious'] }
                      ]
                    }
                  }
                },
                {
                  dataVersion: '5.1',
                  cveMetadata: { cveId: 'CVE-2025-10005', state: 'REJECTED', datePublished: '2025-04-01T00:00:00Z' },
                  containers: { cna: { rejectedReasons: [{ lang: 'en', value: 'Duplicate of CVE-2025-10001' }] } }
                },
                {
                  dataVersion: '5.1',
                  cveMetadata: { cveId: 'CVE-2025-10006', state: 'PUBLISHED', datePublished: '2025-04-02T00:00:00Z' },
                  containers: {
                    cna: {
                      tags: ['disputed'],
                      title: 'Disputed low-severity info disclosure',
                      descriptions: [{ lang: 'en', value: 'Vendor disputes this minor header disclosure.' }],
                      metrics: [{ cvssV3_1: { version: '3.1', baseScore: 3.1, baseSeverity: 'LOW', vectorString: 'CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:L/I:N/A:N' } }]
                    }
                  }
                },
                { malformed: true, missingId: 42 }
              ]
            })
          };
        }

        if (url.includes('mock.nvd')) {
          nvdCalls += 1;
          if (nvdCalls === 1) {
            return { ok: false, status: 429, headers: { 'retry-after': '0' }, json: async () => ({ error: 'rate limited' }) };
          }
          if (url.includes('partial=1')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                totalResults: 5,
                startIndex: 0,
                resultsPerPage: 1,
                vulnerabilities: [{
                  cve: {
                    id: 'CVE-2024-20002',
                    published: '2024-06-15T00:00:00Z',
                    lastModified: '2024-06-16T00:00:00Z',
                    vulnStatus: 'Analyzed',
                    descriptions: [{ lang: 'en', value: 'SQL injection in Acme Admin portal allows privilege escalation.' }],
                    metrics: { cvssMetricV31: [{ source: 'nvd@nist.gov', cvssData: { version: '3.1', baseScore: 8.1, baseSeverity: 'HIGH', vectorString: 'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:H/A:N' } }] },
                    configurations: [{ nodes: [{ cpeMatch: [{ criteria: 'cpe:2.3:a:acme:admin_portal:2.0:*:*:*:*:*:*:*', versionEndExcluding: '2.1.4' }] }] }],
                    weaknesses: [{ description: [{ value: 'CWE-89' }] }]
                  }
                }]
              })
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              totalResults: 2,
              startIndex: 0,
              resultsPerPage: 2,
              vulnerabilities: [
                {
                  cve: {
                    id: 'CVE-2024-20003',
                    published: '2024-07-01T00:00:00Z',
                    descriptions: [{ lang: 'en', value: 'Medium cross-site scripting in Widget UI.' }],
                    metrics: { cvssMetricV31: [{ source: 'nvd@nist.gov', cvssData: { version: '3.1', baseScore: 5.4, baseSeverity: 'MEDIUM', vectorString: 'CVSS:3.1/AV:N/AC:L/PR:L/UI:R/S:C/C:L/I:L/A:N' } }] }
                  }
                },
                {
                  cve: {
                    id: 'CVE-2024-20004',
                    published: '2024-08-01T00:00:00Z',
                    descriptions: [{ lang: 'en', value: 'Informational zero-impact diagnostic behavior.' }],
                    metrics: { cvssMetricV31: [{ source: 'nvd@nist.gov', cvssData: { version: '3.1', baseScore: 0.0, baseSeverity: 'NONE', vectorString: 'CVSS:3.1/AV:L/AC:H/PR:H/UI:R/S:U/C:N/I:N/A:N' } }] }
                  }
                }
              ]
            })
          };
        }

        if (url.includes('mock.kev')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              catalogVersion: '2025.03.15',
              vulnerabilities: [
                {
                  cveID: 'CVE-2025-10001',
                  vendorProject: 'OpenSSL',
                  product: 'OpenSSL',
                  vulnerabilityName: 'OpenSSL TLS Parser Heap Buffer Overflow',
                  dateAdded: '2025-03-14',
                  dueDate: '2025-04-04',
                  shortDescription: 'Actively exploited heap buffer overflow in TLS handshake.',
                  notes: 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog'
                },
                { badKevEntry: true }
              ]
            })
          };
        }

        if (url.includes('mock.epss')) {
          epssCalls += 1;
          if (epssCalls === 1) {
            return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              total: 1,
              offset: 0,
              limit: 100,
              data: [{ cve: 'CVE-2025-10001', epss: '0.94120', percentile: '0.99810', date: '2025-03-15' }]
            })
          };
        }

        if (url.includes('mock.osv')) {
          assert.strictEqual(init?.method, 'POST');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              vulns: [{
                id: 'GHSA-abcd-efgh-1234',
                aliases: ['CVE-2025-10001'],
                summary: 'OpenSSL TLS handshake overflow advisory',
                details: 'Ecosystem package advisory for openssl.',
                published: '2025-03-11T00:00:00Z',
                modified: '2025-03-12T00:00:00Z',
                affected: [{ package: { ecosystem: 'npm', name: 'openssl-wrapper', purl: 'pkg:npm/openssl-wrapper' }, ranges: [{ events: [{ introduced: '0' }, { fixed: '3.1.5' }] }] }],
                references: [{ type: 'ADVISORY', url: 'https://github.com/advisories/GHSA-abcd-efgh-1234' }],
                database_specific: { severity: 'CRITICAL' }
              }]
            })
          };
        }

        throw new Error(`Unexpected mock URL: ${url}`);
      };

      // First verify partial NVD pagination NEVER marks is_complete = 1
      const partialRes = await cve.syncCveSources(conn, {
        sources: ['nvd'],
        fetchFn: mockFetch,
        sourceUrls: { nvd: 'https://mock.nvd/cves?partial=1' },
        maxPages: 1,
        baseBackoffMs: 1,
        maxBackoffMs: 5
      });
      assert.strictEqual(partialRes.ok, true);
      assert.strictEqual(partialRes.sources[0].isComplete, false, 'Partial NVD feed must NEVER be marked isComplete=true');
      assert.ok(nvdCalls >= 2, '429 retry must have occurred');
      const partialStatus = cve.getCveDatasetStatusService(conn);
      assert.ok(partialStatus.warnings.some((w) => w.includes('source_incomplete:nvd')));

      // Now sync all 5 sources completely
      const fullRes = await cve.syncCveSources(conn, {
        sources: ['cve_v5', 'nvd', 'cisa_kev', 'first_epss', 'osv'],
        fetchFn: mockFetch,
        sourceUrls: {
          cve_v5: 'https://mock.cvev5/records',
          nvd: 'https://mock.nvd/cves',
          cisa_kev: 'https://mock.kev/catalog.json',
          first_epss: 'https://mock.epss/data',
          osv: 'https://mock.osv/v1/query'
        },
        osvQueries: [{ package: { name: 'openssl-wrapper', ecosystem: 'npm' } }],
        baseBackoffMs: 1,
        maxBackoffMs: 5
      });
      assert.strictEqual(fullRes.ok, true);
      assert.ok(fullRes.totalSkippedMalformed >= 2, 'Malformed items must be counted and skipped cleanly');
      assert.ok(epssCalls >= 2, '503 retry must have occurred on FIRST EPSS');
      assert.ok(fullRes.sources.every((s) => s.isComplete), 'All 5 completed sources must mark isComplete=true');
      console.log('  ✓ 2. All 5 authoritative sources ingested (retries, partial pagination check, malformed resilience, aliases, lifecycle)');
    }

    // Exact CVE/alias lookup, 6-level listing, FTS5 metadata filters, provenance & freshness
    {
      const byId = cve.lookupCve(conn, 'CVE-2025-10001');
      assert.strictEqual(byId.found, true);
      assert.ok(byId.record);
      assert.strictEqual(byId.record.severity, 'critical');
      assert.strictEqual(byId.record.kev_listed, true);
      assert.strictEqual(byId.record.epss_score, 0.9412);
      assert.ok(byId.record.aliases.includes('GHSA-ABCD-EFGH-1234'));
      assert.ok(!byId.record.description.includes('\u0000'), 'Untrusted NUL byte must be stripped');
      assert.ok(!byId.record.references.some((r) => r.url.startsWith('javascript:')), 'javascript: reference URLs must be stripped');
      assert.ok(byId.record.sources.length >= 4, 'Provenance snapshots from cve_v5, cisa_kev, first_epss, osv expected');
      assert.ok(byId.record.sources.every((s) => s.content_hash.length === 64));

      const byAlias = cve.lookupCve(conn, 'GHSA-abcd-efgh-1234');
      assert.strictEqual(byAlias.found, true);
      assert.strictEqual(byAlias.record?.cve_id, 'CVE-2025-10001');

      const rejected = cve.lookupCve(conn, 'CVE-2025-10005');
      assert.strictEqual(rejected.record?.lifecycle_status, 'rejected');
      assert.strictEqual(rejected.record?.severity, 'unknown');

      const disputed = cve.lookupCve(conn, 'CVE-2025-10006');
      assert.strictEqual(disputed.record?.lifecycle_status, 'disputed');

      // All 6 severity levels represented and queryable via listCvesByLevel
      for (const lvl of ['critical', 'high', 'medium', 'low', 'none', 'unknown'] as const) {
        const res = cve.listCvesByLevelService(conn, lvl, { limit: 10 });
        assert.ok(res.total >= 1, `Expected >= 1 record for severity level "${lvl}"`);
        assert.ok(res.items.every((it) => it.severity === lvl));
      }

      // FTS5 search with severity, year, vendor, product, ecosystem, kevOnly, status filters
      const ftsKev = cve.searchCvesFts(conn, 'TLS handshake overflow', { severity: 'critical', year: 2025, ecosystem: 'npm', kevOnly: true });
      assert.strictEqual(ftsKev.length, 1);
      assert.strictEqual(ftsKev[0].record.cve_id, 'CVE-2025-10001');

      const ftsNvd = cve.searchCvesFts(conn, 'SQL injection', { severity: 'high', year: 2024, vendor: 'acme', product: 'admin' });
      assert.strictEqual(ftsNvd.length, 1);
      assert.strictEqual(ftsNvd[0].record.cve_id, 'CVE-2024-20002');

      // Stale source warning detection
      conn.prepare("UPDATE cve_source_checkpoints SET last_success_at = '2020-01-01T00:00:00Z' WHERE source_name = 'cisa_kev'").run();
      const staleStatus = cve.getCveDatasetStatusService(conn);
      assert.ok(staleStatus.warnings.some((w) => w.includes('source_stale:cisa_kev')));
      console.log('  ✓ 3. Exact ID/alias lookup, all 6 severity levels, FTS5 metadata filters, provenance & freshness warnings');
    }

    // Derived index isolation + CPU fallback + mid-batch OOM checkpoint resume + offline degradation
    {
      const beforeCanonical = (conn.prepare('SELECT COUNT(*) c FROM cve_records').get() as { c: number }).c;
      const beforeSkills = (conn.prepare('SELECT COUNT(*) c FROM skills').get() as { c: number }).c;
      const beforeCode = (conn.prepare('SELECT COUNT(*) c FROM code_chunks').get() as { c: number }).c;

      // Rebuild FTS5 only: canonical & unrelated tables stay intact
      const rebuilt = cve.rebuildCveFtsIndex(conn);
      assert.strictEqual(rebuilt.cvesRebuilt, beforeCanonical);
      assert.strictEqual((conn.prepare('SELECT COUNT(*) c FROM cve_records').get() as { c: number }).c, beforeCanonical);
      assert.strictEqual((conn.prepare('SELECT COUNT(*) c FROM skills').get() as { c: number }).c, beforeSkills);
      assert.strictEqual((conn.prepare('SELECT COUNT(*) c FROM code_chunks').get() as { c: number }).c, beforeCode);

      // Provider probe GPU OOM -> automatic CPU fallback + mid-run batch failure + resume from checkpoint
      let batchCalls = 0;
      const flakyEmbedFn = async (texts: string[], opts?: { provider?: string }) => {
        if (opts?.provider === 'cuda') {
          throw new Error('CUDA out of memory while allocating tensor');
        }
        if (texts.length === 1 && texts[0].includes('viability probe')) {
          return [makeDeterministicVector(1)];
        }
        batchCalls += 1;
        if (batchCalls === 2) {
          throw new Error('Transient OOM on batch 2');
        }
        return texts.map((t, i) => makeDeterministicVector(t.length + i + batchCalls));
      };

      const partialIdx = await cve.buildCveIndexService(conn, {
        batchSize: 2,
        preferredProviders: ['cuda', 'cpu'],
        embedFn: flakyEmbedFn,
        modelId: 'synth-test-embed',
        dim: 8
      });
      assert.strictEqual(partialIdx.status, 'partial', 'Mid-run batch error must yield partial status preserving batch 1');
      assert.strictEqual(partialIdx.providerSelected, 'cpu');
      assert.deepStrictEqual(partialIdx.attemptedProviders, ['cuda', 'cpu']);
      assert.ok(partialIdx.fallbackReason.includes('CUDA out of memory'));
      assert.strictEqual(partialIdx.processedCount, 2, 'First committed batch must be preserved');

      // Resume failed/partial job and finish remaining chunks
      const resumedIdx = await cve.retryCveIndex(conn, {
        batchSize: 2,
        preferredProviders: ['cpu'],
        embedFn: async (texts) => texts.map((t, i) => makeDeterministicVector(t.length + i + 7)),
        modelId: 'synth-test-embed',
        dim: 8
      });
      assert.strictEqual(resumedIdx.ok, true);
      assert.strictEqual(resumedIdx.status, 'completed');
      assert.strictEqual((conn.prepare('SELECT COUNT(*) c FROM cve_chunk_embeddings').get() as { c: number }).c, beforeCanonical);

      // Hybrid RRF search combines FTS5 + semantic vectors cleanly
      const hybridRes = await cve.searchCveHybrid(conn, 'TLS handshake overflow', { severity: 'critical' }, {
        embedFn: async () => [makeDeterministicVector(50)]
      });
      assert.strictEqual(hybridRes.mode, 'hybrid');
      assert.ok(hybridRes.items.some((h) => h.record.cve_id === 'CVE-2025-10001'));

      // Active job lock prevents overlapping builds
      cve.createIndexerJob(conn, { jobId: 'active_lock_job', jobType: 'build', levelFilter: 'all' });
      const blockedBuild = await cve.buildCveIndexService(conn, { skipVectors: true });
      assert.strictEqual(blockedBuild.ok, false);
      assert.strictEqual(blockedBuild.status, 'blocked');
      assert.ok(blockedBuild.errorSummary?.includes('ACTIVE_INDEXER_JOB_EXISTS'));
      cve.updateIndexerJob(conn, 'active_lock_job', { status: 'completed', finishedAt: new Date().toISOString() });

      // Offline / corrupt model failure leaves canonical + FTS5 intact and reports honest diagnostics
      const offlineDiag = await cve.getCveIndexerDiagnostics(conn, {
        preferredProviders: ['cuda', 'cpu'],
        embedFn: async () => { throw new Error('Failed to load model: offline mode'); }
      });
      assert.strictEqual(offlineDiag.model_ready, false);
      assert.strictEqual(offlineDiag.fts_ready, true);
      assert.strictEqual(offlineDiag.canonical_count, beforeCanonical);
      assert.ok(offlineDiag.warnings.some((w) => w.includes('embedding_unavailable')));

      const degradedSearch = await cve.searchCveHybrid(conn, 'SQL injection', {}, {
        embedFn: async () => { throw new Error('offline model unavailable'); }
      });
      assert.strictEqual(degradedSearch.mode, 'fts5');
      assert.ok(degradedSearch.warnings.some((w) => w.includes('vector_search_degraded')));
      assert.strictEqual(degradedSearch.items[0].record.cve_id, 'CVE-2024-20002');
      console.log('  ✓ 4. Derived index isolation, CPU fallback, OOM checkpoint resume, lock guard, and offline degradation');

      // Atomic staged vector rebuild preserves active embeddings on failure/interruption & swaps atomically on success
      const snapshotBefore = conn.prepare('SELECT chunk_id, model_id, provider, length(vector) AS vlen FROM cve_chunk_embeddings ORDER BY chunk_id').all();
      assert.strictEqual(snapshotBefore.length, beforeCanonical);
      const activeSearchBefore = cve.searchCveVectors(conn, makeDeterministicVector(50), { limit: 5 });
      assert.ok(activeSearchBefore.length > 0, 'Active embeddings must be searchable prior to rebuild');

      // Provider unavailable during rebuild -> old active embeddings retained
      const unavailRebuild = await cve.rebuildCveDerivedIndexes(conn, {
        preferredProviders: ['cuda', 'cpu'],
        embedFn: async () => { throw new Error('Embedding provider unavailable'); },
        modelId: 'synth-v2-failed',
        dim: 8
      });
      assert.strictEqual(unavailRebuild.ok, false);
      assert.strictEqual(unavailRebuild.status, 'failed');
      assert.ok(unavailRebuild.errorSummary?.includes('previous active embeddings retained'));
      assert.deepStrictEqual(
        conn.prepare('SELECT chunk_id, model_id, provider, length(vector) AS vlen FROM cve_chunk_embeddings ORDER BY chunk_id').all(),
        snapshotBefore,
        'Active embeddings must remain untouched when provider is unavailable'
      );
      assert.ok(cve.searchCveVectors(conn, makeDeterministicVector(50), { limit: 5 }).length > 0);

      // Mid-build OOM/failure on batch 2 -> staging discarded, old active embeddings retained
      let rebuildBatchCalls = 0;
      const midFailRebuild = await cve.rebuildCveDerivedIndexes(conn, {
        batchSize: 2,
        preferredProviders: ['cpu'],
        embedFn: async (texts) => {
          if (texts.length === 1 && texts[0].includes('viability probe')) return [makeDeterministicVector(1)];
          rebuildBatchCalls += 1;
          if (rebuildBatchCalls === 2) throw new Error('Simulated mid-rebuild OOM on batch 2');
          return texts.map((t, i) => makeDeterministicVector(t.length + i + 99));
        },
        modelId: 'synth-v2-midfail',
        dim: 8
      });
      assert.strictEqual(midFailRebuild.ok, false);
      assert.strictEqual(midFailRebuild.status, 'failed');
      assert.deepStrictEqual(
        conn.prepare('SELECT chunk_id, model_id, provider, length(vector) AS vlen FROM cve_chunk_embeddings ORDER BY chunk_id').all(),
        snapshotBefore,
        'Active embeddings must remain untouched after mid-build failure'
      );
      assert.ok(cve.searchCveVectors(conn, makeDeterministicVector(50), { limit: 5 }).length > 0);

      // Interrupted / incomplete replacement vector batch -> old active embeddings retained
      const incompleteRebuild = await cve.rebuildCveDerivedIndexes(conn, {
        batchSize: 2,
        preferredProviders: ['cpu'],
        embedFn: async (texts) => {
          if (texts.length === 1 && texts[0].includes('viability probe')) return [makeDeterministicVector(1)];
          return [makeDeterministicVector(33), null];
        },
        modelId: 'synth-v2-incomplete',
        dim: 8
      });
      assert.strictEqual(incompleteRebuild.ok, false);
      assert.strictEqual(incompleteRebuild.status, 'failed');
      assert.deepStrictEqual(
        conn.prepare('SELECT chunk_id, model_id, provider, length(vector) AS vlen FROM cve_chunk_embeddings ORDER BY chunk_id').all(),
        snapshotBefore,
        'Active embeddings must remain untouched after incomplete replacement build'
      );

      // Successful rebuild -> validates staging & swaps atomically to new model
      const okRebuild = await cve.rebuildCveDerivedIndexes(conn, {
        batchSize: 2,
        preferredProviders: ['cpu'],
        embedFn: async (texts) => texts.map((t, i) => makeDeterministicVector(t.length + i + 55)),
        modelId: 'synth-v2-model',
        dim: 8
      });
      assert.strictEqual(okRebuild.ok, true);
      assert.strictEqual(okRebuild.status, 'completed');
      assert.strictEqual(okRebuild.processedCount, beforeCanonical);
      const afterModels = conn.prepare('SELECT DISTINCT model_id FROM cve_chunk_embeddings').all().map((r: Record<string, unknown>) => String(r.model_id));
      assert.deepStrictEqual(afterModels, ['synth-v2-model']);
      assert.strictEqual((conn.prepare('SELECT COUNT(*) c FROM cve_chunk_embeddings').get() as { c: number }).c, beforeCanonical);
      console.log('  ✓ 5. Atomic staged vector rebuild preserves active embeddings on failure and swaps cleanly on success');
    }

    console.log('\nALL ISSUE #102 PHASE 3 CVE CORE TESTS PASSED');
  } finally {
    conn.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
