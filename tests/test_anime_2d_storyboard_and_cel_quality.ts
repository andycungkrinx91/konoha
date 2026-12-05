#!/usr/bin/env node
'use strict';

/**
 * Verifies root-cause fixes for "Kakak Beradik" (and general non-ninja human
 * character prompts) in Yamanaka CPU 2D / AnimeStorySpec:
 * - Prompt routing resolves real human character cues (Kakak & Adik, siblings, boy and girl, warrior)
 *   instead of hardcoded 02_companion / "Take a moment before we begin." / product_shot defaults.
 * - Structural SVG quality guard rejects translucent bounding-box <rect> wrappers and
 *   primitive circle-on-trapezoid schematics, triggering refinement retries with stream: true.
 * - Controller storyboard/anime routes and Adapter-First anime_story LangGraph merge LLM
 *   storyboard characters, captions, camera angles, action beats, and dialogue into AnimeStorySpec.
 */

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-kakak-2d-'));
const TEST_HOME = path.join(TMP_ROOT, 'home');
fs.mkdirSync(path.join(TEST_HOME, '.konoha'), { recursive: true });
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
process.env.KONOHA_HOME = path.join(TEST_HOME, '.konoha');
process.env.KONOHA_DB_PATH = path.join(TMP_ROOT, 'test.db');
process.env.KONOHA_3D_OUTPUT_DIR = path.join(TMP_ROOT, '3d-output');

require('./helpers/isolate_db.ts');

const { closeConnection } = require(path.join(ROOT, 'dist', 'src', 'db'));
const { closeInboxConnection } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'queue', 'inbox'));
const { closeConnection: closeCodeIntelConnection } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'code_intel', 'store'));
const {
  applyLlmStoryboardToSpec,
  compilePromptToStorySpec,
  resolveEffectivePreset,
  resolveStageKind,
} = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'prompt_to_spec'));
const { validateAnimeStorySpec } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'story_schema'));
const {
  assessSvgArtQuality,
  build2DSystemPrompt,
  build2DUserPrompt,
  sanitizeGeneratedSvg,
  synthesize2DScenesWithLlm,
} = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'llm_2d_art_synthesizer'));
const { assessScenePromptAlignment } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'svg_quality_guard'));
const { recoverPartialJsonScenes } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'llm_2d_json_recovery'));
const { buildAnimeStoryGraph } = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'graph'));
const modelRouter = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'model_router'));
const clientChatMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'client_agent_chat'));
const { writeFakeCli } = require('./helpers/fake_cli.ts');
const { createYamanakaStudioController } = require(path.join(ROOT, 'packages', 'adapters', 'dist', 'http', 'web', 'controllers', 'yamanaka_studio_controller'));

