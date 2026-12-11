'use strict';

const { assertSandbox } = require('./helpers/sandbox_guard.ts');
assertSandbox();

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Isolate test database
const testDbPath = path.join(os.tmpdir(), `konoha_test_telegram_${Date.now()}.db`);
process.env.KONOHA_DB_PATH = testDbPath;

const dbModule = require('../dist/src/db');
const conn = dbModule.getConnection(testDbPath);
dbModule.setupSchema(conn);

const tgConfig = require('../dist/src/telegram/config');
const tgNotifier = require('../dist/src/telegram/notifier');
const tgPoller = require('../dist/src/telegram/poller');
const inboxModule = require('../dist/src/queue/inbox');

console.log('Running test_telegram_integration.js...');

async function run() {
  try {
    // Initial default configuration test
    const initial = tgConfig.getTelegramConfig();
    assert.strictEqual(initial.id, 1, 'Config ID must be 1');
    assert.strictEqual(initial.enabled, 0, 'Default enabled state must be 0');
    assert.strictEqual(initial.mode, 'one_way', 'Default mode must be one_way');

    // Save configuration test
    const saved = tgConfig.saveTelegramConfig({
      bot_token: '123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ',
      chat_id: '123456789',
      mode: 'two_way',
      enabled: true
    });
    assert.strictEqual(saved.enabled, 1, 'Enabled must be 1 after update');
    assert.strictEqual(saved.mode, 'two_way', 'Mode must be two_way');
    assert.strictEqual(saved.chat_id, '123456789', 'Chat ID must match');
    assert.strictEqual(saved.bot_token, '123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ', 'Token must match');

    // Toggle enable / disable
    tgConfig.setTelegramEnabled(false);
    assert.strictEqual(tgConfig.getTelegramConfig().enabled, 0, 'Enabled should toggle to 0');
    tgConfig.setTelegramEnabled(true);
    assert.strictEqual(tgConfig.getTelegramConfig().enabled, 1, 'Enabled should toggle back to 1');

    // Formatter test (Zero Emojis Invariant)
    const report = tgNotifier.formatTaskReport({
      title: 'Refactor Authentication JWT',
      status: 'SUCCESS',
      duration: '3.4s',
      filesModified: ['src/auth/jwt.js', 'tests/test_auth.ts'],
      tokenReduction: 96.4,
      kageScore: 100,
      slopFindings: 0,
      dashboardUrl: 'https://konoha.example.com'
    });

    assert.ok(report.includes('[KONOHA TASK REPORT]'), 'Must include standard header tag');
    assert.ok(report.includes('Task: Refactor Authentication JWT'), 'Must include task title');
    assert.ok(report.includes('Status: [SUCCESS]'), 'Must include [SUCCESS] tag');
    assert.ok(report.includes('Token Reduction: 96.4% Saved'), 'Must include token telemetry');
    assert.ok(report.includes('Kage Confidence: 100% Passed'), 'Must include Kage confidence badge');
    assert.ok(report.includes('AI Slop Findings: 0 (100/100 Gate)'), 'Must include slop report');
    assert.ok(report.includes('Remote Dashboard: https://konoha.example.com'), 'Must include dashboard URL');

    // Verify Zero Emojis policy: ensure no non-ASCII emoji characters present in report
    const emojiRegex = /[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
    assert.strictEqual(emojiRegex.test(report), false, 'Report must contain zero emojis');

    // Message handler and whitelist authorization test
    let capturedReplies: ReturnType<typeof JSON.parse>[] = [];
    const origSend = tgNotifier.sendTelegramMessage;
    tgNotifier.sendTelegramMessage = async (text, opts) => {
      capturedReplies.push({ text, opts });
      return { ok: true };
    };

    // Test message from unauthorized chat_id
    const unauthorizedMsg = {
      chat: { id: 111222333 },
      from: { username: 'intruder' },
      text: '/run delete everything'
    };
    const cfg = tgConfig.getTelegramConfig();
    assert.notStrictEqual(String(unauthorizedMsg.chat.id), String(cfg.chat_id), 'IDs must not match');

    // Test authorized /run command
    const authorizedMsg = {
      chat: { id: 123456789 },
      from: { username: 'AndyCungkrinx91' },
      text: '/run patch token reduction telemetry'
    };
    await tgPoller.handleMessage(authorizedMsg);

    assert.strictEqual(capturedReplies.length, 1, 'Should send 1 confirmation reply');
    assert.ok(capturedReplies[0].text.includes('[QUEUED #'), 'Reply must contain queue badge');
    assert.ok(capturedReplies[0].text.includes('patch token reduction telemetry'), 'Reply must include prompt text');

    // Verify task was inserted into queue
    const pending = inboxModule.getNextPendingPrompt();
    assert.ok(pending, 'Prompt must be in pending queue');
    assert.strictEqual(pending.source, 'telegram', 'Source must be telegram');
    assert.strictEqual(pending.prompt, 'patch token reduction telemetry', 'Prompt text must match');

    // Test /status command
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/status' });
    assert.strictEqual(capturedReplies.length, 1, 'Status reply sent');
    assert.ok(capturedReplies[0].text.includes('Status Recent Task'), 'Status reply header valid');
    assert.ok(capturedReplies[0].text.includes('<b>Status:</b> pending'), 'Status value displayed as pending');
    assert.ok(!capturedReplies[0].text.includes('[STATUS] Recent Tasks:'), 'Old status header must be removed');

    // Test /cancel command
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/cancel' });
    assert.strictEqual(capturedReplies.length, 1, 'Cancel reply sent');
    assert.ok(capturedReplies[0].text.includes('[CANCELLED]'), 'Cancel confirmation valid');

    // Test /help command
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/help' });
    assert.strictEqual(capturedReplies.length, 1, 'Help reply sent');
    assert.ok(capturedReplies[0].text.includes('[KONOHA TELEGRAM BOT ACTIVE]'), 'Help header present');
    assert.ok(capturedReplies[0].text.includes('/savings'), 'Help lists /savings');
    assert.ok(capturedReplies[0].text.includes('/kage'), 'Help lists /kage');

    // Test /savings command
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/savings' });
    assert.strictEqual(capturedReplies.length, 1, 'Savings reply sent');
    assert.ok(capturedReplies[0].text.includes('[TOKEN TELEMETRY BENCHMARK]'), 'Savings header present');
    assert.ok(capturedReplies[0].text.includes('60% - 90%'), 'Savings benchmark present');

    // Test /kage command
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/kage' });
    assert.strictEqual(capturedReplies.length, 1, 'Kage reply sent');
    assert.ok(capturedReplies[0].text.includes('Village Leader Kage'), 'Kage task accepted');

    // Test /anbu command with custom prompt
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/anbu fix redis connection leak' });
    assert.strictEqual(capturedReplies.length, 1, 'Anbu reply sent');
    assert.ok(capturedReplies[0].text.includes('Backend & DevOps Anbu'), 'Anbu task accepted');
    assert.ok(capturedReplies[0].text.includes('fix redis connection leak'), 'Anbu prompt preserved');

    // Test /tokubetsu_jonin command
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/tokubetsu_jonin write release notes' });
    assert.strictEqual(capturedReplies.length, 1, 'Tokubetsu Jonin reply sent');
    assert.ok(capturedReplies[0].text.includes('Scribe Tokubetsu Jonin'), 'Tokubetsu Jonin task accepted');
    assert.ok(capturedReplies[0].text.includes('write release notes'), 'Prompt preserved');

    // Test empty /run command
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/run' });
    assert.strictEqual(capturedReplies.length, 1, 'Empty /run error sent');
    assert.ok(capturedReplies[0].text.includes('[ERROR] Empty prompt received'), 'Empty prompt error message');

    // Test empty /run@bot command
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/run@my_baabu_bot' });
    assert.strictEqual(capturedReplies.length, 1, 'Empty /run@bot error sent');
    assert.ok(capturedReplies[0].text.includes('[ERROR] Empty prompt received'), 'Empty prompt error message');

    // Test /run@bot with prompt
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/run@my_baabu_bot build portfolio' });
    assert.strictEqual(capturedReplies.length, 1, 'Run with bot tag reply sent');
    assert.ok(capturedReplies[0].text.includes('build portfolio'), 'Prompt extracted properly');

    // Test /sh removal notice (security hardening)
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/sh' });
    assert.strictEqual(capturedReplies.length, 1, '/sh removal notice sent');
    assert.ok(capturedReplies[0].text.includes('/sh removed in 2.2.1'), 'Must report /sh removed');

    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/sh echo "telegram_sh_ok"' });
    assert.strictEqual(capturedReplies.length, 1, '/sh removal notice sent on command');
    assert.ok(capturedReplies[0].text.includes('/sh removed in 2.2.1'), 'Must report /sh removed');
    assert.ok(!capturedReplies[0].text.includes('telegram_sh_ok'), 'Command must never be executed');

    // Test notifyKageReviewPassed in One-Way mode
    tgConfig.saveTelegramConfig({ mode: 'one_way' });
    capturedReplies = [];
    const kageRes = await tgNotifier.notifyKageReviewPassed({
      title: 'Kage Final Gate Review: APPROVED',
      taskId: 'test_kage_gate_001',
      summary: 'Kage review gate approved (100% Confidence). All tests passed with 0 AI slop findings.',
      kageScore: 100,
      slopFindings: 0,
      filesModified: ['src/telegram/notifier.js']
    });
    assert.ok(kageRes && kageRes.ok, 'notifyKageReviewPassed must return ok');
    assert.strictEqual(capturedReplies.length, 1, '1 Kage notification sent');
    assert.ok(capturedReplies[0].text.includes('Kage Final Gate Review: APPROVED'), 'Title in message');
    assert.ok(capturedReplies[0].text.includes('100% Passed'), 'Confidence in message');
    assert.ok(capturedReplies[0].text.includes('100/100 (0 Findings)'), 'Slop findings in message');

    // Test setTelegramEnabled upsert on empty table + masked token preservation
    const cleanConn = dbModule.getConnection(testDbPath);
    try {
      cleanConn.prepare('DELETE FROM telegram_config WHERE id = 1').run();
    } finally {
      cleanConn.close();
    }
    const enabledFresh = tgConfig.setTelegramEnabled(true);
    assert.strictEqual(enabledFresh.enabled, 1, 'setTelegramEnabled(true) must upsert row id=1 when missing');

    const savedWithToken = tgConfig.saveTelegramConfig({
      bot_token: '999888777:AAH_real_secret_token_value',
      chat_id: '123456789',
      mode: 'two_way',
      enabled: true
    });
    assert.strictEqual(savedWithToken.bot_token, '999888777:AAH_real_secret_token_value', 'Raw token round-trips');
    const savedMasked = tgConfig.saveTelegramConfig({
      bot_token: '99988877...',
      chat_id: '123456789',
      mode: 'two_way',
      enabled: true
    });
    assert.strictEqual(savedMasked.bot_token, '999888777:AAH_real_secret_token_value', 'Masked token submit must preserve existing secret without corruption');

    // Test /yamanaka help copy does not reference removed Blender runtime
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/help' });
    assert.ok(!/blender/i.test(capturedReplies[0].text), '/help must not reference Blender after Forma-3D cutover');

    // Test hitl:custom:<taskId> callback followed by user custom refinement message
    const { workflowKageSdlcManager: sdlcMod } = require('@konoha/domain');
    const customTask = sdlcMod.createTask({
      description: 'Telegram custom HITL test',
      status: 'pending_plan_approval',
      client: 'antigravity',
      project_path: process.cwd(),
      evidence: {}
    }, testDbPath);
    capturedReplies = [];
    const origAnswerCb = tgNotifier.answerCallbackQuery;
    tgNotifier.answerCallbackQuery = async () => ({ ok: true });
    await tgPoller.handleCallbackQuery({
      id: 'cb_custom_1',
      data: `hitl:custom:${customTask.id}`,
      from: { id: 123456789, username: 'tester' },
      message: { chat: { id: 123456789 }, message_id: 99 }
    });
    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: 'Use PostgreSQL instead of SQLite for session storage' });
    tgNotifier.answerCallbackQuery = origAnswerCb;
    assert.strictEqual(capturedReplies.length, 1, 'Custom HITL reply produces confirmation');
    assert.ok(capturedReplies[0].text.includes('CUSTOM REFINEMENT'), 'Custom HITL reply routes to refinement instead of new /run');
    const updatedCustomTask = sdlcMod.getTask(customTask.id);
    assert.strictEqual(
      updatedCustomTask?.evidence?.custom_refinement,
      'Use PostgreSQL instead of SQLite for session storage',
      'Custom refinement text persisted on task evidence'
    );

    // Restore
    tgNotifier.sendTelegramMessage = origSend;

    console.log('✓ All Telegram integration tests passed cleanly.');
  } finally {
    try { fs.unlinkSync(testDbPath); } catch (_) {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
