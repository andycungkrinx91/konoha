'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  console.log('Running test_core_ts_batch12.js...');

  const modules = [
    'context_compaction',
    'db_recovery',
    'db_savings',
    'cyber_pack',
    'persona_memory_projects',
    'mcp/langgraph/budget',
    'db_bridges',
    'telegram/config',
    'webhook_manager',
    'agent_contract'
  ];
  for (const modRel of modules) {
    assert.ok(fs.existsSync(path.join(ROOT, 'src', `${modRel}.ts`)), `missing src/${modRel}.ts`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'src', `${modRel}.js`)), false, `unexpected shim src/${modRel}.js`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'dist', `${modRel}.js`)), false, `unexpected flat dist/${modRel}.js`);
    const compiledPath = path.join(ROOT, 'dist', 'src', `${modRel}.js`);
    assert.ok(fs.existsSync(compiledPath), `missing ${compiledPath}`);
    const loaded = require(compiledPath);
    assert.ok(Object.keys(loaded).length > 0, `empty exports for dist/src/${modRel}.js`);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-b12-'));
  const prevHome = process.env.HOME;
  const prevDbPath = process.env.KONOHA_DB_PATH;
  const db = require('../dist/src/db');
  const origDbPath = db.DB_PATH;

  try {
    const testDbDir = path.join(tmpRoot, '.konoha');
    fs.mkdirSync(testDbDir, { recursive: true });
    const testDbPath = path.join(testDbDir, 'skills.db');
    process.env.HOME = tmpRoot;
    db.DB_PATH = testDbPath;
    const initConn = db.getConnection(testDbPath, false);
    db.ensureSchema(initConn);
    initConn.close();

    // Agent contract parity & validation
    const contract = require('../dist/src/agent_contract');
    const light = contract.buildMainAgentContract('codex');
    assert.ok(light.includes(contract.CONTRACT_VERSION));
    assert.ok(Buffer.byteLength(light, 'utf8') <= 1800);
    assert.strictEqual(contract.validateContractText(light).ok, true);
    const subContract = contract.buildSubagentContract('claude');
    assert.ok(subContract.includes('Destructive command'));
    const managed = contract.buildManagedContract(`keep\n\n${light}\n`, light);
    assert.ok(managed.startsWith('keep\n\n'));
    assert.strictEqual(managed.split(contract.CONTRACT_START).length, 2);

    // Webhook manager CRUD & validation
    const webhooks = require('../dist/src/webhook_manager');
    assert.throws(() => webhooks.createWebhook({ name: '', url: 'https://example.com' }), /required/i);
    assert.throws(() => webhooks.createWebhook({ name: 'bad', url: 'ftp://example.com' }), /Invalid URL/i);
    const prevAllowPrivate = process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
    process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = '1';
    try {
      const createdWh = webhooks.createWebhook({
        name: 'batch12-hook',
        url: 'https://127.0.0.1:9999/hook',
        auth_type: 'bearer',
        auth_token: 'secret-token-123'
      });
      assert.strictEqual(createdWh.auth_token, 'secret-token-123');
      assert.strictEqual(webhooks.listWebhooks().length, 1);
      const updatedWh = webhooks.updateWebhook(createdWh.id, { auth_token: '******', enabled: false });
      assert.strictEqual(updatedWh.auth_token, 'secret-token-123');
      assert.strictEqual(updatedWh.enabled, false);
      assert.strictEqual(webhooks.deleteWebhook(createdWh.id), true);
    } finally {
      if (prevAllowPrivate === undefined) delete process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS;
      else process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = prevAllowPrivate;
    }

    // Telegram config CRUD & masking
    const tgConfig = require('../dist/src/telegram/config');
    const savedTg = tgConfig.saveTelegramConfig({
      enabled: true,
      mode: 'two_way',
      bot_token: '12345:abcdef',
      chat_id: -100999,
      webhook_secret: 'wh-sec'
    });
    assert.strictEqual(savedTg.enabled, 1);
    assert.strictEqual(savedTg.mode, 'two_way');
    assert.strictEqual(savedTg.chat_id, '-100999');
    assert.strictEqual(savedTg.bot_token, '12345:abcdef');
    const preservedTg = tgConfig.saveTelegramConfig({ bot_token: '12345...def', webhook_secret: '***' });
    assert.strictEqual(preservedTg.bot_token, '12345:abcdef');
    assert.strictEqual(preservedTg.webhook_secret, 'wh-sec');
    assert.strictEqual(tgConfig.setTelegramEnabled(false).enabled, 0);

    // Bridges DB & CLI shim entrypoint
    const dbBridges = require('../dist/src/db_bridges');
    dbBridges.upsertBridge({ name: 'local-openai', port: 11435, provider: 'openai', apiKey: 'sk-test-key' }, testDbPath);
    const bridges = dbBridges.listBridges(testDbPath);
    assert.strictEqual(bridges.length, 1);
    assert.strictEqual(bridges[0].apiKey, 'sk-test-key');
    dbBridges.setStreamUsage('local-openai', true, testDbPath);
    assert.strictEqual(dbBridges.listBridges(testDbPath)[0].supportsStreamUsage, true);
    dbBridges.setEnabled('local-openai', false, testDbPath);
    assert.strictEqual(dbBridges.listBridges(testDbPath)[0].enabled, false);
    dbBridges.deleteBridge('local-openai', testDbPath);
    assert.strictEqual(dbBridges.listBridges(testDbPath).length, 0);
    const bridgeCli = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'src', 'db_bridges.js'), '--list'], {
      cwd: ROOT,
      env: { ...process.env, HOME: tmpRoot, KONOHA_DB_PATH: testDbPath },
      encoding: 'utf8'
    });
    assert.strictEqual(bridgeCli.status, 0, bridgeCli.stderr);
    assert.deepStrictEqual(JSON.parse(bridgeCli.stdout), []);

    // Persona memory projects
    const pmp = require('../dist/src/persona_memory_projects');
    const projDir = path.join(tmpRoot, 'sample-nextjs');
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'package.json'), JSON.stringify({
      name: 'sample-nextjs',
      dependencies: { next: '15.0.0', tailwindcss: '^4.0.0' }
    }));
    const hash = pmp.saveOrUpdateProject(projDir, 'summary text', null, testDbPath);
    assert.ok(hash.length === 12);
    const profile = pmp.getProjectProfile(hash, testDbPath);
    assert.ok(profile && profile.framework.includes('Next.js'));
    assert.strictEqual(pmp.listProjects(testDbPath).length, 1);
    assert.strictEqual(pmp.deleteProject(hash, true, testDbPath), true);

    // LangGraph budget helper
    const budget = require('../dist/src/mcp/langgraph/budget');
    const res1 = budget.finalizeNodeResult({ turnTokensUsed: 0, tokenBudget: 8192 }, { answer: 'ok' }, 'kage');
    assert.strictEqual(res1.budgetExceeded, false);
    assert.strictEqual(res1.resumeNode, 'kage');
    const res2 = budget.finalizeNodeResult(
      { turnTokensUsed: 8190, tokenBudget: 8192 },
      { text: 'long enough to pass cap' },
      'kage',
      { selfResume: true, selfNode: 'anbu' }
    );
    assert.strictEqual(res2.budgetExceeded, true);
    assert.strictEqual(res2.resumeNode, 'anbu');

    // Cyber pack tar & fail-closed confirm gate
    const cyberPack = require('../dist/src/cyber_pack');
    const longName = `skills/${'a'.repeat(110)}/SKILL.md`;
    const tarBuf = cyberPack.createTar([{ name: longName, data: Buffer.from('hello') }]);
    const parsedTar = cyberPack.readTar(tarBuf);
    assert.strictEqual(parsedTar.length, 1);
    assert.strictEqual(parsedTar[0].name, longName);
    assert.strictEqual(parsedTar[0].data.toString('utf8'), 'hello');
    assert.strictEqual(cyberPack.getState(), 'absent');
    await assert.rejects(() => cyberPack.install({ confirm: false }), /CYBER_PACK_CONFIRM_REQUIRED|--confirm/);

    // DB recovery path validation & integrity check
    const recovery = require('../dist/src/db_recovery');
    assert.strictEqual(recovery.validateDatabasePath('').code, 'INVALID_PATH');
    assert.strictEqual(recovery.validateDatabasePath(`${testDbDir}/../escape.db`).code, 'PATH_TRAVERSAL_REJECTED');
    assert.strictEqual(recovery.checkIntegrity(testDbPath).ok, true);
    const health = recovery.checkDatabase(testDbPath);
    assert.strictEqual(health.ok, true);

    // DB savings net calculation & CLI shim
    const savings = require('../dist/src/db_savings');
    assert.strictEqual(savings.computeNetSavings(10, 25), -15);
    const report = savings.getSavingsReport(testDbPath);
    assert.strictEqual(report.alltime.no_data, true);
    const savingsCli = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'src', 'db_savings.js'), testDbPath], {
      cwd: ROOT,
      env: { ...process.env, HOME: tmpRoot, KONOHA_DB_PATH: testDbPath },
      encoding: 'utf8'
    });
    assert.strictEqual(savingsCli.status, 0, savingsCli.stderr);
    assert.strictEqual(JSON.parse(savingsCli.stdout).alltime.no_data, true);

    // Context compaction
    const compaction = require('../dist/src/context_compaction');
    const q = compaction.resolveDynamicInputQuota({ explicitQuota: 4000 });
    assert.strictEqual(q, 4000);
    const threadRef = compaction.resolveCompactionThreadRef({ taskId: 'b12-task', agent: 'anbu' });
    assert.strictEqual(threadRef.checkpoint_ns, 'agent:anbu');
    const captured = compaction.captureLangGraphCompactionState({
      taskId: 'b12-task',
      agent: 'anbu',
      work: 'migrate batch 12',
      dbPath: testDbPath
    });
    assert.strictEqual(captured.ok, true);
    const latest = compaction.getLatestLangGraphCompactionState({ taskId: 'b12-task', agent: 'anbu', dbPath: testDbPath });
    assert.ok(latest && latest.state && latest.state.agent === 'anbu');
    compaction.resetAgentInputTokens();

    console.log('✓ All test_core_ts_batch12 checks passed cleanly!');
  } finally {
    db.DB_PATH = origDbPath;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevDbPath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbPath;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
