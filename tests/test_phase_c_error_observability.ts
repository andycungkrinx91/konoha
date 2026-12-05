#!/usr/bin/env node
'use strict';

/**
 * Behavior tests verifying that previously silent catches in LspManager and
 * file-write rollback paths record structured diagnostics via kernel `swallow()`.
 */

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const { getSwallowed } = require('@konoha/kernel');
const { restoreNonKonohaRuleFiles } = require('@konoha/domain');
const { LspManager } = require(path.join(REPO_ROOT, 'packages', 'domain', 'dist', 'code_intel', 'lsp_manager.js'));

async function testLspManagerCloseErrorsAreRecorded(): Promise<void> {
  const mgr = new LspManager({ maxClients: 1, idleTtlMs: 0 });

  // Inject a fake pool entry whose close() rejects to exercise shutdownAll().
  const beforeShutdown = getSwallowed().length;
  mgr.pool.set('fake::shutdown', {
    key: 'fake::shutdown',
    rootPath: '/fake',
    language: 'typescript',
    command: 'fake-lsp',
    client: {
      isAlive: () => true,
      close: async () => { throw new Error('lsp close EPIPE'); },
      forceKillSync: () => {}
    },
    idleTimer: null,
    lastUsedAt: Date.now()
  });

  await mgr.shutdownAll();
  const afterShutdown = getSwallowed().slice(beforeShutdown);
  assert.ok(
    afterShutdown.some((r: { site: string; message: string }) =>
      r.site === 'lsp_manager.shutdown_all' && r.message.includes('lsp close EPIPE')
    ),
    `Expected lsp_manager.shutdown_all swallowed record, got: ${JSON.stringify(afterShutdown)}`
  );

  // Inject a fake pool entry to exercise _evictIfFull() when pool reaches maxClients (1).
  const beforeEvict = getSwallowed().length;
  mgr.pool.set('fake::evict', {
    key: 'fake::evict',
    rootPath: '/fake',
    language: 'typescript',
    command: 'fake-lsp',
    client: {
      isAlive: () => true,
      close: async () => { throw new Error('lru close failed'); },
      forceKillSync: () => {}
    },
    idleTimer: null,
    lastUsedAt: Date.now()
  });

  await mgr._evictIfFull('other::key');
  const afterEvict = getSwallowed().slice(beforeEvict);
  assert.ok(
    afterEvict.some((r: { site: string; message: string }) =>
      r.site === 'lsp_manager.lru_evict' && r.message.includes('lru close failed')
    ),
    `Expected lsp_manager.lru_evict swallowed record, got: ${JSON.stringify(afterEvict)}`
  );
}

function testRestoreNonKonohaRuleFilesRecordsWriteFailure(): void {
  const before = getSwallowed().length;
  const missingParentTarget = path.join(
    os.tmpdir(),
    `konoha-nonexistent-parent-${process.pid}-${Date.now()}`,
    'nested',
    'rule.md'
  );
  restoreNonKonohaRuleFiles([{ path: missingParentTarget, content: '# restored' }]);
  const added = getSwallowed().slice(before);
  assert.ok(
    added.some((r: { site: string }) => r.site === 'agent_file_safety.restore_snapshot'),
    `Expected agent_file_safety.restore_snapshot swallowed record, got: ${JSON.stringify(added)}`
  );
}

async function run(): Promise<void> {
  await testLspManagerCloseErrorsAreRecorded();
  testRestoreNonKonohaRuleFilesRecordsWriteFailure();
  console.log('[PASS] test_phase_c_error_observability');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
