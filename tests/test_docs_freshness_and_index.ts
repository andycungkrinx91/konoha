#!/usr/bin/env node
// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

/**
 * tests/test_docs_freshness_and_index.ts — Merged Cluster 1 suite:
 * 1. Docs drift freshness report & web API routes (/api/v1/docs/drift, /api/v1/tools).
 * 2. docs/README.md index coverage and docs/archive/ isolation checks.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

let createdAuthDir: string | null = null;
if (!process.env.KONOHA_AUTH_FILE) {
  createdAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_auth_'));
  process.env.KONOHA_AUTH_FILE = path.join(createdAuthDir, 'web_auth.json');
}

const { collectDocsDrift } = require('@konoha/kernel');

const ROOT_DIR = path.resolve(__dirname, '..');
const DOC_DIR = path.join(ROOT_DIR, 'docs');
const ARCHIVE_DIR = path.join(DOC_DIR, 'archive');
const INDEX_FILE = path.join(DOC_DIR, 'README.md');
const ARCHIVE_INDEX_FILE = path.join(ARCHIVE_DIR, 'README.md');
const LINK_PATTERN = /!?\[[^\]]*\]\(([^)]+)\)/g;

function buildFreshnessFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-drift-'));
  fs.mkdirSync(path.join(root, 'docs', 'SecurityCompliance'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '9.9.9' }));
  fs.writeFileSync(path.join(root, 'README.md'), '# readme\n');
  fs.writeFileSync(path.join(root, 'docs', 'OLD.md'), 'stale prose mentioning v1.2.3\n');
  fs.writeFileSync(path.join(root, 'docs', 'NEW.md'), 'fresh prose\n');
  fs.writeFileSync(path.join(root, 'docs', 'SecurityCompliance', 'AUDIT.md'), 'archived\n');
  fs.mkdirSync(path.join(root, 'docs', 'archive', 'security'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'archive', 'security', 'OLD-AUDIT.md'), 'archived\n');

  const cutMs = Date.now() - 60 * 60 * 1000;
  fs.utimesSync(path.join(root, 'package.json'), new Date(cutMs), new Date(cutMs));
  const older = new Date(cutMs - 24 * 60 * 60 * 1000);
  fs.utimesSync(path.join(root, 'README.md'), older, older);
  fs.utimesSync(path.join(root, 'docs', 'OLD.md'), older, older);
  const newer = new Date(cutMs + 5 * 60 * 1000);
  fs.utimesSync(path.join(root, 'docs', 'NEW.md'), newer, newer);
  return root;
}

async function authenticate(base: string, webToken: string) {
  const jsonPost = (route: string, body: unknown, cookie?: string) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Konoha-Web-Token': webToken
    };
    if (cookie) headers.Cookie = cookie;
    return fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) });
  };
  const cookiesOf = (res: Response) => {
    const raw = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')];
    return raw.filter(Boolean).map((c) => String(c).split(';')[0]).join('; ');
  };

  const bootstrapPassword = process.env.KONOHA_TEST_PASSWORD || 'konohagakure';
  const login = await jsonPost('/api/v1/auth/login', { password: bootstrapPassword });
  assert.strictEqual(login.status, 200, 'test password must authenticate against the isolated auth store');
  const session = cookiesOf(login);
  const payload = await login.json();
  if (!payload.requires_password_change) return session;

  const rotated = await jsonPost('/api/v1/auth/change-password', {
    current_password: bootstrapPassword,
    new_password: 'Konoha-Docs-Test-2026!'
  }, session);
  assert.strictEqual(rotated.status, 200, 'bootstrap session must be able to rotate its password');
  const relogin = await jsonPost('/api/v1/auth/login', { password: 'Konoha-Docs-Test-2026!' });
  assert.strictEqual(relogin.status, 200, 'rotated password must authenticate');
  return cookiesOf(relogin);
}

async function checkDriftApiEndpoints() {
  const { createWebServer } = require(path.join(ROOT_DIR, 'dist', 'src', 'web_server'));
  const port = 1404 + Math.floor(Math.random() * 200);
  const wrapper = createWebServer({ port });
  await new Promise((resolve) => wrapper.server.listen(port, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${port}`;
  try {
    const cookie = await authenticate(base, wrapper.token);

    for (const route of ['/api/v1/docs/drift', '/api/v1/tools']) {
      const res = await fetch(base + route, { headers: { Cookie: cookie } });
      assert.strictEqual(res.status, 200, `${route} must answer 200`);
      const body = await res.json();
      assert.ok(body && typeof body === 'object', `${route} must return an object`);
      if (route === '/api/v1/docs/drift') {
        assert.ok(Array.isArray(body.docs) && body.docs.length > 0, 'drift report must list documents');
        assert.strictEqual(typeof body.total, 'number');
        assert.ok(body.counts && typeof body.counts.unknown === 'number');
      } else {
        assert.ok(Array.isArray(body.tools) && body.tools.includes('yamanaka'), 'tool catalog must include yamanaka');
        assert.ok(body.count >= 48, 'tool catalog must report the canonical count');
        assert.ok(Array.isArray(body.deprecated), 'deprecated aliases must be listed separately');
      }
    }
  } finally {
    await new Promise((resolve) => wrapper.server.close(resolve));
  }
}

async function runDocsFreshnessChecks() {
  console.log('docs freshness report');
  let passed = 0;
  let failed = 0;
  async function test(name: string, fn: () => unknown) {
    try {
      await fn();
      passed += 1;
      console.log(`  PASS ${name}`);
    } catch (e) {
      failed += 1;
      console.log(`  FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  await test('files older than the release cut are reported as review_pending', () => {
    const root = buildFreshnessFixture();
    try {
      const report = collectDocsDrift({ rootDir: root });
      assert.strictEqual(report.version, '9.9.9');
      assert.ok(report.cutAt, 'cutAt must be measured from package.json');
      assert.strictEqual(report.total, 5);
      const byFile = Object.fromEntries(report.docs.map((d: { file: string; status: string }) => [d.file, d.status]));
      assert.strictEqual(byFile['README.md'], 'review_pending');
      assert.strictEqual(byFile['docs/OLD.md'], 'review_pending');
      assert.strictEqual(byFile['docs/NEW.md'], 'current');
      assert.strictEqual(byFile['docs/SecurityCompliance/AUDIT.md'], 'historical');
      assert.strictEqual(byFile['docs/archive/security/OLD-AUDIT.md'], 'historical');
    } finally {
      rmSyncWithRetry(root, { recursive: true, force: true });
    }
  });

  await test('counts always sum to total and every doc states a reason', () => {
    const root = buildFreshnessFixture();
    try {
      const report = collectDocsDrift({ rootDir: root });
      const sum = (Object.values(report.counts) as number[]).reduce((a, b) => a + b, 0);
      assert.strictEqual(sum, report.total);
      for (const doc of report.docs) {
        assert.ok(typeof doc.reason === 'string' && doc.reason.length > 0, `missing reason for ${doc.file}`);
        assert.ok(doc.modifiedAt, `missing modifiedAt for ${doc.file}`);
      }
    } finally {
      rmSyncWithRetry(root, { recursive: true, force: true });
    }
  });

  await test('version strings in prose never influence the verdict', () => {
    const root = buildFreshnessFixture();
    try {
      const report = collectDocsDrift({ rootDir: root });
      const oldDoc = report.docs.find((d: { file: string }) => d.file === 'docs/OLD.md');
      assert.strictEqual(oldDoc.status, 'review_pending', 'prose version must not upgrade the verdict');
    } finally {
      rmSyncWithRetry(root, { recursive: true, force: true });
    }
  });

  await test('a missing package.json yields unknown rather than a guessed verdict', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-drift-nopkg-'));
    try {
      fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(root, 'docs', 'X.md'), 'text\n');
      const report = collectDocsDrift({ rootDir: root });
      assert.strictEqual(report.version, null);
      assert.strictEqual(report.cutAt, null);
      assert.strictEqual(report.counts.unknown, report.total);
      assert.strictEqual(report.counts.current + report.counts.review_pending, 0);
    } finally {
      rmSyncWithRetry(root, { recursive: true, force: true });
    }
  });

  await test('the live repository report is internally consistent', () => {
    const report = collectDocsDrift();
    assert.ok(report.total > 0, 'repository must ship markdown docs');
    const sum = (Object.values(report.counts) as number[]).reduce((a, b) => a + b, 0);
    assert.strictEqual(sum, report.total);
    assert.ok(report.docs.some((d: { status: string }) => d.status === 'historical'), 'archived records must be classified');
  });

  await test('web API exposes the drift report and the tool catalog', checkDriftApiEndpoints);
  console.log(`\n${passed} passed, ${failed} failed`);
  assert.strictEqual(failed, 0, `${failed} docs freshness check(s) failed`);
}

function _rel(file: string) {
  return path.relative(ROOT_DIR, file).split(path.sep).join('/');
}

function _walk(dir: string, acc: string[]) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) _walk(full, acc);
    else acc.push(full);
  }
  return acc;
}

function _links(file: string) {
  const content = fs.readFileSync(file, 'utf-8');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  LINK_PATTERN.lastIndex = 0;
  while ((m = LINK_PATTERN.exec(content)) !== null) out.push(m[1].trim());
  return out;
}

function _resolve(fromDir: string, raw: string) {
  if (!raw || /^(?:https?:|mailto:|tel:|data:|#)/i.test(raw)) return null;
  const target = raw.split('#')[0].split('?')[0];
  return target ? path.resolve(fromDir, target) : null;
}

function _isInsideArchive(target: string) {
  const rel = path.relative(ARCHIVE_DIR, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function groupLiveCoverage(failures: string[]) {
  const indexTargets = new Set(_links(INDEX_FILE).map((raw) => _resolve(DOC_DIR, raw)).filter(Boolean));
  const live = _walk(DOC_DIR, []).filter((f) => f !== INDEX_FILE && !_isInsideArchive(f));
  const missing = live.filter((f) => !indexTargets.has(f)).map(_rel);
  failures.push(...missing.map((f) => `group 1: live file not linked from docs/README.md: ${f}`));
  return live.length;
}

function groupArchiveCoverage(failures: string[]) {
  if (!fs.existsSync(ARCHIVE_INDEX_FILE)) {
    failures.push('group 2: docs/archive/README.md is missing');
    return 0;
  }
  const text = fs.readFileSync(ARCHIVE_INDEX_FILE, 'utf-8');
  const archived = _walk(ARCHIVE_DIR, []).filter((f) => f !== ARCHIVE_INDEX_FILE);
  const unnamed = archived.filter((f) => !text.includes(path.basename(f))).map(_rel);
  failures.push(...unnamed.map((f) => `group 2: archived file not named in docs/archive/README.md: ${f}`));
  return archived.length;
}

function groupIndexLinks(failures: string[]) {
  const targets = _links(INDEX_FILE).map((raw) => _resolve(DOC_DIR, raw)).filter(Boolean) as string[];
  for (const target of targets) {
    if (!fs.existsSync(target)) {
      failures.push(`group 3: docs/README.md links to a missing path: ${_rel(target)}`);
    } else if (_isInsideArchive(target) && target !== ARCHIVE_INDEX_FILE) {
      failures.push(`group 3: docs/README.md links to an archived file instead of the live document: ${_rel(target)}`);
    }
  }
  return targets.length;
}

function groupTopicKeys(failures: string[]) {
  const rows = fs.readFileSync(INDEX_FILE, 'utf-8').split('\n').filter((line) => /^\|\s*`[^`]+`\s*\|/.test(line));
  const keys = new Map<string, boolean>();
  const targets = new Map<string, boolean>();
  for (const row of rows) {
    const cells = row.split('|').map((c) => c.trim());
    const key = (row.match(/^\|\s*`([^`]+)`/) || [])[1];
    if (key) {
      if (keys.has(key)) failures.push(`group 4: duplicate topic key \`${key}\``);
      keys.set(key, true);
    }
    const raw = (cells.find((c) => /\]\(/.test(c)) || '').match(/\]\(([^)]+)\)/);
    const target = raw ? _resolve(DOC_DIR, raw[1]) : null;
    if (target) {
      const rel = _rel(target);
      if (targets.has(rel)) failures.push(`group 4: duplicate row target ${rel}`);
      targets.set(rel, true);
    }
  }
  if (rows.length === 0) failures.push('group 4: docs/README.md declares no topic rows');
  return rows.length;
}

function groupNoLiveArchiveLinks(failures: string[]) {
  const live = _walk(DOC_DIR, []).filter((f) => f.endsWith('.md') && f !== INDEX_FILE && !_isInsideArchive(f));
  live.push(path.join(ROOT_DIR, 'README.md'));
  for (const file of live) {
    if (!fs.existsSync(file)) continue;
    for (const raw of _links(file)) {
      const target = _resolve(path.dirname(file), raw);
      if (target && _isInsideArchive(target)) {
        failures.push(`group 5: live document links into the archive: ${_rel(file)} -> ${raw}`);
      }
    }
  }
  return live.length;
}

function runDocsIndexChecks() {
  assert.ok(fs.existsSync(INDEX_FILE), 'docs/README.md is missing');
  const failures: string[] = [];
  const groups: Array<[string, number]> = [
    ['1 live coverage', groupLiveCoverage(failures)],
    ['2 archive coverage', groupArchiveCoverage(failures)],
    ['3 index links', groupIndexLinks(failures)],
    ['4 topic keys', groupTopicKeys(failures)],
    ['5 no live archive links', groupNoLiveArchiveLinks(failures)]
  ];
  for (const [label, count] of groups) {
    console.log(`${failures.some((f) => f.startsWith(`group ${label[0]}:`)) ? '✗' : '✓'} group ${label}: ${count} item(s) checked`);
  }
  assert.deepStrictEqual(failures, [], `docs index errors:\n${failures.join('\n')}`);
  console.log('✓ docs/README.md indexes every live document and docs/archive/ stays isolated.');
}

async function run() {
  try {
    await runDocsFreshnessChecks();
    runDocsIndexChecks();
  } finally {
    if (createdAuthDir) rmSyncWithRetry(createdAuthDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

module.exports = { run, runDocsFreshnessChecks, runDocsIndexChecks };