function makeCelAnimeSceneSvg(accent: string, poseShift = 0): string {
  const xShift = poseShift * 14;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
    <defs>
      <linearGradient id="sky_${poseShift}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#38bdf8"/>
        <stop offset="100%" stop-color="#e0f2fe"/>
      </linearGradient>
      <linearGradient id="cloth_${poseShift}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${accent}"/>
        <stop offset="100%" stop-color="#1e293b"/>
      </linearGradient>
    </defs>
    <g id="layer-bg">
      <rect width="640" height="360" fill="url(#sky_${poseShift})"/>
      <circle cx="510" cy="82" r="38" fill="#fde68a"/>
      <path d="M0,248 Q160,218 340,242 T640,232 L640,360 L0,360 Z" fill="#65a30d"/>
    </g>
    <g id="layer-mid">
      <path d="M90,260 Q140,200 220,255 L260,360 L60,360 Z" fill="#15803d"/>
      <path d="M220,248 Q320,275 430,246 L490,360 L190,360 Z" fill="#d97706"/>
    </g>
    <g id="layer-hero">
      <path d="M${215 + xShift},112 Q${240 + xShift},72 ${272 + xShift},108 L${284 + xShift},128 Q${250 + xShift},118 ${215 + xShift},128 Z" fill="#1f2937" stroke="#1a1a2e" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M${222 + xShift},124 Q${248 + xShift},168 ${274 + xShift},124 Q${270 + xShift},102 ${226 + xShift},102 Z" fill="#fde6d2" stroke="#1a1a2e" stroke-width="2" stroke-linejoin="round"/>
      <path d="M${210 + xShift},162 Q${248 + xShift},148 ${286 + xShift},162 L${294 + xShift},254 Q${248 + xShift},266 ${204 + xShift},254 Z" fill="url(#cloth_${poseShift})" stroke="#1a1a2e" stroke-width="2.2" stroke-linejoin="round"/>
      <path d="M${236 + xShift},148 Q${248 + xShift},154 ${258 + xShift},148" fill="none" stroke="#1a1a2e" stroke-width="1.8"/>
      <ellipse cx="${238 + xShift}" cy="126" rx="5" ry="3.5" fill="#ffffff" stroke="#1a1a2e" stroke-width="1.4"/>
      <ellipse cx="${258 + xShift}" cy="126" rx="5" ry="3.5" fill="#ffffff" stroke="#1a1a2e" stroke-width="1.4"/>
      <circle cx="${238 + xShift}" cy="126" r="2.1" fill="#1d4ed8"/>
      <circle cx="${258 + xShift}" cy="126" r="2.1" fill="#1d4ed8"/>
      <path d="M${340 - xShift},142 Q${362 - xShift},110 ${386 - xShift},142 Q${378 - xShift},132 ${340 - xShift},146 Z" fill="#334155" stroke="#1a1a2e" stroke-width="2"/>
      <path d="M${346 - xShift},148 Q${364 - xShift},184 ${382 - xShift},148 Q${380 - xShift},130 ${348 - xShift},130 Z" fill="#fde6d2" stroke="#1a1a2e" stroke-width="1.8"/>
      <path d="M${336 - xShift},182 Q${364 - xShift},172 ${392 - xShift},182 L${398 - xShift},256 Q${364 - xShift},264 ${330 - xShift},256 Z" fill="#2563eb" stroke="#1a1a2e" stroke-width="2"/>
    </g>
    <g id="layer-fg">
      <path d="M40,80 Q70,74 96,86" fill="none" stroke="#ffffff" stroke-width="2" opacity="0.65"/>
    </g>
  </svg>`;
}

const PRIMITIVE_CIRCLES_IN_BOXES_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <g id="layer-bg"><rect width="640" height="360" fill="#bae6fd"/><circle cx="520" cy="70" r="44" fill="#eab308"/><rect x="0" y="210" width="640" height="150" fill="#4d7c0f"/></g>
  <g id="layer-hero">
    <rect x="275" y="125" width="70" height="160" fill="#f8fafc" fill-opacity="0.22"/>
    <circle cx="310" cy="160" r="22" fill="#fdba74"/>
    <polygon points="292,184 328,184 336,260 284,260" fill="#f8fafc"/>
    <rect x="360" y="135" width="62" height="140" fill="#f8fafc" fill-opacity="0.22"/>
    <circle cx="391" cy="170" r="18" fill="#fdba74"/>
    <polygon points="376,190 406,190 412,250 370,250" fill="#f8fafc"/>
  </g>
</svg>`;

async function invokeStoryboardRoute(
  handler: (req: unknown, res: unknown, ctx: unknown, url: URL, pathname: string, method: string) => Promise<boolean> | boolean,
  bodyObj: Record<string, unknown>
): Promise<{ status: number; json: Record<string, any> }> {
  let status = 200;
  let raw = '';
  const fakeReq = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    on(ev: string, fn: (chunk?: unknown) => void) {
      if (ev === 'data') fn(Buffer.from(JSON.stringify(bodyObj)));
      if (ev === 'end') fn();
      return fakeReq;
    }
  };
  const fakeRes = {
    writeHead(s: number) { status = s; },
    end(chunk?: unknown) { raw = String(chunk || ''); }
  };
  await handler(fakeReq, fakeRes, {}, new URL('http://127.0.0.1/api/v1/yamanaka/storyboard/generate'), '/api/v1/yamanaka/storyboard/generate', 'POST');
  return { status, json: JSON.parse(raw || '{}') as Record<string, any> };
}

