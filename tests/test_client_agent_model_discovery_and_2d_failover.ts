#!/usr/bin/env node
'use strict';

/**
 * Verifies Client Coding Agent discovery across Claude, Codex, Antigravity,
 * OpenCode, Command Code, Pi, and OMP, preservation in discoverAll3DModels()
 * when 9router is configured, /agents dropdown grouping, and 2D LLM synthesis
 * HTTP 404 prefix-skip failover past 4+ failing 9router targets.
 */

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { spawnSync }: typeof import('node:child_process') = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { getConnection, setupSchema } = require(path.join(ROOT, 'dist/src/db'));
const { SqliteDatabase } = require('@konoha/kernel');
const { discoverClientModels } = require(path.join(ROOT, 'dist/src/client_model_discovery'));
const modelRouter = require(path.join(ROOT, 'dist/src/mcp/three_asset/model_router'));
const { synthesize2DScenesWithLlm } = require(path.join(ROOT, 'dist/src/workflow/yamanaka/video_v4/llm_2d_art_synthesizer'));
const modelGuard = require(path.join(ROOT, 'apps/web/src/lib/features/studio3d/modelSelectionGuard.ts'));

function seedClientFixtureHome(routerUrl: string, adacodeUrl: string): string {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-client-2d-'));
  fs.mkdirSync(path.join(homeDir, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.commandcode'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.pi', 'agent'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.config', 'opencode'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.omp', 'agent'), { recursive: true });

  fs.writeFileSync(path.join(homeDir, '.claude.json'), '{}', 'utf8');
  fs.writeFileSync(
    path.join(homeDir, '.claude', 'settings.json'),
    JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: routerUrl,
        ANTHROPIC_AUTH_TOKEN: 'test-token',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'smd/deepseek-v4.1-flash-1017',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'smd/deepseek-v4.1-flash'
      },
      model: 'opus'
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(homeDir, '.codex', 'config.toml'), 'model = "gpt-4o-custom"\n', 'utf8');
  fs.writeFileSync(
    path.join(homeDir, '.gemini', 'antigravity-cli', 'settings.json'),
    JSON.stringify({ model: 'Gemini 4 Hydrogen (High)' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(homeDir, '.commandcode', 'config.json'),
    JSON.stringify({ provider: 'command-code', model: 'zai-org/GLM-5.3' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(homeDir, '.pi', 'agent', 'settings.json'),
    JSON.stringify({ modelThinkingLevels: { 'localllm-dattio/glm-5.3': 'minimal' } }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(homeDir, '.config', 'opencode', 'opencode.json'),
    JSON.stringify({
      provider: {
        adacode: {
          options: { baseURL: adacodeUrl, apiKey: 'test-adacode-key' },
          models: {
            'adacode-2.0-pro': { name: 'AdaCode 2.0 Pro' },
            'adacode-img': { name: 'AdaCode Image', imageOutput: true }
          }
        }
      }
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(homeDir, '.omp', 'agent', 'models.yml'),
    `providers:\n  9router:\n    baseUrl: ${routerUrl}\n    apiKey: test-router-key\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(homeDir, '.omp', 'agent', 'config.yml'),
    [
      'modelRoles:',
      '  default: 9router/nla/deepseek-v4.1-flash',
      '  tiny: 9router/nla/glm-5.3-flash:off',
      '  slow: 9router/ag/gemini-3.8-flash-high:high',
      '  web: web/parallel',
      '  image: openai/gpt-image-2'
    ].join('\n'),
    'utf8'
  );

  const ompDb = new SqliteDatabase(path.join(homeDir, '.omp', 'agent', 'models.db'));
  try {
    ompDb.exec('CREATE TABLE IF NOT EXISTS model_cache (models TEXT)');
    const cached = [
      { id: 'zai-org/GLM-5.3', name: 'GLM-5.3', provider: 'commandcode' },
      { id: 'unconfigured-factory-only', name: 'Unconfigured Factory', provider: 'factory-droid' },
      { id: 'ag/gemini-3.8-flash-low', name: 'Gemini 3.8 Low', provider: '9router' }
    ];
    ompDb.prepare('INSERT INTO model_cache (models) VALUES (?)').run(JSON.stringify(cached));
  } finally {
    ompDb.close();
  }
  return homeDir;
}

function startMockServer(handler: (body: Record<string, unknown>, res: import('node:http').ServerResponse) => void): Promise<{
  server: import('node:http').Server;
  baseUrl: string;
}> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch (_) {
          parsed = {};
        }
        handler(parsed, res);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/v1` });
    });
  });
}

async function run(): Promise<void> {
  console.log('Running test_client_agent_model_discovery_and_2d_failover...');

  const routerCalls: string[] = [];
  const adacodeCalls: string[] = [];

  const mockRouter = await startMockServer((body, res) => {
    const model = String(body.model || '');
    routerCalls.push(model);
    const prefix = model.split('/')[0] || 'unknown';
    const provLabel = prefix === 'ag' ? 'antigravity' : prefix;
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `No active credentials for provider: ${provLabel}`, code: 'model_not_found' } }));
  });

  const mockAdacode = await startMockServer((body, res) => {
    const model = String(body.model || '');
    adacodeCalls.push(model);
    const svg = '<svg viewBox="0 0 800 450" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="200" height="120" fill="#1e293b"/></svg>';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-test',
      model,
      choices: [{
        message: {
          content: JSON.stringify({
            scenes: [
              { shotId: 'shot_1', name: 'hero_view', caption: 'Hero', svg },
              { shotId: 'shot_2', name: 'detail_closeup', caption: 'Detail', svg }
            ]
          })
        }
      }]
    }));
  });

  const fixtureHome = seedClientFixtureHome(mockRouter.baseUrl, mockAdacode.baseUrl);
  const dbPath = path.join(fixtureHome, 'konoha_test.db');
  const prevDbEnv = process.env.KONOHA_DB_PATH;
  process.env.KONOHA_DB_PATH = dbPath;
  const conn = getConnection(dbPath);
  setupSchema(conn);

  try {
    // Direct coding agent discovery without OMP starvation or unconfigured cache bloat
    const clientModels = discoverClientModels(fixtureHome) as Array<Record<string, unknown>>;
    const byId = new Map(clientModels.map((m) => [String(m.id), m]));
    assert.strictEqual(byId.get('smd/deepseek-v4.1-flash-1017')?.source, 'client:claudecode');
    assert.strictEqual(byId.get('smd/deepseek-v4.1-flash')?.source, 'client:claudecode');
    assert.strictEqual(byId.has('opus'), false, 'Bare Claude alias opus must not duplicate resolved ANTHROPIC_DEFAULT_OPUS_MODEL');
    assert.strictEqual(byId.get('gpt-4o-custom')?.source, 'client:codex');
    assert.strictEqual(byId.get('Gemini 4 Hydrogen (High)')?.source, 'client:antigravity');
    assert.strictEqual(byId.get('zai-org/GLM-5.3')?.source, 'client:command-code', 'OMP cache must not swallow commandcode');
    assert.strictEqual(byId.get('localllm-dattio/glm-5.3')?.source, 'client:pi');
    assert.strictEqual(byId.get('adacode/adacode-2.0-pro')?.source, 'client:opencode');
    assert.strictEqual(byId.has('unconfigured-factory-only'), false, 'Unconfigured OMP factory-droid cache rows must be excluded');
    assert.strictEqual(byId.has('web/parallel'), false, 'Utility role web must be excluded');
    assert.strictEqual(byId.has('openai/gpt-image-2'), false, 'Utility role image must be excluded');
    console.log('  ✓ Client coding agent discovery covers Claude, Codex, Antigravity, OpenCode, Command Code, Pi without cache spam');

    // discoverAll3DModels() preserves Client Coding Agents even when 9router is configured
    const catalog = await modelRouter.discoverAll3DModels({ homeDir: fixtureHome, conn });
    const clientGroupIds = new Set((catalog.groups.client_agents || []).map((m: { id: string }) => m.id));
    for (const expectedId of [
      'smd/deepseek-v4.1-flash-1017',
      'smd/deepseek-v4.1-flash',
      'Gemini 4 Hydrogen (High)',
      'gpt-4o-custom',
      'adacode/adacode-2.0-pro',
      'zai-org/GLM-5.3',
      'localllm-dattio/glm-5.3'
    ]) {
      assert.ok(clientGroupIds.has(expectedId), `groups.client_agents must retain ${expectedId} when 9router is configured`);
    }
    assert.strictEqual(clientGroupIds.has('adacode/adacode-img'), false, 'Image-generation model must be excluded from text catalog');
    const targetList = modelRouter.resolveChatTargets({ homeDir: fixtureHome, conn }) as Array<{ model: string }>;
    assert.strictEqual(targetList.some((t) => /:off$/i.test(String(t.model))), false, 'Effort suffix :off must be stripped');
    console.log('  ✓ discoverAll3DModels preserves Client Coding Agents when 9router is configured');

    // UI helper, Agents.svelte, and controller dedupe check in isolated child HOME
    const grouped = modelGuard.partitionAgentBridgeModels([
      { id: 'smd/deepseek-v4.1-flash', model_name: 'smd/deepseek-v4.1-flash', bridge: 'claude', source: 'client:claudecode' },
      { id: 'ag/gemini-3.8-flash-high', bridge: '9router', source: '9router', owned_by: '9router' },
      { id: 'local-vllm-qwen', model_name: 'qwen', bridge: 'local-vllm', source: 'bridge' }
    ]);
    assert.strictEqual(grouped.clientAgentModels.length, 1);
    assert.strictEqual(grouped.nineRouterModels.length, 1);
    assert.strictEqual(grouped.otherModels.length, 1);
    const agentsSrc = fs.readFileSync(path.join(ROOT, 'apps/web/src/lib/features/agents/Agents.svelte'), 'utf8');
    assert.ok(agentsSrc.includes('<optgroup label="Client Coding Agents">'), 'Agents.svelte must render Client Coding Agents optgroup');

    const child = spawnSync(
      process.execPath,
      ['-e', `
        const assert = require('node:assert/strict');
        const { handleBridgesModels } = require(${JSON.stringify(path.join(ROOT, 'packages/adapters/dist/http/web/controllers/bridge_models_controller'))});
        const { listYamanaka2DModels } = require(${JSON.stringify(path.join(ROOT, 'packages/adapters/dist/http/web/controllers/yamanaka_source_images'))});
        (async () => {
          let payload = '';
          await handleBridgesModels({ writeHead() {}, end(b) { payload = String(b || ''); } }, '/api/v1/bridges/models');
          const res = JSON.parse(payload);
          const ids = res.models.map((m) => m.id);
          assert.strictEqual(new Set(ids).size, ids.length, 'handleBridgesModels must deduplicate ids');
          assert.ok(res.models.some((m) => m.source === 'client:command-code' && m.id === 'zai-org/GLM-5.3'));
          assert.ok(res.models.some((m) => m.source === 'client:claudecode' && m.id === 'smd/deepseek-v4.1-flash'));
          const y2d = await listYamanaka2DModels();
          assert.ok('nine_router' in y2d, 'listYamanaka2DModels must expose nine_router status');
          assert.ok(y2d.groups.client_agents.some((m) => m.id === 'zai-org/GLM-5.3'));
        })();
      `],
      { env: { ...process.env, HOME: fixtureHome, KONOHA_DB_PATH: dbPath }, encoding: 'utf8' }
    );
    assert.strictEqual(child.status, 0, `Isolated controller probe failed: ${child.stderr}`);
    console.log('  ✓ /api/v1/bridges/models, /api/v1/yamanaka/models, and /agents optgroup verified');

    // 2D LLM synthesis HTTP 404 prefix-skip failover past multiple failing 9router targets
    const res2d = await synthesize2DScenesWithLlm({
      prompt: 'futuristic neon ramen stall at midnight',
      preset: 'storyboard',
      shots: [{ id: 'shot_1', name: 'hero' }, { id: 'shot_2', name: 'detail' }],
      targetResolver: () => [
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'ag/gemini-3.8-flash-high' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'ag/gemini-3.8-flash-low' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'nla/deepseek-v4.1-flash' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'nla/glm-5.3-flash' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'SC/deepseek/deepseek-v4-1-flash' },
        { kind: '9router', target_url: mockRouter.baseUrl, baseUrl: mockRouter.baseUrl, apiKey: 'k', model: 'oc/jev-1.13-free' },
        { kind: 'adacode', target_url: mockAdacode.baseUrl, baseUrl: mockAdacode.baseUrl, apiKey: 'k', model: 'adacode/adacode-2.0-pro' }
      ]
    });
    assert.strictEqual(res2d.ok, true, `Expected 2D failover to succeed, got: ${JSON.stringify(res2d)}`);
    assert.strictEqual(res2d.modelUsed, 'adacode-2.0-pro');
    assert.strictEqual(res2d.scenes.length, 2);
    assert.deepStrictEqual(routerCalls, [
      'ag/gemini-3.8-flash-high',
      'nla/deepseek-v4.1-flash',
      'SC/deepseek/deepseek-v4-1-flash',
      'oc/jev-1.13-free'
    ], 'Duplicate ag/* and nla/* prefixes on 9router must be skipped after 404');
    assert.deepStrictEqual(adacodeCalls, ['adacode-2.0-pro']);
    console.log('  ✓ 2D LLM synthesis skipped dead prefixes after 404 and failed over to live fallback provider');
  } finally {
    conn.close();
    if (prevDbEnv === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbEnv;
    await new Promise<void>((r) => mockRouter.server.close(() => r()));
    await new Promise<void>((r) => mockAdacode.server.close(() => r()));
    fs.rmSync(fixtureHome, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('test_client_agent_model_discovery_and_2d_failover failed:', err);
  process.exit(1);
});
