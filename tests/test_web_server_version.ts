#!/usr/bin/env node
/**
 * Regression test: @konoha/adapters web_server must resolve the root konoha-mcp
 * package.json version (never silently falling back to stale '2.2.22' or '0.0.0').
 */
'use strict';

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');

interface HealthResponse {
  status: string;
  version: string;
}

interface CsrfResponse {
  token: string;
  version: string;
}

interface StartedServer {
  url: string;
  token: string;
  stop: () => Promise<void>;
}

interface VersionSnapshotBody {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  checked_at: string | null;
  source: string;
  upgrade_command: string;
}

interface MetricsBody {
  version_status: VersionSnapshotBody | null;
}

const REPO_ROOT = path.resolve(__dirname, '..');
const rootPkg = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')
) as { name: string; version: string };
const expectedVersion = String(rootPkg.version).replace(/^v+/, '');

async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(url, { headers });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

async function runVersionSuite(): Promise<void> {
  const tempAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_web_ver_'));
  const prevAuthFile = process.env.KONOHA_AUTH_FILE;
  const prevKonohaHome = process.env.KONOHA_HOME;
  const prevRegistryUrl = process.env.KONOHA_NPM_REGISTRY_URL;
  const prevNoCheck = process.env.KONOHA_NO_UPDATE_CHECK;
  const prevRateLimit = process.env.KONOHA_DISABLE_RATE_LIMIT;
  const prevPoller = process.env.KONOHA_DISABLE_TELEGRAM_POLLER;

  process.env.KONOHA_AUTH_FILE = path.join(tempAuthDir, 'web_auth.json');
  process.env.KONOHA_HOME = tempAuthDir;
  process.env.KONOHA_DISABLE_RATE_LIMIT = '1';
  process.env.KONOHA_DISABLE_TELEGRAM_POLLER = '1';
  delete process.env.KONOHA_NPM_REGISTRY_URL;
  delete process.env.KONOHA_NO_UPDATE_CHECK;

  const { startWebServer } = require(path.join(REPO_ROOT, 'dist', 'src', 'web_server.js')) as {
    startWebServer: (options?: { port?: number; host?: string; version?: string }) => Promise<StartedServer>;
  };

  let defaultSrv: StartedServer | null = null;
  let blankOverrideSrv: StartedServer | null = null;
  let explicitOverrideSrv: StartedServer | null = null;
  let mockRegistrySrv: ReturnType<typeof http.createServer> | null = null;
  let mockServedVersion = '9.9.9';
  let mockHits = 0;

  try {
    defaultSrv = await startWebServer({ port: 0, host: '127.0.0.1' });
    const health = await fetchJson<HealthResponse>(`${defaultSrv.url}/api/v1/health`);
    assert.equal(health.status, 200);
    assert.equal(health.body.version, expectedVersion, `Expected /api/v1/health version ${expectedVersion}, got ${health.body.version}`);
    assert.notEqual(health.body.version, '2.2.22');
    assert.notEqual(health.body.version, '0.0.0');

    const csrf = await fetchJson<CsrfResponse>(`${defaultSrv.url}/api/v1/csrf`);
    assert.equal(csrf.status, 200);
    assert.equal(csrf.body.version, expectedVersion, `Expected /api/v1/csrf version ${expectedVersion}, got ${csrf.body.version}`);

    // Unauthenticated /api/v1/version must reject with 401.
    const unauthVersion = await fetchJson<Record<string, unknown>>(`${defaultSrv.url}/api/v1/version`);
    assert.equal(unauthVersion.status, 401, 'Unauthenticated /api/v1/version must reject with 401');

    // Warm one-time lazy @konoha/domain & GPU imports inside /api/v1/system/metrics,
    // then verify steady-state metrics exposes version_status synchronously (< 200ms).
    const authHeaders = { 'X-Konoha-Web-Token': defaultSrv.token };
    const warmupRes = await fetchJson<MetricsBody>(`${defaultSrv.url}/api/v1/system/metrics`, authHeaders);
    assert.equal(warmupRes.status, 200);
    const t0 = Date.now();
    const metricsRes = await fetchJson<MetricsBody>(`${defaultSrv.url}/api/v1/system/metrics`, authHeaders);
    const metricsElapsedMs = Date.now() - t0;
    assert.equal(metricsRes.status, 200);
    assert.ok(metricsElapsedMs < 200, `/api/v1/system/metrics must answer synchronously (< 200ms), took ${metricsElapsedMs}ms`);
    assert.ok(metricsRes.body.version_status && typeof metricsRes.body.version_status === 'object', 'metrics must expose version_status');
    assert.equal(metricsRes.body.version_status.current_version, expectedVersion);
    assert.equal(metricsRes.body.version_status.upgrade_command, 'konoha upgrade');

    // Mock npm registry returning newer version 9.9.9 -> GET /api/v1/version?refresh=1 detects it.
    mockRegistrySrv = http.createServer((_req, res) => {
      mockHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'konoha-mcp', version: mockServedVersion, 'dist-tags': { latest: mockServedVersion } }));
    });
    await new Promise<void>((resolve) => mockRegistrySrv!.listen(0, '127.0.0.1', () => resolve()));
    const regAddr = mockRegistrySrv.address() as { port: number };
    process.env.KONOHA_NPM_REGISTRY_URL = `http://127.0.0.1:${regAddr.port}`;

    const refreshRes = await fetchJson<VersionSnapshotBody>(`${defaultSrv.url}/api/v1/version?refresh=1`, authHeaders);
    assert.equal(refreshRes.status, 200);
    assert.equal(refreshRes.body.current_version, expectedVersion);
    assert.equal(refreshRes.body.latest_version, '9.9.9');
    assert.equal(refreshRes.body.update_available, true);
    assert.equal(refreshRes.body.upgrade_command, 'konoha upgrade');
    assert.equal(refreshRes.body.source, 'remote');
    assert.ok(mockHits >= 1, 'refresh=1 must query configured registry');

    // Cached read via /api/v1/system/metrics must not trigger extra registry traffic.
    const hitsAfterRefresh = mockHits;
    const updatedMetrics = await fetchJson<MetricsBody>(`${defaultSrv.url}/api/v1/system/metrics`, authHeaders);
    assert.equal(updatedMetrics.status, 200);
    assert.equal(mockHits, hitsAfterRefresh, '/api/v1/system/metrics must read in-memory snapshot without hitting registry');
    assert.equal(updatedMetrics.body.version_status?.latest_version, '9.9.9');
    assert.equal(updatedMetrics.body.version_status?.update_available, true);

    // Lower registry version reports update_available: false, and package.json stays untouched.
    mockServedVersion = '2.2.32';
    const olderRes = await fetchJson<VersionSnapshotBody>(`${defaultSrv.url}/api/v1/version?refresh=1`, authHeaders);
    assert.equal(olderRes.status, 200);
    assert.equal(olderRes.body.update_available, false);
    assert.equal(
      String(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version).replace(/^v+/, ''),
      expectedVersion,
      'web version checker must never auto-upgrade package.json'
    );

    // Negative / edge check: blank explicit version must fall back to root package version, not '' or '2.2.22'
    blankOverrideSrv = await startWebServer({ port: 0, host: '127.0.0.1', version: '   ' });
    const blankHealth = await fetchJson<HealthResponse>(`${blankOverrideSrv.url}/api/v1/health`);
    assert.equal(blankHealth.status, 200);
    assert.equal(blankHealth.body.version, expectedVersion);

    // Explicit override strips leading 'v' prefix cleanly
    explicitOverrideSrv = await startWebServer({ port: 0, host: '127.0.0.1', version: 'v3.9.1-test' });
    const overrideHealth = await fetchJson<HealthResponse>(`${explicitOverrideSrv.url}/api/v1/health`);
    assert.equal(overrideHealth.status, 200);
    assert.equal(overrideHealth.body.version, '3.9.1-test');

    console.log(`✅ web_server_version: /api/v1/health, /api/v1/csrf, /api/v1/version, and metrics version_status verified (${expectedVersion})`);
  } finally {
    if (explicitOverrideSrv) await explicitOverrideSrv.stop();
    if (blankOverrideSrv) await blankOverrideSrv.stop();
    if (defaultSrv) await defaultSrv.stop();
    if (mockRegistrySrv) await new Promise<void>((resolve) => mockRegistrySrv!.close(() => resolve()));
    if (prevAuthFile === undefined) delete process.env.KONOHA_AUTH_FILE;
    else process.env.KONOHA_AUTH_FILE = prevAuthFile;
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    if (prevRegistryUrl === undefined) delete process.env.KONOHA_NPM_REGISTRY_URL;
    else process.env.KONOHA_NPM_REGISTRY_URL = prevRegistryUrl;
    if (prevNoCheck === undefined) delete process.env.KONOHA_NO_UPDATE_CHECK;
    else process.env.KONOHA_NO_UPDATE_CHECK = prevNoCheck;
    if (prevRateLimit === undefined) delete process.env.KONOHA_DISABLE_RATE_LIMIT;
    else process.env.KONOHA_DISABLE_RATE_LIMIT = prevRateLimit;
    if (prevPoller === undefined) delete process.env.KONOHA_DISABLE_TELEGRAM_POLLER;
    else process.env.KONOHA_DISABLE_TELEGRAM_POLLER = prevPoller;
    fs.rmSync(tempAuthDir, { recursive: true, force: true });
  }
}

runVersionSuite().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