async function run(): Promise<void> {
  console.log('Running test_anime_2d_storyboard_and_cel_quality...');

  try {
    // Prompt routing for Kakak Beradik & non-ninja humans
    assert.strictEqual(resolveEffectivePreset('Kakak Beradik'), 'character');
    assert.strictEqual(resolveEffectivePreset('two siblings walking'), 'character');
    assert.strictEqual(resolveEffectivePreset('boy and girl in meadow'), 'character');
    assert.strictEqual(resolveEffectivePreset('warrior on cliff'), 'character');
    assert.strictEqual(resolveStageKind('Kakak Beradik', 'character'), 'art');

    const kakakSpec = compilePromptToStorySpec('Kakak Beradik', { durationSeconds: 8, fps: 24, shotCount: 4 });
    assert.strictEqual(validateAnimeStorySpec(kakakSpec).ok, true, 'Kakak Beradik AnimeStorySpec must validate cleanly');
    assert.strictEqual(kakakSpec.stage, 'art');
    assert.strictEqual(kakakSpec.artStyle, 'anime-cel');
    assert.strictEqual(kakakSpec.threlteStage?.artStyle, 'anime-cel');
    assert.strictEqual(kakakSpec.characters[0].name, 'Kakak');
    assert.strictEqual(kakakSpec.characters[0].role, 'older_sibling');
    assert.strictEqual(kakakSpec.characters[1].name, 'Adik');
    assert.strictEqual(kakakSpec.characters[1].role, 'younger_sibling');
    assert.ok((kakakSpec.characters[1].heightScale || 1) < (kakakSpec.characters[0].heightScale || 1));

    const kakakSerialized = JSON.stringify(kakakSpec);
    assert.strictEqual(/02_companion/i.test(kakakSerialized), false, 'Kakak Beradik spec must NEVER contain 02_companion');
    assert.strictEqual(kakakSerialized.includes('Take a moment before we begin.'), false, 'Must never emit hardcoded stock filler');
    assert.strictEqual(kakakSerialized.includes('The light looks calm today.'), false, 'Must never emit generic fallback monologue');
    assert.ok(kakakSpec.shots.every((s: { description?: string; cameraAngle?: string; actionBeat?: string }) => s.description && s.cameraAngle && s.actionBeat));
    assert.ok(kakakSpec.cues.every((c: { speakerName?: string }) => c.speakerName === 'Kakak' || c.speakerName === 'Adik'));

    for (const humanPrompt of ['two siblings', 'boy and girl', 'warrior']) {
      const sp = compilePromptToStorySpec(humanPrompt, { durationSeconds: 8, fps: 24 });
      assert.strictEqual(validateAnimeStorySpec(sp).ok, true);
      assert.strictEqual(sp.stage, 'art');
      assert.notStrictEqual(sp.characters[0].species, 'shinobi', `${humanPrompt} must not misclassify as shinobi`);
      assert.strictEqual(/02_companion/i.test(JSON.stringify(sp)), false);
    }

    // Structural quality guard rejects primitive circles-on-trapezoids + wrapper boxes
    const badQuality = assessSvgArtQuality(PRIMITIVE_CIRCLES_IN_BOXES_SVG, { prompt: 'Kakak Beradik', preset: 'character' });
    assert.strictEqual(badQuality.ok, false, 'Primitive peach circles + white trapezoids inside translucent rects must fail quality gate');
    assert.strictEqual(badQuality.hasWrapperBox, true);
    assert.strictEqual(sanitizeGeneratedSvg(PRIMITIVE_CIRCLES_IN_BOXES_SVG, { prompt: 'Kakak Beradik' }), null);

    const goodSvg = makeCelAnimeSceneSvg('#ea580c', 0);
    const goodQuality = assessSvgArtQuality(goodSvg, { prompt: 'Kakak Beradik', preset: 'character' });
    assert.strictEqual(goodQuality.ok, true, `Cel-shaded multi-path SVG must pass quality gate: ${goodQuality.reasons.join('; ')}`);
    assert.ok(sanitizeGeneratedSvg(goodSvg, { prompt: 'Kakak Beradik' }) !== null);

    // LLM 2D synthesizer retries when weak primitive SVG is returned and accepts refined cel SVG + storyboard fields
    let attempt = 0;
    const seenPrompts: string[] = [];
    const progressEvents: unknown[] = [];
    const fakeTargets = [{ kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', apiKey: 'k', model: 'ag/gemini-3.8-flash-high' }];
    const retryRes = await synthesize2DScenesWithLlm({
      prompt: 'Kakak Beradik',
      preset: 'character',
      shots: kakakSpec.shots.map((s: { id: number; name: string }) => ({ id: `shot_${s.id}`, name: s.name })),
      characters: kakakSpec.characters,
      onProgress: (ev: unknown) => progressEvents.push(ev),
      targetResolver: () => fakeTargets,
      chatSender: async (_t: unknown, payload: { userText: string; system?: string; stream?: boolean }) => {
        attempt += 1;
        seenPrompts.push(`${payload.system || ''}\n${payload.userText}`);
        assert.strictEqual(payload.stream, true, '2D LLM synthesis must preserve stream: true');
        if (attempt === 1) {
          return {
            text: JSON.stringify({ scenes: [{ name: 'bad', caption: 'bad', svg: PRIMITIVE_CIRCLES_IN_BOXES_SVG }] }),
            content: '', reasoning: '', model_used: 'ag/gemini-3.8-flash-high', usage: null, raw: null
          };
        }
        return {
          text: JSON.stringify({
            title: 'Kakak Beradik Di Jalan Pagi',
            artStyle: 'anime-cel',
            characters: [
              { id: 'kakak', name: 'Kakak', role: 'older_sibling', hairColor: '#1f2937', outfitColor: '#ea580c', heightScale: 1.0, pose: 'walk' },
              { id: 'adik', name: 'Adik', role: 'younger_sibling', hairColor: '#334155', outfitColor: '#2563eb', heightScale: 0.84, pose: 'wave' }
            ],
            scenes: [0, 1, 2, 3].map((idx) => ({
              name: `kakak_adik_beat_${idx + 1}`,
              description: `Wide anime frame ${idx + 1} with Kakak and Adik walking together`,
              cameraAngle: idx % 2 === 0 ? 'wide eye-level' : 'three-quarter medium',
              actionBeat: `Adik looks happily toward Kakak (beat ${idx + 1})`,
              speaker: idx % 2 === 0 ? 'kakak' : 'adik',
              speakerName: idx % 2 === 0 ? 'Kakak' : 'Adik',
              dialogue: idx % 2 === 0 ? `Pegangan tangan ya Adik, jalan pagi ini indah!` : `Siap Kak! Aku ikut langkahmu!`,
              caption: `Beat ${idx + 1}: Kakak dan Adik menyusuri jalan desa`,
              svg: makeCelAnimeSceneSvg(['#ea580c', '#dc2626', '#d97706', '#0d9488'][idx], idx + 1)
            }))
          }),
          content: '', reasoning: '', model_used: 'ag/gemini-3.8-flash-high', usage: null, raw: null
        };
      }
    });
    assert.strictEqual(attempt, 2, 'Weak primitive circle/box SVG must trigger targeted refinement retry');
    assert.ok(seenPrompts[1].includes('QUALITY REJECTION CORRECTION'));
    assert.ok(seenPrompts[0].includes('Kakak') && seenPrompts[0].includes('anime cel-shaded'));
    assert.strictEqual(retryRes.ok, true);
    assert.strictEqual(retryRes.scenes.length, 4);
    assert.strictEqual(retryRes.scenes[0].speakerName, 'Kakak');

    // Negative check: always-primitive SVG fails loudly instead of silently passing circles-on-boxes
    const failPrimitiveRes = await synthesize2DScenesWithLlm({
      prompt: 'Kakak Beradik',
      targetResolver: () => fakeTargets,
      chatSender: async () => ({
        text: JSON.stringify({ scenes: [{ name: 'blob', caption: 'blob', svg: PRIMITIVE_CIRCLES_IN_BOXES_SVG }] }),
        content: '', reasoning: '', model_used: 'ag/gemini-3.8-flash-high', usage: null, raw: null
      })
    });
    assert.strictEqual(failPrimitiveRes.ok, false);
    assert.match(failPrimitiveRes.error, /low-quality|wrapper boxes|<path>/i);

    // Storyboard controller enriches spec & panels cleanly (defaulting preset away from product_shot)
    const capturedSynthOpts: Array<Record<string, unknown>> = [];
    const ctrl = createYamanakaStudioController({
      ffmpegProbe: () => false,
      chromiumProbe: () => false,
      artSynthesizer: async (opts: Record<string, unknown>) => {
        capturedSynthOpts.push(opts);
        return {
          ok: true,
          mode: 'llm_svg',
          modelUsed: 'mock-anime-v2',
          title: 'Kakak Beradik Berangkat Sekolah',
          artStyle: 'anime-cel',
          characters: retryRes.ok ? retryRes.characters : [],
          scenes: retryRes.ok ? retryRes.scenes : [],
          attemptedModels: ['mock-anime-v2']
        };
      }
    });
    const storyRes = await invokeStoryboardRoute(ctrl.handleYamanakaStudioRoutes, { prompt: 'Kakak Beradik' });
    assert.strictEqual(storyRes.status, 200);
    assert.strictEqual(capturedSynthOpts[0]?.preset, 'character', 'Controller must not fall back to product_shot for Kakak Beradik');
    assert.strictEqual(storyRes.json.spec.title, 'Kakak Beradik Berangkat Sekolah');
    assert.strictEqual(storyRes.json.panels[0].speakerName, 'Kakak');
    assert.match(storyRes.json.panels[0].dialogue, /Pegangan tangan ya Adik/);
    assert.strictEqual(JSON.stringify(storyRes.json).includes('Take a moment before we begin.'), false);
    assert.strictEqual(/02_companion/i.test(JSON.stringify(storyRes.json)), false);

    // Anime Story LangGraph adapter supports synthesizeStoryboard hook natively
    const graphApp = buildAnimeStoryGraph({
      synthesizeStoryboard: async (_p: string, spec: Record<string, unknown>) => ({
        ...spec,
        title: 'Graph Enriched Kakak Beradik',
        artStyle: 'anime-cel'
      }),
      discoverAssets: async () => ({}),
      masterAudio: async () => ({ masterAudioPath: path.join(TMP_ROOT, 'audio.wav') }),
      renderVisual: async () => ({
        renderedVideoPath: path.join(TMP_ROOT, 'ep.mp4'),
        contactFrames: [0],
        computeBackend: 'CPU'
      })
    });
    const out = await graphApp.invoke(
      { threadId: 'kakak-graph-1', prompt: 'Kakak Beradik', skipImagePrep: true },
      { configurable: { thread_id: 'kakak-graph-1' } }
    );
    assert.strictEqual(out.deliveryStatus, 'delivered_pending_human_signoff');
    assert.strictEqual(out.storySpec?.title, 'Graph Enriched Kakak Beradik');

    // Animal subject + outdoor setting fidelity ("Duck with her mother go home in afternoon throuhg the river")
    const duckPrompt = 'Duck with her mother go home in afternoon throuhg the river';
    const duckSpec = compilePromptToStorySpec(duckPrompt, { durationSeconds: 8, fps: 24, shotCount: 4, preset: 'character' });
    assert.strictEqual(validateAnimeStorySpec(duckSpec).ok, true);
    assert.strictEqual(duckSpec.stage, 'art');
    assert.strictEqual(duckSpec.biome, 'river_meadow');
    assert.strictEqual(duckSpec.artStyle, 'storybook-cel');
    assert.strictEqual(duckSpec.lightingPreset, 'sunset');
    assert.strictEqual(duckSpec.threlteStage?.vfxTheme, 'ambient');
    assert.strictEqual(duckSpec.characters.length, 2);
    assert.strictEqual(duckSpec.characters[0].name, 'Duck');
    assert.strictEqual(duckSpec.characters[0].species, 'duckling');
    assert.strictEqual(duckSpec.characters[1].name, 'Mother Duck');
    assert.strictEqual(duckSpec.characters[1].species, 'mother_duck');
    assert.ok(!JSON.stringify(duckSpec.shots).includes('bright anime eyes'), 'Animal shots must not inject human anime eye clichés');

    const duckSysPrompt = build2DSystemPrompt(duckPrompt, 'character');
    assert.ok(duckSysPrompt.includes('beak/bill') && duckSysPrompt.includes('NEVER draw human faces'), 'Animal prompt must instruct avian anatomy and forbid human parts');
    assert.ok(!duckSysPrompt.includes('layered anime hair'), 'Duck system prompt must not instruct layered anime hair');
    const duckUserPrompt = build2DUserPrompt(duckPrompt, 'character', duckSpec.shots, duckSpec.characters);
    assert.ok(duckUserPrompt.includes('Setting Lock') && duckUserPrompt.includes('Mother Duck'));

    const stickDuckSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
      <g id="layer-bg"><path d="M0 240 C160 220 320 260 640 240 L640 360 L0 360 Z" fill="#38bdf8"/><path d="M0 180 Q320 160 640 180 L640 240 L0 240 Z" fill="#fef08a"/></g>
      <g id="layer-hero">
        <path d="M120 120 L220 120 L220 280 L120 280 Z" fill="none" stroke="#334155"/>
        <circle cx="170" cy="150" r="18" fill="#fcd34d"/>
        <rect x="155" y="170" width="30" height="45" fill="#f8fafc"/>
        <line x1="160" y1="215" x2="150" y2="255" stroke="#1a1a2e" stroke-width="3"/>
        <line x1="180" y1="215" x2="190" y2="255" stroke="#1a1a2e" stroke-width="3"/>
        <line x1="155" y1="185" x2="135" y2="205" stroke="#1a1a2e" stroke-width="3"/>
      </g>
    </svg>`;
    const badDuckSvgQuality = assessSvgArtQuality(stickDuckSvg, { prompt: duckPrompt, preset: 'character' });
    assert.strictEqual(badDuckSvgQuality.ok, false, 'Stick figure in wireframe box path must be rejected even with curved background waves');

    const indoorDriftReasons = assessScenePromptAlignment({
      name: 'Mio Reads by the Bookshelf',
      description: 'Mio smiles happily inside a warm indoor classroom with a bookshelf.',
      speakerName: 'Mio',
      svg: makeCelAnimeSceneSvg('#0d9488', 2)
    }, duckPrompt);
    assert.ok(indoorDriftReasons.some((r: string) => /indoor\/bookshelf/i.test(r)), 'Indoor bookshelf drift must be caught on river prompt');
    assert.ok(indoorDriftReasons.some((r: string) => /Mio/.test(r)), 'Hallucinated off-prompt human name Mio must be rejected for animal prompt');

    const guardedSpec = applyLlmStoryboardToSpec(duckSpec, {
      title: 'Homeward Along the River',
      characters: [{ id: 'mio_1', name: 'Mio', species: 'human_apprentice', role: 'protagonist' }],
      scenes: [
        { name: 'river_walk', caption: 'Duck waddles with Mother Duck beside the river', speaker: 'mio_1', speakerName: 'Mio', dialogue: 'Quack! Look at the golden river!' }
      ]
    });
    assert.strictEqual(guardedSpec.characters[0].name, 'Duck', 'Locked grounded cast must prevent hallucinated Mio override');
    assert.strictEqual(guardedSpec.characters[0].species, 'duckling');
    assert.strictEqual(guardedSpec.cues[0].speakerName, 'Duck');

    const duckRetrySynth = await synthesize2DScenesWithLlm({
      prompt: duckPrompt,
      preset: 'character',
      shots: [{ id: 'shot_1', name: 'river_afternoon' }],
      characters: duckSpec.characters,
      targetResolver: () => fakeTargets,
      chatSender: async (_t: unknown, payload: { system?: string; userText: string }) => {
        if (payload.userText.includes('QUALITY REJECTION CORRECTION')) {
          return {
            text: JSON.stringify({
              title: 'Afternoon River Walk',
              artStyle: 'storybook-cel',
              characters: duckSpec.characters,
              scenes: [{
                name: 'golden_river_home',
                description: 'Duckling paddles happily behind Mother Duck on the sparkling afternoon river.',
                speaker: 'duck',
                speakerName: 'Duck',
                dialogue: 'Almost home, Mom!',
                caption: 'Warm sunlight sparkles across the river.',
                svg: makeCelAnimeSceneSvg('#fb923c', 3)
              }]
            }),
            content: '', reasoning: '', model_used: 'ag/gemini-3.8-flash-high', usage: null, raw: null
          };
        }
        return {
          text: JSON.stringify({
            title: 'Wrong Room',
            scenes: [{
              name: 'indoor_bookshelf',
              description: 'Mio stands near an indoor classroom bookshelf.',
              speakerName: 'Mio',
              svg: stickDuckSvg
            }]
          }),
          content: '', reasoning: '', model_used: 'ag/gemini-3.8-flash-high', usage: null, raw: null
        };
      }
    });
    assert.strictEqual(duckRetrySynth.ok, true, 'Synthesizer must reject drifted stick-figure/bookshelf scene and accept corrected river duck art');

    // Explicit model routing priority (9router before claude CLI, no --permission-mode plan, no unauth commandcode fallback)
    const rtHome = path.join(TMP_ROOT, 'rt-home');
    const rtBin = path.join(rtHome, 'bin');
    fs.mkdirSync(path.join(rtHome, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(rtHome, '.commandcode'), { recursive: true });
    fs.mkdirSync(rtBin, { recursive: true });
    fs.writeFileSync(path.join(rtHome, '.claude', 'settings.json'), JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:20128/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'test-token',
        ANTHROPIC_DEFAULT_SONNET_MODEL: '9router/smd/deepseek-v4.1-flash',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: '9router/smd/deepseek-v4.1-flash-1017'
      }
    }), 'utf8');
    fs.writeFileSync(path.join(rtHome, '.commandcode', 'config.json'), JSON.stringify({ model: 'zai-org/GLM-5.3' }), 'utf8');
    const claudeArgLog = path.join(TMP_ROOT, 'claude-args.json');
    const fakeClaudeBin = writeFakeCli(rtBin, 'claude', {
      nodeScript: `'use strict';
const fs = require('fs');
fs.writeFileSync(${JSON.stringify(claudeArgLog)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' }) + '\\n');`
    });
    writeFakeCli(rtBin, 'command-code', { exitCode: 3, stderr: 'Error: Authentication failed. Please run "cmd login" first.' });

    const prevRouterEnv = process.env.KONOHA_9ROUTER_URL;
    process.env.KONOHA_9ROUTER_URL = 'http://127.0.0.1:20128/v1';
    try {
      const explicitTargets = modelRouter.resolveChatTargets({
        homeDir: rtHome,
        pathEnv: rtBin,
        model: 'smd/deepseek-v4.1-flash'
      }) as Array<{ kind: string; client?: string; model: string }>;
      assert.strictEqual(explicitTargets[0]?.kind, '9router', 'Explicit 9router model must route directly to 9router HTTP first');
      assert.strictEqual(explicitTargets[0]?.model, 'smd/deepseek-v4.1-flash');
      assert.strictEqual(explicitTargets.some((t) => t.client === 'claude'), false, 'claude-settings wrapper must not shadow or duplicate 9router HTTP');
      assert.strictEqual(explicitTargets.some((t) => t.client === 'commandcode'), false, 'Explicit non-CLI selection must not fall back to unauthenticated commandcode');

      await clientChatMod.executeClientAgentChat({
        kind: 'client_agent',
        client: 'claude',
        transport: 'cli',
        harnessBin: fakeClaudeBin,
        target_url: 'cli://claude/sonnet',
        baseUrl: 'cli://claude',
        model: 'sonnet',
        homeDir: rtHome,
        pathEnv: rtBin
      }, { userText: 'Emit JSON only' });
      const recordedClaudeArgs = JSON.parse(fs.readFileSync(claudeArgLog, 'utf8')) as string[];
      assert.strictEqual(recordedClaudeArgs.includes('--permission-mode'), false, 'Headless claude chat must not inject --permission-mode plan');
    } finally {
      if (prevRouterEnv === undefined) delete process.env.KONOHA_9ROUTER_URL;
      else process.env.KONOHA_9ROUTER_URL = prevRouterEnv;
    }

    // Partial JSON recovery + adaptive sub-batching for 12-shot Product Shot on reasoning model + deduplicated attemptedModels
    const twelveShots = Array.from({ length: 12 }, (_, i) => ({ id: `shot_${i + 1}`, name: `duck_shot_${i + 1}` }));
    const seenBatchSizes: number[] = [];
    const seenMaxTokens: number[] = [];
    const twelveShotRes = await synthesize2DScenesWithLlm({
      prompt: 'Little duck and her mom go to home throught the river at afternoon',
      preset: 'character',
      model: 'smd/deepseek-v4.1-flash',
      shots: twelveShots,
      characters: duckSpec.characters,
      targetResolver: () => [{ kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', apiKey: 'k', model: 'smd/deepseek-v4.1-flash' }],
      chatSender: async (_t: unknown, payload: { userText: string; max_tokens?: number }) => {
        const headerMatch = payload.userText.match(/shots\s+(\d+)-(\d+)\/12/i);
        const batchLen = headerMatch ? (Number(headerMatch[2]) - Number(headerMatch[1]) + 1) : 1;
        seenBatchSizes.push(batchLen);
        seenMaxTokens.push(Number(payload.max_tokens || 0));
        if (seenBatchSizes.length === 1) {
          const intactFour = [0, 1, 2, 3].map((idx) => ({
            name: `duck_beat_${idx + 1}`,
            description: `Duckling and Mother Duck swim along the glowing afternoon river (${idx + 1})`,
            caption: `River beat ${idx + 1}`,
            dialogue: `Quack beat ${idx + 1}`,
            svg: makeCelAnimeSceneSvg(['#fb923c', '#f59e0b', '#38bdf8', '#22c55e'][idx], idx + 10)
          }));
          const partialJson = `{"title":"Afternoon Duck Journey","artStyle":"storybook-cel","scenes":${JSON.stringify(intactFour).slice(0, -1)},{"name":"cut_scene","svg":"<svg viewBox=`;
          return { text: partialJson, content: '', reasoning: '', model_used: 'smd/deepseek-v4.1-flash', usage: null, raw: null };
        }
        const start = headerMatch ? Number(headerMatch[1]) : 5;
        const scenes = Array.from({ length: batchLen }, (_, k) => {
          const n = start + k;
          return {
            name: `duck_beat_${n}`,
            description: `Duckling paddles close to Mother Duck toward home (${n})`,
            caption: `River beat ${n}`,
            dialogue: `Homeward beat ${n}`,
            svg: makeCelAnimeSceneSvg(['#ea580c', '#0ea5e9', '#16a34a', '#eab308'][n % 4], n + 20)
          };
        });
        return { text: JSON.stringify({ scenes }), content: '', reasoning: '', model_used: 'smd/deepseek-v4.1-flash', usage: null, raw: null };
      }
    });
    assert.strictEqual(twelveShotRes.ok, true, `12-shot truncated recovery synthesis must succeed: ${twelveShotRes.error || ''}`);
    assert.strictEqual(twelveShotRes.scenes.length, 12);
    assert.ok(seenMaxTokens.every((m) => m >= 16384), `Expected 16384 max_tokens headroom, got ${seenMaxTokens.join(',')}`);
    assert.ok(seenBatchSizes.slice(1).every((sz) => sz <= 3), `Adaptive follow-up batches must shrink <= 3 after truncation, got ${seenBatchSizes.join(',')}`);
    assert.deepStrictEqual(twelveShotRes.attemptedModels, ['smd/deepseek-v4.1-flash'], 'attemptedModels must be deduplicated across batches');

    // Primary error preservation & attemptedModels dedupe: secondary CLI auth failure must never mask primary model error
    const errRes = await synthesize2DScenesWithLlm({
      prompt: 'Little duck and her mom go to home throught the river at afternoon',
      preset: 'character',
      model: 'smd/deepseek-v4.1-flash',
      shots: [{ id: 's1', name: 'river_1' }, { id: 's2', name: 'river_2' }],
      characters: duckSpec.characters,
      targetResolver: () => [
        { kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', apiKey: 'k', model: 'smd/deepseek-v4.1-flash' },
        { kind: 'adacode', target_url: 'https://api.adacode.test/v1', baseUrl: 'https://api.adacode.test/v1', apiKey: 'k', model: 'adacode/adacode-2.0-pro' },
        { kind: 'client_agent', client: 'commandcode', transport: 'cli', target_url: 'cli://commandcode/zai-org/GLM-5.3', baseUrl: 'cli://commandcode', model: 'zai-org/GLM-5.3' }
      ],
      chatSender: async (t: { model: string }) => {
        if (t.model === 'smd/deepseek-v4.1-flash') throw new Error('HTTP 502 upstream reasoning timeout');
        if (t.model === 'zai-org/GLM-5.3') {
          throw Object.assign(new Error('Client CLI commandcode exited with code 3: Authentication failed. Please run "cmd login" first.'), { authRequired: true, status: 401 });
        }
        return { text: JSON.stringify({ scenes: [{ name: 'bad', svg: PRIMITIVE_CIRCLES_IN_BOXES_SVG }] }), content: '', reasoning: '', model_used: t.model, usage: null, raw: null };
      }
    });
    assert.strictEqual(errRes.ok, false);
    assert.strictEqual(new Set(errRes.attemptedModels).size, errRes.attemptedModels.length, `attemptedModels must never contain duplicates: ${errRes.attemptedModels.join(',')}`);
    assert.strictEqual(errRes.attemptedModels.includes('zai-org/GLM-5.3'), false, 'Unrelated commandcode CLI must not run for explicit non-CLI selection');
    assert.ok(errRes.error.includes('smd/deepseek-v4.1-flash') && errRes.error.includes('HTTP 502 upstream reasoning timeout'), `Primary error must be preserved, got: ${errRes.error}`);

    // Partial JSON recovery must preserve escaped quotes and braces inside string literals
    const escapedTruncatedJson = `{"title":"Escaped \\"Quote\\" Test","artStyle":"cel","scenes":[{"name":"s1","dialogue":"He said \\"look {here}\\" and smiled\\\\","svg":"<svg viewBox=\\"0 0 100 100\\"></svg>"},{"name":"cut`;
    const recoveredEscaped = recoverPartialJsonScenes(escapedTruncatedJson);
    assert.ok(recoveredEscaped && recoveredEscaped.rawScenes.length === 1, 'recoverPartialJsonScenes must handle escaped quotes and braces inside strings');
    assert.strictEqual((recoveredEscaped.rawScenes[0] as { name?: string }).name, 's1');

    console.log('\n✔ test_anime_2d_storyboard_and_cel_quality PASSED\n');
  } finally {
    for (const closeFn of [closeConnection, closeInboxConnection, closeCodeIntelConnection]) {
      try {
        closeFn();
      } catch (_) { /* best-effort DB cleanup */ }
    }
    rmSyncWithRetry(TMP_ROOT, { recursive: true, force: true, maxRetries: 10 });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
