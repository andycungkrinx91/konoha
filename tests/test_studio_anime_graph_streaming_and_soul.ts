#!/usr/bin/env node
'use strict';

/**
 * Verifies:
 *  1. Removal of `antislop-code` exclusively from Yamanaka souls, templates, seeds,
 *     and pre-seeded SQLite `soul_archetypes` + `agents` rows while preserving
 *     `antislop-code` for other implementation/review archetypes.
 *  2. Default `stream: true` and `onProgress` forwarding across `shouldTargetUseStream`,
 *     `synthesize2DScenesWithLlm`, `generateObjectBrief`, `critiqueRender` (multimodal +
 *     text-only fallback), and `vision_spec` (`generateSceneSpecFromImage`,
 *     `generateSceneSpecFromPrompt`, `critiqueAndRepairSpec`).
 *  3. Production LangGraph `buildAnimeStoryGraph` wiring inside `yamanaka_studio_controller`
 *     emitting `graph_stage`, `render_progress`, `job_completed`, checkpoints, and verbatim
 *     `job_failed` errors.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const QA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-anime-graph-streaming-'));
const TEST_HOME = path.join(QA_ROOT, 'home');
fs.mkdirSync(path.join(TEST_HOME, '.konoha'), { recursive: true });
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
process.env.KONOHA_HOME = path.join(TEST_HOME, '.konoha');
process.env.KONOHA_DB_PATH = path.join(QA_ROOT, 'test.db');
process.env.KONOHA_3D_OUTPUT_DIR = path.join(QA_ROOT, '3d-output');
process.env.KONOHA_BLENDER_DISABLED = '1';

require('./helpers/isolate_db.ts');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const ROOT = path.resolve(__dirname, '..');
const { getConnection, setupSchema, closeConnection } = require(path.join(ROOT, 'dist', 'src', 'db'));
const { closeInboxConnection } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'queue', 'inbox'));
const { closeConnection: closeCodeIntelConnection } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'code_intel', 'store'));
const { YAMANAKA_STORY_SOULS } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'souls'));
const { YAMANAKA_VIDEO_SOULS } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'five_role_film', 'souls'));
const { SOUL_ARCHETYPE_SEED, seedSoulArchetypes } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'soul_seeds'));
const { seedAgents } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'migrate_helpers'));
const personaMemory = require(path.join(ROOT, 'packages', 'domain', 'dist', 'persona_memory_soul'));
const { sendChatMessage } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'model_router'));
const { synthesize2DScenesWithLlm } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'llm_2d_art_synthesizer'));
const { generateObjectBrief, critiqueRender } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'spec_brief'));
const {
  generateSceneSpecFromImage,
  generateSceneSpecFromPrompt,
  critiqueAndRepairSpec
} = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'vision_spec'));
const { createYamanakaStudioController } = require(path.join(ROOT, 'dist', 'src', 'web', 'controllers', 'yamanaka_studio_controller'));

const FETCH_BLOCKED_PORTS = new Set([
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080
]);

async function listenOnFetchablePort(server: ReturnType<typeof http.createServer>): Promise<number> {
  for (let i = 0; i < 10; i++) {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (addr && typeof addr === 'object' && !FETCH_BLOCKED_PORTS.has(addr.port)) {
      return addr.port;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  throw new Error('Could not bind loopback HTTP port outside fetch blocklist');
}

function writeSseChunks(res: ReturnType<typeof http.createServer> extends never ? never : any, text: string): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  });
  const mid = Math.max(1, Math.floor(text.length / 2));
  const parts = [text.slice(0, mid), text.slice(mid)].filter(Boolean);
  for (const part of parts) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
  }
  res.write('data: {"usage":{"prompt_tokens":15,"completion_tokens":20,"total_tokens":35}}\n\n');
  res.write('data: [DONE]\n\n');
  res.end();
}

function writePngFixture(filePath: string): void {
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  fs.writeFileSync(filePath, Buffer.from(b64, 'base64'));
}

async function testYamanakaSoulAndDbMigration(): Promise<void> {
  for (const [id, soul] of Object.entries(YAMANAKA_STORY_SOULS as Record<string, { antislop_skills: string[] }>)) {
    assert.strictEqual(soul.antislop_skills.includes('antislop-code'), false, `AnimeStory soul ${id} must exclude antislop-code`);
  }
  assert.ok((YAMANAKA_STORY_SOULS as any).yamanaka.antislop_skills.includes('antislop-human'), 'AnimeStory yamanaka keeps antislop-human');

  for (const [id, soul] of Object.entries(YAMANAKA_VIDEO_SOULS as Record<string, { antislop_skills: string[] }>)) {
    assert.strictEqual(soul.antislop_skills.includes('antislop-code'), false, `FiveRoleFilm soul ${id} must exclude antislop-code`);
  }
  assert.ok((YAMANAKA_VIDEO_SOULS as any).yamanaka.antislop_skills.includes('antislop-human'), 'FiveRoleFilm yamanaka keeps antislop-human');

  const yamanakaSeed = SOUL_ARCHETYPE_SEED.find((r: { agent_name: string }) => r.agent_name === 'yamanaka');
  assert.ok(yamanakaSeed && !yamanakaSeed.antislop_skills.includes('antislop-code'), 'Seed must exclude antislop-code from yamanaka');
  assert.ok(yamanakaSeed && yamanakaSeed.role.includes('2D') && yamanakaSeed.role.includes('3D'), 'Yamanaka seed must cover both 2D and 3D');
  const akatsukiSeed = SOUL_ARCHETYPE_SEED.find((r: { agent_name: string }) => r.agent_name === 'akatsuki');
  assert.ok(akatsukiSeed && !akatsukiSeed.antislop_skills.includes('antislop-code') && !akatsukiSeed.antislop_skills.includes('antislop-human'), 'Seed must exclude antislop-code and antislop-human from akatsuki');
  for (const keepArch of ['genin', 'chunin', 'jonin', 'anbu', 'kage', 'tokubetsu-jonin']) {
    const row = SOUL_ARCHETYPE_SEED.find((r: { agent_name: string }) => r.agent_name === keepArch);
    assert.ok(row && row.antislop_skills.includes('antislop-code'), `Seed must preserve antislop-code for ${keepArch}`);
  }

  // Seed schema, agents, and soul archetypes, then inject legacy yamanaka & akatsuki antislop rows
  const conn = getConnection(null, false);
  try {
    setupSchema(conn);
    seedAgents(conn, () => {});
    seedSoulArchetypes(conn);
    conn.prepare("UPDATE soul_archetypes SET antislop_skills = ? WHERE agent_name = 'yamanaka'")
      .run(JSON.stringify(['antislop', 'antislop-code', 'antislop-human']));
    conn.prepare("UPDATE agents SET skills = ? WHERE name = 'yamanaka'")
      .run(JSON.stringify(['yamanaka-skill', 'antislop', 'antislop-human', 'antislop-code']));
    conn.prepare("UPDATE soul_archetypes SET antislop_skills = ? WHERE agent_name = 'akatsuki'")
      .run(JSON.stringify(['antislop', 'antislop-code', 'antislop-human']));
    conn.prepare("UPDATE agents SET skills = ? WHERE name = 'akatsuki'")
      .run(JSON.stringify(['akatsuki-skill', 'i-have-adhd', 'antislop', 'antislop-human', 'antislop-code']));

    const yamanakaSoul = personaMemory.getSoul({ agentName: 'yamanaka', projectPath: ROOT });
    assert.strictEqual(yamanakaSoul.source, 'sqlite');
    assert.deepStrictEqual(yamanakaSoul.archetype.antislop_skills, ['antislop', 'antislop-human']);

    const migratedRow = conn.prepare("SELECT antislop_skills FROM soul_archetypes WHERE agent_name = 'yamanaka'").get();
    assert.deepStrictEqual(JSON.parse(migratedRow.antislop_skills), ['antislop', 'antislop-human']);
    const migratedAgentRow = conn.prepare("SELECT skills FROM agents WHERE name = 'yamanaka'").get();
    assert.strictEqual(JSON.parse(migratedAgentRow.skills).includes('antislop-code'), false);

    const akatsukiMigratedSoul = conn.prepare("SELECT antislop_skills FROM soul_archetypes WHERE agent_name = 'akatsuki'").get();
    assert.deepStrictEqual(JSON.parse(akatsukiMigratedSoul.antislop_skills), ['antislop']);
    const akatsukiMigratedAgent = conn.prepare("SELECT skills FROM agents WHERE name = 'akatsuki'").get();
    assert.strictEqual(JSON.parse(akatsukiMigratedAgent.skills).includes('antislop-code'), false);
    assert.strictEqual(JSON.parse(akatsukiMigratedAgent.skills).includes('antislop-human'), false);

    for (const keepArch of ['jonin', 'anbu']) {
      const otherRow = conn.prepare('SELECT antislop_skills, soul_version, fundamentals, output_contract FROM soul_archetypes WHERE agent_name = ?').get(keepArch);
      assert.ok(JSON.parse(otherRow.antislop_skills).includes('antislop-code'), `${keepArch} DB row must retain antislop-code`);
      assert.strictEqual(otherRow.soul_version, 3, `${keepArch} DB row must be at soul_version 3`);
      assert.ok(JSON.parse(otherRow.fundamentals).length >= 3, `${keepArch} DB row must have fundamentals`);
      assert.ok(String(otherRow.output_contract).includes('PASS|FAIL|BLOCKED|PARTIAL'), `${keepArch} DB row must have output_contract`);
    }

    // Simulate legacy v1 row (soul_version=1, empty fundamentals/output_contract) and verify auto-upgrade on getSoul
    conn.prepare("UPDATE soul_archetypes SET soul_version = 1, fundamentals = '[]', output_contract = '' WHERE agent_name = 'kage'").run();
    const upgradedKage = personaMemory.getSoul({ agentName: 'kage', projectPath: ROOT });
    assert.strictEqual(upgradedKage.archetype.soul_version, 3, 'stale v1 kage row must auto-migrate to soul_version=3');
    assert.ok(upgradedKage.archetype.fundamentals.includes('Invariants before features'), 'migrated kage row must carry v2 fundamentals');
    assert.ok(upgradedKage.behavior_directive.includes('- Reasoning: '), 'migrated kage directive must render structured headers');
  } finally {
    try { closeConnection(); } catch (_) {
      try { conn.close(); } catch (_) { /* best-effort */ }
    }
  }
  console.log('  ✓ Yamanaka-only antislop-code removal and SQLite v2 soul migration verified.');
}

