'use strict';

/**
 * Merged Cluster 7 suite: Telegram subagent dispatch//help//doctor parity
 * and removal of legacy `/sh` & `/exec` commands plus XSS escaping in `/status`.
 */

const { isolateHome } = require('./helpers/isolate_home.ts');
const home = isolateHome();
const { assertSandbox } = require('./helpers/sandbox_guard.ts');
assertSandbox();

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const testDbPath = path.join(home.dir, 'konoha_test_tg_no_sh.db');
process.env.KONOHA_DB_PATH = testDbPath;

const dbModule = require('../dist/src/db');
const tgConn = dbModule.getConnection(testDbPath);
dbModule.setupSchema(tgConn);

const tgConfig = require('../dist/src/telegram/config');
const tgNotifier = require('../dist/src/telegram/notifier');
const tgPoller = require('../dist/src/telegram/poller');
const inboxModule = require('../dist/src/queue/inbox');

function testTelegramAgentParity(): void {
  console.log('\n=== 1. Telegram Subagent Dispatch & /help Parity ===');
  const candidatePath = fs.existsSync(path.join(ROOT, 'packages', 'adapters', 'src', 'telegram', 'poller.ts'))
    ? path.join(ROOT, 'packages', 'adapters', 'src', 'telegram', 'poller.ts')
    : path.join(ROOT, 'src', 'telegram', 'poller.ts');
  const src = fs.readFileSync(candidatePath, 'utf8');

  const routeMatch = src.match(/match\(\/\^\\\/\(([^)]+)\)/);
  if (!routeMatch) throw new Error('dispatch regex not found in poller source');
  const routeAgents = routeMatch[1].split('|').map((t: string) => t.replace('[-_]jonin', '-jonin').trim());

  const mapBlock = src.slice(src.indexOf('const AGENT_SUBCOMMANDS'), src.indexOf('function _buildDoctorText'));
  const mapAgents = [...mapBlock.matchAll(/^\s+'?([a-z][a-z-]*)'?: \{ name:/gm)].map((m) => m[1]);

  const helpBlock = src.slice(src.indexOf('Subagent Direct Dispatch'), src.indexOf('You can also send any plain'));
  const helpAgents = [...helpBlock.matchAll(/<b>\/([a-z_-]+) &lt;prompt/g)].map((m) => m[1].replace(/_/g, '-'));

  assert.ok(routeAgents.length >= 9, `parsed ${routeAgents.length} routed agents`);
  assert.deepStrictEqual(routeAgents.filter((a: string) => !mapAgents.includes(a)), [], 'missing AGENT_SUBCOMMANDS entries');
  assert.deepStrictEqual(mapAgents.filter((a: string) => !routeAgents.includes(a)), [], 'unreachable dispatch entries');
  assert.deepStrictEqual(routeAgents.filter((a: string) => !helpAgents.includes(a)), [], '/help omits routed agents');
  assert.ok(src.includes('package.json') && src.includes('version'), '/doctor must read package.json');
  assert.ok(src.includes('FROM skills'), '/doctor must count skills from DB');
  assert.ok(!/1,027/.test(src), '/doctor must not hardcode skill count');
  console.log(`  PASS ${routeAgents.length} Telegram routed agents & /help /doctor parity verified`);
}

async function testTelegramNoSh(): Promise<void> {
  console.log('\n=== 2. Telegram /sh & /exec Removal + /status HTML Escaping ===');
  const origSend = tgNotifier.sendTelegramMessage;
  let capturedReplies: Array<{ text: string; opts: unknown }> = [];

  try {
    tgConfig.saveTelegramConfig({
      bot_token: '123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ',
      chat_id: '123456789',
      mode: 'two_way',
      enabled: true
    });

    tgNotifier.sendTelegramMessage = async (text: string, opts: unknown) => {
      capturedReplies.push({ text, opts });
      return { ok: true };
    };

    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/sh ls -la' });
    assert.strictEqual(capturedReplies.length, 1);
    assert.ok(capturedReplies[0].text.includes('/sh removed in 2.2.1'));
    assert.ok(capturedReplies[0].text.includes('security hardening'));

    capturedReplies = [];
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/exec uname -a' });
    assert.strictEqual(capturedReplies.length, 1);
    assert.ok(capturedReplies[0].text.includes('/sh removed in 2.2.1'));

    capturedReplies = [];
    inboxModule.enqueuePrompt({
      id: 'task_xss_test',
      source: 'telegram',
      prompt: '<script>alert("xss")</script> & <b>test</b>',
      sender_info: 'test'
    });
    await tgPoller.handleMessage({ chat: { id: 123456789 }, text: '/status' });
    assert.strictEqual(capturedReplies.length, 1);
    const statusText = capturedReplies[0].text;
    assert.ok(!statusText.includes('<script>'), 'Unescaped <script> tag must not be in message');
    assert.ok(statusText.includes('&lt;script&gt;'), 'Script tag must be HTML-escaped');
    assert.ok(statusText.includes('&amp;'), 'Ampersand must be HTML-escaped');
    console.log('  PASS /sh & /exec blocked and /status HTML escaped');
  } finally {
    tgNotifier.sendTelegramMessage = origSend;
  }
}

async function run(): Promise<void> {
  console.log('Running test_telegram_surface merged suite...');
  try {
    testTelegramAgentParity();
    await testTelegramNoSh();
    console.log('\nAll test_telegram_surface assertions passed cleanly!');
  } finally {
    try {
      inboxModule.closeInboxConnection();
    } finally {
      try {
        dbModule.closePooledConnections?.(testDbPath);
      } finally {
        tgConn.close();
        home.cleanup();
      }
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
