#!/usr/bin/env node
/**
 * Regression test: @konoha/adapters web_server must resolve the root konoha-mcp
 * package.json version (never silently falling back to stale '2.2.22' or '0.0.0').
 */
'use strict';

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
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
  stop: () => Promise<void>;
}

const REPO_ROOT = path.resolve(__dirname, '..');
const rootPkg = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')
) as { name: string; version: string };
const expectedVersion = String(rootPkg.version).replace(/^v+/, '');

async function fetchJson<T>(url: string): Promise<{ status: number; body: T }> {
  const res = await fetch(url);
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

async function runVersionSuite(): Promise<void> {
  const tempAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_web_ver_'));
  const prevAuthFile = process.env.KONOHA_AUTH_FILE;
  const prevRateLimit = process.env.KONOHA_DISABLE_RATE_LIMIT;
  const prevPoller = process.env.KONOHA_DISABLE_TELEGRAM_POLLER;

  process.env.KONOHA_AUTH_FILE = path.join(tempAuthDir, 'web_auth.json');
  process.env.KONOHA_DISABLE_RATE_LIMIT = '1';
  process.env.KONOHA_DISABLE_TELEGRAM_POLLER = '1';

  const { startWebServer } = require(path.join(REPO_ROOT, 'dist', 'src', 'web_server.js')) as {
    startWebServer: (options?: { port?: number; host?: string; version?: string }) => Promise<StartedServer>;
  };

  let defaultSrv: StartedServer | null = null;
  let blankOverrideSrv: StartedServer | null = null;
  let explicitOverrideSrv: StartedServer | null = null;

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

    console.log(`✅ web_server_version: /api/v1/health and /api/v1/csrf report ${expectedVersion}`);
  } finally {
    if (explicitOverrideSrv) await explicitOverrideSrv.stop();
    if (blankOverrideSrv) await blankOverrideSrv.stop();
    if (defaultSrv) await defaultSrv.stop();
    if (prevAuthFile === undefined) delete process.env.KONOHA_AUTH_FILE;
    else process.env.KONOHA_AUTH_FILE = prevAuthFile;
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