async function testYamanakaStreamingDefaultsAndCallers(): Promise<void> {
  const calls: Array<{ body: Record<string, any>; hasImage: boolean }> = [];
  let rejectMultimodal = false;

  const mock3dSpec = {
    name: 'TestLantern',
    archetype: 'object',
    nodes: [
      {
        name: 'lantern_core',
        geometry: { type: 'cylinder', params: { radiusTop: 0.25, radiusBottom: 0.25, height: 0.6, radialSegments: 24 } },
        material: { type: 'physical', color: '#d97706', roughness: 0.4 },
        transform: { position: [0, 0.3, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      }
    ]
  };
  const mockBrief = {
    components: [{ name: 'lantern_core', description: 'Body', relative_bbox: { w: 0.5, h: 0.6, d: 0.5 }, material: 'amber_glass', color: '#d97706' }],
    real_world_dimensions_m: { width_m: 0.5, height_m: 0.6, depth_m: 0.5 },
    proportions: { height_to_width_ratio: 1.2, notes: 'Compact stone and glass lantern' },
    materials: ['amber_glass'],
    label_text: []
  };
  const mockCritique = { score: 91, issues: [], summary: 'Balanced proportions and grounding' };
  const mock2dArt = {
    scenes: [
      {
        shotId: 'shot_1',
        name: 'Courtyard_Open',
        caption: 'Shinobi duo stands beneath glowing lantern light',
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><defs><linearGradient id="sky1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e293b"/></linearGradient></defs><g id="layer-bg"><rect width="640" height="360" fill="url(#sky1)"/><path d="M0,250 Q160,210 320,248 T640,235 L640,360 L0,360 Z" fill="#1e293b"/></g><g id="layer-hero"><path d="M235,140 Q255,105 280,138 L290,152 Q265,148 235,152 Z" fill="#0f172a" stroke="#1a1a2e" stroke-width="2"/><path d="M242,150 Q260,185 278,150 Q276,132 244,132 Z" fill="#fde6d2" stroke="#1a1a2e" stroke-width="2"/><path d="M228,186 Q260,174 292,186 L300,266 Q260,276 220,266 Z" fill="#ea580c" stroke="#1a1a2e" stroke-width="2"/><path d="M250,154 Q256,158 262,154" stroke="#1a1a2e" fill="none"/><ellipse cx="252" cy="144" rx="4" ry="3" fill="#fff"/><ellipse cx="268" cy="144" rx="4" ry="3" fill="#fff"/><circle cx="252" cy="144" r="1.8" fill="#1d4ed8"/><circle cx="268" cy="144" r="1.8" fill="#1d4ed8"/></g></svg>'
      },
      {
        shotId: 'shot_2',
        name: 'Courtyard_Clash',
        caption: 'Rival leaps forward with cel-shaded coat swirling',
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><defs><linearGradient id="sky2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1e1b4b"/><stop offset="100%" stop-color="#7c2d12"/></linearGradient></defs><g id="layer-bg"><rect width="640" height="360" fill="url(#sky2)"/><path d="M0,265 C180,225 420,270 640,240 L640,360 L0,360 Z" fill="#0f172a"/></g><g id="layer-hero"><path d="M350,120 Q382,92 406,125 L414,142 Q382,135 350,142 Z" fill="#1e293b" stroke="#0f172a" stroke-width="2"/><path d="M358,140 Q380,178 402,140 Q398,122 362,122 Z" fill="#f7d5b8" stroke="#0f172a" stroke-width="2"/><path d="M342,176 Q380,164 418,176 L430,268 Q380,278 332,268 Z" fill="#2563eb" stroke="#0f172a" stroke-width="2"/><path d="M330,192 Q305,222 292,246" stroke="#0f172a" stroke-width="4" fill="none"/><ellipse cx="371" cy="136" rx="4" ry="3" fill="#fff"/><ellipse cx="389" cy="136" rx="4" ry="3" fill="#fff"/><circle cx="371" cy="136" r="1.8" fill="#ef4444"/><circle cx="389" cy="136" r="1.8" fill="#ef4444"/></g></svg>'
      }
    ]
  };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(raw || '{}');
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const hasImage = messages.some((m: any) => Array.isArray(m.content) && m.content.some((p: any) => p?.type === 'image_url'));
      calls.push({ body: parsed, hasImage });

      if (parsed.stream === false) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'non-stream-ok' } }] }));
        return;
      }

      if (rejectMultimodal && hasImage) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Model is text-only; image_url is not supported' } }));
        return;
      }

      const serialized = JSON.stringify(messages);
      if (serialized.includes('2D art synthesizer') || serialized.includes('Shot 1') || serialized.includes('SVG')) {
        writeSseChunks(res, JSON.stringify(mock2dArt));
      } else if (serialized.includes('Decompose the subject')) {
        writeSseChunks(res, JSON.stringify(mockBrief));
      } else if (serialized.includes('Compare the multi-view render grid') || serialized.includes('text-only structural critique')) {
        writeSseChunks(res, JSON.stringify(mockCritique));
      } else if (serialized.includes('Konoha 3D DSL') || serialized.includes('Examine this reference image') || serialized.includes('TestLantern')) {
        writeSseChunks(res, JSON.stringify(mock3dSpec));
      } else {
        writeSseChunks(res, 'Streamed default response');
      }
    });
  });

  const port = await listenOnFetchablePort(server);
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const target = { kind: 'openai', group: 'openai', source: 'openai', baseUrl, target_url: baseUrl, apiKey: 'test-key', model: 'gpt-4o' };
  const targetResolver = () => [target];

  const pngPath = path.join(QA_ROOT, 'ref_grid.png');
  writePngFixture(pngPath);

  try {
    // Default streaming on non-9router target and explicit opt-out
    const directProgress: unknown[] = [];
    const autoStreamRes = await sendChatMessage(target, { userText: 'Ping default stream', onProgress: (p: unknown) => directProgress.push(p) });
    assert.strictEqual(autoStreamRes.text, 'Streamed default response');
    assert.strictEqual(calls.at(-1)?.body.stream, true, 'Non-9router target must default stream: true');
    assert.ok(directProgress.length >= 1, 'Direct call must emit streamed progress events');

    await sendChatMessage(target, { userText: 'Ping auto stream without handler' });
    assert.strictEqual(calls.at(-1)?.body.stream, true, 'Non-9router target without explicit stream option must still set stream: true');

    const optOutRes = await sendChatMessage(target, { userText: 'Ping opt-out', stream: false });
    assert.strictEqual(optOutRes.text, 'non-stream-ok');
    assert.strictEqual(calls.at(-1)?.body.stream, false, 'Explicit stream: false must disable streaming');

    // Streamed 2D scene synthesis
    const artProgress: unknown[] = [];
    const artRes = await synthesize2DScenesWithLlm({
      prompt: 'Ninja courtyard clash',
      shots: [{ id: 'shot_1', name: 'Open' }, { id: 'shot_2', name: 'Duel' }],
      targetResolver,
      onProgress: (p: unknown) => artProgress.push(p)
    });
    assert.strictEqual(artRes.ok, true, '2D art synthesizer must parse streamed scenes');
    assert.strictEqual(calls.at(-1)?.body.stream, true, 'synthesize2DScenesWithLlm must send stream: true');
    assert.ok(artProgress.length >= 1, 'synthesize2DScenesWithLlm must forward streamed onProgress chunks');

    // Streamed 3D brief and render critique (multimodal + text-only fallback)
    const briefProgress: unknown[] = [];
    const briefRes = await generateObjectBrief('Stone garden lantern', {
      targetResolver,
      onProgress: (p: unknown) => briefProgress.push(p)
    });
    assert.ok(briefRes.brief && briefRes.brief.components.length >= 1, 'generateObjectBrief must parse streamed brief');
    assert.strictEqual(calls.at(-1)?.body.stream, true, 'generateObjectBrief must send stream: true');
    assert.ok(briefProgress.length >= 1, 'generateObjectBrief must forward onProgress chunks');

    const critiqueMmProgress: unknown[] = [];
    const critiqueMmRes = await critiqueRender({
      gridPath: pngPath,
      prompt: 'Stone garden lantern',
      targetResolver,
      onProgress: (p: unknown) => critiqueMmProgress.push(p)
    });
    assert.strictEqual(critiqueMmRes.critique?.score, 91);
    assert.strictEqual(calls.at(-1)?.hasImage, true);
    assert.strictEqual(calls.at(-1)?.body.stream, true, 'critiqueRender multimodal must send stream: true');
    assert.ok(critiqueMmProgress.length >= 1);

    rejectMultimodal = true;
    const critiqueTextProgress: unknown[] = [];
    const critiqueTextRes = await critiqueRender({
      gridPath: pngPath,
      prompt: 'Stone garden lantern',
      targetResolver,
      onProgress: (p: unknown) => critiqueTextProgress.push(p)
    });
    rejectMultimodal = false;
    assert.strictEqual(critiqueTextRes.critique?.score, 91);
    assert.strictEqual(calls.at(-1)?.hasImage, false);
    assert.strictEqual(calls.at(-1)?.body.stream, true, 'critiqueRender text-only fallback must send stream: true');
    assert.ok(critiqueTextProgress.length >= 1);

    // Streamed vision_spec image/prompt synthesis and DSL critique
    const visProgress: unknown[] = [];
    await generateSceneSpecFromImage({ image_path: pngPath, prompt: 'Stone lantern', targetResolver, onProgress: (p: unknown) => visProgress.push(p) });
    assert.strictEqual(calls.at(-1)?.body.stream, true, 'generateSceneSpecFromImage must send stream: true');
    assert.ok(visProgress.length >= 1);

    const promptProgress: unknown[] = [];
    await generateSceneSpecFromPrompt('Stone lantern', { targetResolver, onProgress: (p: unknown) => promptProgress.push(p) });
    assert.strictEqual(calls.at(-1)?.body.stream, true, 'generateSceneSpecFromPrompt must send stream: true');
    assert.ok(promptProgress.length >= 1);

    rejectMultimodal = true;
    const dslCritProgress: unknown[] = [];
    const dslCritRes = await critiqueAndRepairSpec({
      dslScript: JSON.stringify(mock3dSpec),
      preview_png_path: pngPath,
      targetResolver,
      onProgress: (p: unknown) => dslCritProgress.push(p)
    });
    rejectMultimodal = false;
    assert.strictEqual(dslCritRes.applied, true);
    assert.strictEqual(calls.at(-1)?.body.stream, true, 'critiqueAndRepairSpec must send stream: true');
    assert.ok(dslCritProgress.length >= 1);

    console.log('  ✓ Streaming default and all Yamanaka stream:true/onProgress callers verified.');
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function requestJson(base: { host: string; port: number }, pathname: string, method = 'GET', body: unknown = null) {
  return new Promise<{ status: number; json: any }>((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const req = http.request(
      {
        host: base.host,
        port: base.port,
        path: pathname,
        method,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode || 0, json: JSON.parse(text || '{}') });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function requestRaw(base: { host: string; port: number }, pathname: string, method = 'GET', body: unknown = null, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; buffer: Buffer; json: any }>((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const req = http.request(
      {
        host: base.host,
        port: base.port,
        path: pathname,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          let json: any = null;
          try { json = JSON.parse(buffer.toString('utf8')); } catch { json = null; }
          resolve({ status: res.statusCode || 0, headers: res.headers as Record<string, unknown>, buffer, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function readSseEvents(base: { host: string; port: number }, pathname: string): Promise<Array<Record<string, any>>> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: base.host, port: base.port, path: pathname, method: 'GET' }, (res) => {
      const events: Array<Record<string, any>> = [];
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const ev = JSON.parse(line.slice(6));
          events.push(ev);
          if (ev.event === 'job_completed' || ev.event === 'job_failed') {
            res.destroy();
            resolve(events);
            return;
          }
        }
      });
      res.on('end', () => resolve(events));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

async function testStudioControllerAnimeGraphWiring(): Promise<void> {
  const okCtrl = createYamanakaStudioController({
    renderRunner: async (spec: any, outDir: string, opts: any) => {
      opts.onProgress({ phase: 'compositing', frameIndex: 1, totalFrames: spec.totalFrames, percent: 60 });
      const videoPath = path.join(outDir, 'episode.mp4');
      fs.writeFileSync(videoPath, Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x00\x00isom', 'binary'));
      return {
        videoPath,
        frameCount: spec.totalFrames,
        contactFrames: [0, 1],
        compute: { effectiveMode: 'cpu', backend: 'CPU', encoder: 'libx264', autoFallbackApplied: false }
      };
    }
  });
  const failCtrl = createYamanakaStudioController({
    renderRunner: async () => {
      throw new Error('Simulated AnimeStory graph render crash');
    }
  });

  const wrap = (ctrl: any) => http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    ctrl.handleYamanakaStudioRoutes(req, res, {}, url, url.pathname, (req.method || 'GET').toUpperCase()).then((ok: boolean) => {
      if (!ok && !res.writableEnded) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      }
    }).catch((err: Error) => {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });

  const okSrv = wrap(okCtrl);
  const failSrv = wrap(failCtrl);
  const okPort = await listenOnFetchablePort(okSrv);
  const failPort = await listenOnFetchablePort(failSrv);
  const okBase = { host: '127.0.0.1', port: okPort };
  const failBase = { host: '127.0.0.1', port: failPort };

  try {
    const genOk = await requestJson(okBase, '/api/v1/yamanaka/anime/generate', 'POST', {
      prompt: 'Sakura lantern festival duel for 6 seconds',
      computeMode: 'cpu',
      width: 320,
      height: 180
    });
    assert.strictEqual(genOk.status, 202);
    const sseOk = await readSseEvents(okBase, genOk.json.stream_url);
    const stageEvents = sseOk.filter((e) => e.event === 'graph_stage').map((e) => e.stage);
    for (const expectedStage of [
      'yamanaka_intake',
      'chunin_reference_search',
      'inoichi_story_plan',
      'yamanaka_coordinate',
      'sai_audio_master',
      'sai_visual_render',
      'inojin_qa_review'
    ]) {
      assert.ok(stageEvents.includes(expectedStage), `Missing AnimeStory LangGraph SSE stage ${expectedStage}`);
    }
    const doneEv = sseOk.find((e) => e.event === 'job_completed');
    if (!doneEv) throw new Error('Studio anime workflow must emit job_completed');
    assert.strictEqual(doneEv.delivery_status, 'delivered_pending_human_signoff');
    assert.ok(Array.isArray(doneEv.workflow_stages) && doneEv.workflow_stages.includes('inojin_qa_review'));

    const checkpointPath = path.join(
      process.env.KONOHA_3D_OUTPUT_DIR!,
      'anime-studio',
      genOk.json.job_id,
      'graph_checkpoints',
      `${genOk.json.job_id}.json`
    );
    assert.ok(fs.existsSync(checkpointPath), 'LangGraph anime story checkpoint file must be persisted in jobDir');

    const genFail = await requestJson(failBase, '/api/v1/yamanaka/anime/generate', 'POST', {
      prompt: 'Failing AnimeStory graph test',
      computeMode: 'cpu'
    });
    assert.strictEqual(genFail.status, 202);
    const sseFail = await readSseEvents(failBase, genFail.json.stream_url);
    const failEv = sseFail.find((e) => e.event === 'job_failed');
    if (!failEv) throw new Error('Failing AnimeStory graph render must emit job_failed');
    assert.ok(/Simulated AnimeStory graph render crash/.test(String(failEv.error || '')), 'Failing AnimeStory graph render must emit verbatim job_failed error');

    console.log('  ✓ Production Studio AnimeStory LangGraph workflow, SSE stages, checkpoints, and error propagation verified.');
  } finally {
    okSrv.closeAllConnections?.();
    failSrv.closeAllConnections?.();
    await new Promise<void>((resolve) => okSrv.close(() => resolve()));
    await new Promise<void>((resolve) => failSrv.close(() => resolve()));
  }
}

async function testStudioControllerAnimeAudioAndDubbing(): Promise<void> {
  const audioQaDir = fs.mkdtempSync(path.join(QA_ROOT, 'audio-ctrl-'));
  const binDir = path.join(audioQaDir, 'bin');
  const fixtureWav = path.join(audioQaDir, 'cue_voice.wav');
  const sr = 44100;
  const frames = Math.round(sr * 0.2);
  const pcm = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i += 1) {
    const val = Math.round(Math.sin((Math.PI * 2 * 380 * i) / sr) * 0.25 * 32767);
    pcm.writeInt16LE(val, i * 4);
    pcm.writeInt16LE(val, i * 4 + 2);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0, 'ascii');
  hdr.writeUInt32LE(36 + pcm.length, 4);
  hdr.write('WAVE', 8, 'ascii');
  hdr.write('fmt ', 12, 'ascii');
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(2, 22);
  hdr.writeUInt32LE(sr, 24);
  hdr.writeUInt32LE(sr * 4, 28);
  hdr.writeUInt16LE(4, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36, 'ascii');
  hdr.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(fixtureWav, Buffer.concat([hdr, pcm]));

  const edgeBin = writeFakeCli(binDir, 'edge-tts', {
    nodeScript: `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
const idx = args.indexOf('--write-media');
if (idx === -1 || !args[idx + 1]) process.exit(2);
fs.copyFileSync(${JSON.stringify(fixtureWav)}, args[idx + 1]);
`
  });

  const audioCapture: { path: string | null } = { path: null };
  const ctrl = createYamanakaStudioController({
    audioDeps: {
      offline: false,
      edgeTtsBin: edgeBin,
      targetResolver: () => [{ kind: 'custom', target_url: 'http://127.0.0.1:9/v1', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-tr' }],
      chatSender: async (_t: unknown, args: { userText?: string }) => {
        const m = String(args?.userText || '').match(/\[[\s\S]*\]/);
        const cuesIn = m ? JSON.parse(m[0]) as Array<{ id: string }> : [];
        const translations: Record<string, string> = {};
        for (const c of cuesIn) translations[c.id] = `Terjemahan ${c.id}`;
        return { text: JSON.stringify({ translations }), content: '', reasoning: '', model_used: 'mock-tr', usage: null, raw: null };
      }
    },
    renderRunner: async (spec: any, outDir: string, opts: any) => {
      audioCapture.path = typeof opts.audioPath === 'string' ? opts.audioPath : null;
      opts.onProgress({ phase: 'compositing', frameIndex: 1, totalFrames: spec.totalFrames, percent: 80 });
      const videoPath = path.join(outDir, 'episode.mp4');
      fs.writeFileSync(videoPath, Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x00\x00isom', 'binary'));
      return {
        videoPath,
        frameCount: spec.totalFrames,
        contactFrames: [0],
        compute: { effectiveMode: 'cpu', backend: 'CPU', encoder: 'libx264', autoFallbackApplied: false }
      };
    }
  });

  const srv = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    ctrl.handleYamanakaStudioRoutes(req, res, {}, url, url.pathname, (req.method || 'GET').toUpperCase()).then((ok: boolean) => {
      if (!ok && !res.writableEnded) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      }
    }).catch((err: Error) => {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });
  const port = await listenOnFetchablePort(srv);
  const base = { host: '127.0.0.1', port };

  try {
    const capRes = await requestRaw(base, '/api/v1/yamanaka/capabilities');
    assert.strictEqual(capRes.status, 200);
    assert.deepStrictEqual(capRes.json.audio_languages, ['ja', 'en', 'id']);
    assert.deepStrictEqual(capRes.json.dub_languages, ['none', 'id', 'en', 'ja']);
    assert.deepStrictEqual(capRes.json.audio_engines, ['edge-tts', 'piper']);

    const genRes = await requestRaw(base, '/api/v1/yamanaka/anime/generate', 'POST', {
      prompt: 'Two siblings walk across a quiet bridge at dawn for 6 seconds',
      audioLanguage: 'en',
      dubLanguage: 'id',
      audioEngine: 'edge-tts',
      computeMode: 'cpu',
      width: 320,
      height: 180
    });
    assert.strictEqual(genRes.status, 202);
    const sse = await readSseEvents(base, genRes.json.stream_url);
    assert.ok(sse.some((e) => e.event === 'audio_cue_synthesized'), 'Must emit audio_cue_synthesized SSE');
    const mixEv = sse.find((e) => e.event === 'audio_mix_ready');
    const dubEv = sse.find((e) => e.event === 'audio_dub_ready');
    const doneEv = sse.find((e) => e.event === 'job_completed');
    if (!mixEv?.mix_url || !dubEv?.dub_audio_url || !doneEv?.audio_url || !doneEv?.dub_audio_url) {
      throw new Error('Missing audio SSE URLs on mix/dub/completed events');
    }
    if (!audioCapture.path || !audioCapture.path.endsWith('mix.wav') || !fs.existsSync(audioCapture.path)) {
      throw new Error(`Expected renderRunner to receive mix.wav audioPath, got ${String(audioCapture.path)}`);
    }

    const mixWav = await requestRaw(base, mixEv.mix_url);
    assert.strictEqual(mixWav.status, 200);
    assert.strictEqual(mixWav.headers['content-type'], 'audio/wav');
    assert.strictEqual(mixWav.buffer.subarray(0, 4).toString('ascii'), 'RIFF');

    const dubWav = await requestRaw(base, dubEv.dub_audio_url);
    assert.strictEqual(dubWav.status, 200);
    assert.strictEqual(dubWav.headers['content-type'], 'audio/wav');
    assert.strictEqual(dubWav.buffer.subarray(0, 4).toString('ascii'), 'RIFF');

    const dubRange = await requestRaw(base, dubEv.dub_audio_url, 'GET', null, { Range: 'bytes=0-11' });
    assert.strictEqual(dubRange.status, 206);
    assert.strictEqual(dubRange.buffer.length, 12);

    const badAudioPath = await requestRaw(base, '/api/v1/yamanaka/anime/..%2F..%2Fetc/audio');
    assert.strictEqual(badAudioPath.status, 400);

    console.log('  ✓ Studio audio_master SSE events, dubbed WAV generation, and confined /audio streaming verified.');
  } finally {
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

async function main(): Promise<void> {
  console.log('Running test_studio_anime_graph_streaming_and_soul...');
  try {
    await testYamanakaSoulAndDbMigration();
    await testYamanakaStreamingDefaultsAndCallers();
    await testStudioControllerAnimeGraphWiring();
    await testStudioControllerAnimeAudioAndDubbing();
    console.log('\n✔ test_studio_anime_graph_streaming_and_soul PASSED\n');
  } finally {
    for (const closeFn of [closeConnection, closeInboxConnection, closeCodeIntelConnection]) {
      try {
        closeFn();
      } catch (_) { /* best-effort DB handle release before temp cleanup */ }
    }
    tryRmSyncWithRetry(QA_ROOT, {
      recursive: true,
      force: true,
      maxRetries: 10,
      ignoreRetryablePlatforms: ['win32'],
      label: 'test_studio_anime_graph_streaming_and_soul'
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
