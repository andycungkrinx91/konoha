#!/usr/bin/env node
'use strict';

/**
 * Verifies Yamanaka 2D Studio prompt-driven art generation and preset-aware AnimeStorySpec compilation:
 *  - Preset-specific shot names & lighting (`product_shot`, `room`, `logo_3d`, `character`, `cinematic`)
 *  - Non-ninja prompts NEVER fall back to static Konoha ninja sprites
 *  - Different prompts ("Red pen with draw book" vs ceramic mug vs cozy room vs 3D logo) produce distinct art & palettes
 *  - Scene 1 vs Scene 2 produce genuinely distinct camera framing & canvas draw signatures
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO = path.resolve(__dirname, '..');

function createRecordingCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  ops: string[];
  fills: string[];
} {
  const ops: string[] = [];
  const fills: string[] = [];
  let currentFill = '';
  const fakeGrad = {
    addColorStop(offset: number, color: string) {
      ops.push(`gradStop:${offset}:${color}`);
    }
  };
  const ctx = {
    get fillStyle() { return currentFill; },
    set fillStyle(val: unknown) {
      currentFill = typeof val === 'string' ? val : '[gradient]';
      fills.push(currentFill);
    },
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    translate: (x: number, y: number) => ops.push(`translate:${x.toFixed(1)},${y.toFixed(1)}`),
    rotate: (a: number) => ops.push(`rotate:${a.toFixed(3)}`),
    scale: (x: number, y: number) => ops.push(`scale:${x.toFixed(2)},${y.toFixed(2)}`),
    createLinearGradient: () => fakeGrad,
    createRadialGradient: () => fakeGrad,
    fillRect: (x: number, y: number, w: number, h: number) => ops.push(`fillRect:${x.toFixed(0)},${y.toFixed(0)},${w.toFixed(0)},${h.toFixed(0)}`),
    strokeRect: (x: number, y: number, w: number, h: number) => ops.push(`strokeRect:${x.toFixed(0)},${y.toFixed(0)},${w.toFixed(0)},${h.toFixed(0)}`),
    beginPath: () => ops.push('beginPath'),
    closePath: () => ops.push('closePath'),
    moveTo: (x: number, y: number) => ops.push(`moveTo:${x.toFixed(0)},${y.toFixed(0)}`),
    lineTo: (x: number, y: number) => ops.push(`lineTo:${x.toFixed(0)},${y.toFixed(0)}`),
    quadraticCurveTo: () => ops.push('quad'),
    bezierCurveTo: () => ops.push('bezier'),
    arc: (_x: number, _y: number, r: number) => ops.push(`arc:${r.toFixed(1)}`),
    ellipse: (_x: number, _y: number, rx: number, ry: number) => ops.push(`ellipse:${rx.toFixed(1)},${ry.toFixed(1)}`),
    roundRect: (_x: number, _y: number, w: number, h: number) => ops.push(`roundRect:${w.toFixed(0)},${h.toFixed(0)}`),
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
    clip: () => ops.push('clip'),
    drawImage: (_img: unknown, x: number, y: number, w: number, h: number) =>
      ops.push(`drawImage:${x.toFixed(0)},${y.toFixed(0)},${w.toFixed(0)},${h.toFixed(0)}`),
    fillText: (txt: string) => ops.push(`text:${txt}`)
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops, fills };
}

async function main(): Promise<void> {
  const {
    analyzePromptVisuals,
    renderPromptArtToCanvas,
    resolveShotFraming,
    shouldUseNinjaSpriteStage
  } = await import(
    pathToFileURL(path.join(REPO, 'apps', 'web', 'src', 'lib', 'features', 'studio3d', 'promptArtRenderer.ts')).href
  );

  // Backend AnimeStorySpec preset-aware compilation
  const { compilePromptToStorySpec } = require(
    path.join(REPO, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'prompt_to_spec.js')
  );
  const { validateAnimeStorySpec } = require(
    path.join(REPO, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'story_schema.js')
  );

  const penSpec = compilePromptToStorySpec('Red pen with draw book', {
    preset: 'product_shot',
    durationSeconds: 4,
    fps: 24
  });
  assert.equal(validateAnimeStorySpec(penSpec).ok, true, 'Product Shot AnimeStorySpec must validate cleanly');
  assert.equal(penSpec.lightingPreset, 'studio', 'Product Shot must default to studio lighting');
  assert.equal(penSpec.shots[0].name, 'studio_hero_angle');
  assert.equal(penSpec.shots[1].name, 'macro_detail_closeup');

  const roomSpec = compilePromptToStorySpec('Cozy sunlit reading room with bookshelves', {
    preset: 'room',
    durationSeconds: 5,
    fps: 24
  });
  assert.equal(validateAnimeStorySpec(roomSpec).ok, true);
  assert.equal(roomSpec.biome, 'study_room');
  assert.equal(roomSpec.shots[0].name, 'interior_wide_view');

  const logoSpec = compilePromptToStorySpec('Brushed gold emblem for Apex Labs', {
    preset: 'logo_3d',
    durationSeconds: 4,
    fps: 24
  });
  assert.equal(validateAnimeStorySpec(logoSpec).ok, true);
  assert.equal(logoSpec.shots[0].name, 'emblem_front_reveal');

  // 90s / 40-scene capacity verification
  const spec90s40 = compilePromptToStorySpec('Family road trip through coastal mountains for 90 seconds', {
    preset: 'cinematic',
    durationSeconds: 90,
    shotCount: 40,
    fps: 24
  });
  assert.equal(validateAnimeStorySpec(spec90s40).ok, true, '90s / 40-scene AnimeStorySpec must validate cleanly');
  assert.equal(spec90s40.totalFrames, 2160);
  assert.equal(spec90s40.shots.length, 40);
  console.log('  ✓ AnimeStorySpec compiles preset-specific shots & 90s/40-scene timelines');

  // Prompt visual analysis & ninja-sprite guard
  assert.equal(shouldUseNinjaSpriteStage('Red pen with draw book', 'product_shot'), false);
  assert.equal(shouldUseNinjaSpriteStage('Minimalist matte ceramic mug on wooden desk', 'product_shot'), false);
  assert.equal(shouldUseNinjaSpriteStage('Cozy sunlit bedroom', 'room'), false);
  assert.equal(shouldUseNinjaSpriteStage('Gold hexagonal badge for Nova Tech', 'logo_3d'), false);
  assert.equal(shouldUseNinjaSpriteStage('Naruto vs Sasuke in Konoha', 'cinematic'), true);

  const penPlan = analyzePromptVisuals('Red pen with draw book', 'product_shot');
  assert.equal(penPlan.category, 'stationery');
  assert.equal(penPlan.palette.primary, '#dc2626', 'Red pen prompt must resolve crimson/red primary color');
  assert.equal(penPlan.subjects.hasPen, true);
  assert.equal(penPlan.subjects.hasBook, true);

  const mugPlan = analyzePromptVisuals('Minimalist matte ceramic mug on a warm wooden desk', 'product_shot');
  assert.equal(mugPlan.category, 'drinkware');
  assert.equal(mugPlan.subjects.hasMug, true);

  const logoPlan = analyzePromptVisuals('Brushed gold emblem for Apex Labs', 'logo_3d');
  assert.equal(logoPlan.category, 'logo');
  assert.equal(logoPlan.monogram, 'BG');
  console.log('  ✓ Prompt visual analyzer routes subjects, colors, and ninja-sprite guard accurately');

  // Canvas 2D renderer produces genuinely distinct Scene 1 vs Scene 2 and distinct prompts
  const f0 = resolveShotFraming(0, 'studio_hero_angle');
  const f1 = resolveShotFraming(1, 'macro_detail_closeup');
  assert.notEqual(f0.zoom, f1.zoom, 'Scene 1 and Scene 2 must have distinct camera zoom');
  assert.notEqual(f0.panX, f1.panX, 'Scene 1 and Scene 2 must have distinct camera pan');

  const penScene1 = createRecordingCanvasContext();
  renderPromptArtToCanvas(penScene1.ctx, 640, 360, {
    prompt: 'Red pen with draw book',
    preset: 'product_shot',
    shotIndex: 0,
    shotName: 'studio_hero_angle'
  });

  const penScene2 = createRecordingCanvasContext();
  renderPromptArtToCanvas(penScene2.ctx, 640, 360, {
    prompt: 'Red pen with draw book',
    preset: 'product_shot',
    shotIndex: 1,
    shotName: 'macro_detail_closeup'
  });

  const mugScene1 = createRecordingCanvasContext();
  renderPromptArtToCanvas(mugScene1.ctx, 640, 360, {
    prompt: 'Minimalist matte ceramic mug on a warm wooden desk',
    preset: 'product_shot',
    shotIndex: 0,
    shotName: 'studio_hero_angle'
  });

  const roomScene1 = createRecordingCanvasContext();
  renderPromptArtToCanvas(roomScene1.ctx, 640, 360, {
    prompt: 'Cozy sunlit reading room with bookshelves',
    preset: 'room',
    shotIndex: 0,
    shotName: 'interior_wide_view'
  });

  const sigPen1 = penScene1.ops.join('|');
  const sigPen2 = penScene2.ops.join('|');
  const sigMug1 = mugScene1.ops.join('|');
  const sigRoom1 = roomScene1.ops.join('|');

  assert.ok(penScene1.ops.length > 20, 'Scene 1 must render rich layered vector art');
  assert.notEqual(sigPen1, sigPen2, 'Scene 1 and Scene 2 for the same prompt must render distinct frames');
  assert.notEqual(sigPen1, sigMug1, 'Different prompts must render completely distinct 2D art');
  assert.notEqual(sigPen1, sigRoom1, 'Product Shot and Room presets must render distinct compositions');
  assert.ok(penScene1.fills.includes('#dc2626') || sigPen1.includes('#dc2626'), 'Red pen canvas must actually draw red ink/barrel');
  console.log('  ✓ Canvas 2D renderer produces distinct prompt-driven artwork across prompts and scenes');

  // Video clip frames animate smoothly across timeSec and /3d/episode renders chromeless without Web UI chrome
  const penFrameMid = createRecordingCanvasContext();
  renderPromptArtToCanvas(penFrameMid.ctx, 640, 360, {
    prompt: 'Red pen with draw book',
    preset: 'product_shot',
    shotIndex: 0,
    shotName: 'studio_hero_angle',
    timeSec: 1.5
  });
  assert.notEqual(sigPen1, penFrameMid.ops.join('|'), 'Video clip frames must animate smoothly across timeSec');

  const layoutSrc = fs.readFileSync(path.join(REPO, 'apps', 'web', 'src', 'routes', '+layout.svelte'), 'utf8');
  assert.ok(layoutSrc.includes('isChromelessStageRoute'), '+layout.svelte must isolate /3d/episode as chromeless');
  assert.ok(layoutSrc.includes("'/3d/episode'"), '+layout.svelte must match /3d/episode route');

  const episodeStageSrc = fs.readFileSync(
    path.join(REPO, 'apps', 'web', 'src', 'lib', 'features', 'studio3d', 'AnimeEpisodeStage.svelte'),
    'utf8'
  );
  assert.ok(episodeStageSrc.includes('canvasStageRef'), 'AnimeEpisodeStage must bind canvasStageRef for manual MP4 frame capture');
  assert.ok(episodeStageSrc.includes('usePromptArtStage ||'), 'AnimeEpisodeStage must use prompt-driven 2D art in manual MP4 capture mode');
  console.log('  ✓ Chromeless /3d/episode layout and manual-mode MP4 prompt-art capture verified');

  // Multi-image product upload (10+ images), security validation, 2D model catalog, and uploaded photo rendering
  const sourceImagesMod = require(
    path.join(REPO, 'packages', 'adapters', 'dist', 'http', 'web', 'controllers', 'yamanaka_source_images.js')
  );
  const modelCatalog = await sourceImagesMod.listYamanaka2DModels();
  assert.ok(Array.isArray(modelCatalog.models), '2D Studio must expose live text/LLM models catalog');
  assert.ok(modelCatalog.groups && Array.isArray(modelCatalog.groups.client_agents), '2D Studio model catalog must expose client_agents & bridge groups');
  assert.equal(
    modelCatalog.models.some((m: { id?: string }) => m.id === 'gpt-image-1' || m.id === 'gemini-2.5-flash-image'),
    false,
    '2D Studio model catalog must use text/LLM models, not hardcoded image-model entries'
  );

  // Magic-byte sniffing accepts PNG/JPEG/WebP and rejects SVG/HTML/arbitrary payloads
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+X9sAAAAASUVORK5CYII=', 'base64');
  assert.equal(sourceImagesMod.sniffImageMagic(tinyPng), 'png');
  assert.equal(sourceImagesMod.sniffImageMagic(Buffer.from('<svg onload=alert(1)></svg>')), null);
  assert.equal(sourceImagesMod.sniffImageMagic(Buffer.from('<html>not an image</html>')), null);

  // Path-traversal and foreign-URL rejection in validateSourceImageRefs
  assert.equal(sourceImagesMod.validateSourceImageRefs([{ url: 'file:///etc/passwd' }]).ok, false);
  assert.equal(sourceImagesMod.validateSourceImageRefs([{ url: 'https://evil.example.com/a.png' }]).ok, false);
  assert.equal(sourceImagesMod.validateSourceImageRefs([{ url: '/api/v1/yamanaka/source-images/../../etc/passwd' }]).ok, false);
  assert.equal(sourceImagesMod.validateSourceImageRefs([{ url: '/api/v1/yamanaka/source-images/xss.svg' }]).ok, false);

  // Uploaded product image renders via drawImage on the 2D canvas
  const uploadedFrame = createRecordingCanvasContext();
  renderPromptArtToCanvas(uploadedFrame.ctx, 640, 360, {
    prompt: 'Showcase my 10 product photos',
    preset: 'product_shot',
    modelId: 'konoha-2d-editorial-hd',
    shotIndex: 0,
    shotName: 'studio_hero_angle',
    sourceImage: { fake: true } as unknown as CanvasImageSource,
    sourceImageWidth: 800,
    sourceImageHeight: 800,
    sourceImageLabel: 'Product 1'
  });
  assert.ok(uploadedFrame.ops.some((op) => op.startsWith('drawImage:')), 'Uploaded product image must be drawn onto the 2D scene canvas');

  // Verify 2D Studio UI exposes multi-image uploader + 2D model selector while staying strictly 2D
  const deckSrc = fs.readFileSync(
    path.join(REPO, 'apps', 'web', 'src', 'lib', 'features', 'yamanaka', 'YamanakaPresetDeck.svelte'),
    'utf8'
  );
  assert.ok(deckSrc.includes('SourceImageDropzone'), 'YamanakaPresetDeck must mount SourceImageDropzone');
  assert.ok(deckSrc.includes('yamanaka-2d-model-select'), 'YamanakaPresetDeck must expose 2D model selector');
  assert.ok(deckSrc.includes('Inherited Priority (Automatic Smart Router)'), '2D model selector must default to Inherited Priority');
  assert.ok(deckSrc.includes('Client Coding Agents & LLM Bridges'), '2D model selector must list bridged text/LLM models');
  assert.ok(deckSrc.includes('yamanaka-chat-thread'), 'YamanakaPresetDeck must render ChatGPT-style chat thread');
  assert.ok(deckSrc.includes('yamanaka-new-chat-btn'), 'YamanakaPresetDeck must expose New Chat control');
  assert.ok(deckSrc.includes('Canvas2DArtStage'), 'YamanakaPresetDeck must use pure 2D Canvas2DArtStage');
  assert.equal(deckSrc.includes("from 'three'"), false, 'YamanakaPresetDeck must not import Three.js');

  const pure2dSrc = fs.readFileSync(
    path.join(REPO, 'apps', 'web', 'src', 'lib', 'features', 'yamanaka', 'Canvas2DArtStage.svelte'),
    'utf8'
  );
  assert.equal(pure2dSrc.includes("from 'three'"), false, 'Canvas2DArtStage must have zero Three.js imports');
  assert.equal(pure2dSrc.includes('@threlte'), false, 'Canvas2DArtStage must have zero Threlte imports');

  const toolsSetupSrc = fs.readFileSync(
    path.join(REPO, 'apps', 'web', 'src', 'lib', 'features', 'studio3d', 'Tools3DSetup.svelte'),
    'utf8'
  );
  assert.equal(toolsSetupSrc.includes('Three.js'), false, 'Tools3DSetup UI must use Threlte 3D branding instead of Three.js');
  console.log('  ✓ ChatGPT-style 2D Studio, pure 2D stage (zero Three.js), and Threlte 3D branding verified');

  // Prompt accuracy for arbitrary subjects ("2 side windows", "glass eye") — 2D & 3D LLM synthesis + fail-loud guard
  const glassEyePlan = analyzePromptVisuals('glass eye', 'product_shot');
  assert.notEqual(glassEyePlan.category, 'drinkware', '"glass eye" must NEVER be misclassified as drinkware');
  const twoWindowsPlan = analyzePromptVisuals('2 side windows', 'product_shot');
  assert.equal(twoWindowsPlan.category, 'room', '"2 side windows" must map to architectural room/window category');

  const llm2d = require(path.join(REPO, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'llm_2d_art_synthesizer.js'));
  const sanitized = llm2d.sanitizeGeneratedSvg(
    '<svg viewBox="0 0 640 360" onclick="alert(1)"><script>evil()</script><rect width="640" height="360" fill="#111"/><circle cx="320" cy="180" r="80" fill="#38bdf8"/></svg>'
  );
  assert.ok(sanitized && !sanitized.includes('<script') && !sanitized.includes('onclick'), 'SVG sanitizer must strip scripts and event handlers');

  const fakeTarget = [{ kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', api_key: '', apiKey: '', model: 'ag/gemini-3.8-flash-high' }];
  const win2dRes = await llm2d.synthesize2DScenesWithLlm({
    prompt: '2 side windows',
    preset: 'product_shot',
    model: 'ag/gemini-3.8-flash-high',
    targetResolver: () => fakeTarget,
    chatSender: async () => ({
      text: JSON.stringify({
        scenes: [
          { name: 'two_side_windows_wide', caption: 'Two framed side windows', svg: '<svg viewBox="0 0 640 360"><rect width="640" height="360" fill="#e2e8f0"/><rect x="80" y="60" width="200" height="240" fill="#93c5fd"/><rect x="360" y="60" width="200" height="240" fill="#93c5fd"/></svg>' },
          { name: 'window_mullion_closeup', caption: 'Close-up of glass panes', svg: '<svg viewBox="0 0 640 360"><rect width="640" height="360" fill="#cbd5e1"/><rect x="120" y="40" width="400" height="280" fill="#60a5fa"/></svg>' }
        ]
      }),
      content: '',
      reasoning: '',
      model_used: 'ag/gemini-3.8-flash-high',
      usage: null,
      raw: null
    })
  });
  assert.equal(win2dRes.ok, true, '2D LLM synthesis must succeed for "2 side windows"');
  assert.equal(win2dRes.scenes.length, 2);
  assert.ok(win2dRes.scenes[0].svg.includes('xmlns="http://www.w3.org/2000/svg"'));

  const fail2dRes = await llm2d.synthesize2DScenesWithLlm({
    prompt: 'glass eye',
    model: 'ag/gemini-3.8-flash-high',
    targetResolver: () => fakeTarget,
    chatSender: async () => { throw new Error('ECONNREFUSED'); }
  });
  assert.equal(fail2dRes.ok, false, '2D LLM synthesis must surface failure instead of faking unrelated art');
  assert.ok(fail2dRes.error.includes('ECONNREFUSED'));

  const visionSpec = require(path.join(REPO, 'dist', 'src', 'mcp', 'three_asset', 'vision_spec.js'));
  const glassEye3d = await visionSpec.generateSceneSpecFromPrompt('glass eye', {
    model: 'ag/gemini-3.8-flash-high',
    targetResolver: () => fakeTarget,
    chatSender: async () => ({
      text: JSON.stringify({
        name: 'GlassEye',
        archetype: 'game-prop',
        nodes: [
          { name: 'sclera_sphere', geometry: { type: 'sphere', params: { radius: 0.5, widthSegments: 32, heightSegments: 24 } }, material: { type: 'physical', color: '#f8fafc', roughness: 0.12, clearcoat: 1.0 }, transform: { position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
          { name: 'iris_ring', geometry: { type: 'cylinder', params: { radiusTop: 0.22, radiusBottom: 0.22, height: 0.04, radialSegments: 32 } }, material: { type: 'physical', color: '#2563eb', roughness: 0.2 }, transform: { position: [0, 0.5, 0.45], rotation: [1.57, 0, 0], scale: [1, 1, 1] } },
          { name: 'cornea_dome', geometry: { type: 'sphere', params: { radius: 0.26, widthSegments: 32, heightSegments: 24 } }, material: { type: 'physical', color: '#ffffff', roughness: 0.02, transmission: 0.95, ior: 1.52 }, transform: { position: [0, 0.5, 0.32], rotation: [0, 0, 0], scale: [1, 1, 0.6] } }
        ]
      }),
      content: '',
      reasoning: '',
      model_used: 'ag/gemini-3.8-flash-high',
      usage: null,
      raw: null
    })
  });
  assert.equal(glassEye3d.source, 'prompt_synthesis', '3D LLM synthesis must use prompt_synthesis for "glass eye"');
  assert.ok(glassEye3d.spec.nodes.some((n: { name?: string }) => n.name === 'iris_ring'));

  await assert.rejects(
    () => visionSpec.generateSceneSpecFromPrompt('2 side windows', {
      model: 'ag/gemini-3.8-flash-high',
      targetResolver: () => fakeTarget,
      chatSender: async () => { throw new Error('fetch failed'); }
    }),
    /3D LLM synthesis failed/i,
    '3D synthesis must throw a clear error instead of silently rendering an unrelated desk/monitor on LLM failure'
  );

  // Dead baseUrl failover: when 9router on 127.0.0.1:20128 returns ECONNREFUSED, skip remaining models on that dead baseUrl and fail over to the next live provider
  const multiProviderTargets = [
    { kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', api_key: '', apiKey: '', model: 'nla/deepseek-v4.1-flash' },
    { kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', api_key: '', apiKey: '', model: 'ag/gemini-3.8-flash-high' },
    { kind: 'adacode', target_url: 'https://api.adacode.ai/v1', baseUrl: 'https://api.adacode.ai/v1', api_key: 'k', apiKey: 'k', model: 'adacode/claude-sonnet-4-6' }
  ];
  const triedUrls2d: string[] = [];
  const failover2d = await llm2d.synthesize2DScenesWithLlm({
    prompt: '2 side windows',
    targetResolver: () => multiProviderTargets,
    chatSender: async (target: { target_url: string; model: string }) => {
      triedUrls2d.push(`${target.target_url}:${target.model}`);
      if (target.target_url.includes('20128')) {
        const err = new Error('LLM endpoint http://127.0.0.1:20128/v1/chat/completions unreachable (ECONNREFUSED)') as Error & { networkFailure?: boolean };
        err.networkFailure = true;
        throw err;
      }
      return {
        text: JSON.stringify({ scenes: [{ name: 'two_windows', caption: 'Two windows', svg: '<svg viewBox="0 0 640 360"><rect width="640" height="360" fill="#e2e8f0"/><rect x="80" y="60" width="200" height="240" fill="#93c5fd"/><rect x="360" y="60" width="200" height="240" fill="#93c5fd"/></svg>' }] }),
        content: '',
        reasoning: '',
        model_used: 'claude-sonnet-4-6',
        usage: null,
        raw: null
      };
    }
  });
  assert.equal(failover2d.ok, true, '2D LLM synthesis must fail over to next live provider when 9router is ECONNREFUSED');
  assert.equal(triedUrls2d.length, 2, 'Must skip second model on dead 127.0.0.1:20128 baseUrl and immediately try live provider');

  const triedUrls3d: string[] = [];
  const failover3d = await visionSpec.generateSceneSpecFromPrompt('2 side windows', {
    targetResolver: () => multiProviderTargets,
    chatSender: async (target: { target_url: string; model: string }) => {
      triedUrls3d.push(`${target.target_url}:${target.model}`);
      if (target.target_url.includes('20128')) {
        const err = new Error('LLM endpoint http://127.0.0.1:20128/v1/chat/completions unreachable (ECONNREFUSED)') as Error & { networkFailure?: boolean };
        err.networkFailure = true;
        throw err;
      }
      return {
        text: JSON.stringify({
          name: 'TwoSideWindows',
          archetype: 'architecture',
          nodes: [
            { name: 'left_window_frame', geometry: { type: 'box', params: { width: 0.9, height: 1.2, depth: 0.12 } }, material: { type: 'physical', color: '#78350f', roughness: 0.5 }, transform: { position: [-0.6, 0.6, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
            { name: 'right_window_frame', geometry: { type: 'box', params: { width: 0.9, height: 1.2, depth: 0.12 } }, material: { type: 'physical', color: '#78350f', roughness: 0.5 }, transform: { position: [0.6, 0.6, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }
          ]
        }),
        content: '',
        reasoning: '',
        model_used: 'claude-sonnet-4-6',
        usage: null,
        raw: null
      };
    }
  });
  assert.equal(failover3d.source, 'prompt_synthesis', '3D LLM synthesis must fail over to next live provider when 9router is ECONNREFUSED');
  assert.equal(triedUrls3d.length, 2, '3D synthesis must skip second model on dead baseUrl and immediately try live provider');
  console.log('  ✓ 2D & 3D LLM synthesis, dead-endpoint failover, and fail-loud error surfacing verified for "2 side windows" and "glass eye"');

  // 40-scene batched 2D synthesis (5 batches x 8 scenes) + partial count rejection
  let batchIdx = 0;
  const batchedRes = await llm2d.synthesize2DScenesWithLlm({
    prompt: 'Two siblings travel across Japan',
    preset: 'character',
    shots: spec90s40.shots.map((s: { id: number; name: string }) => ({ id: `shot_${s.id}`, name: s.name })),
    targetResolver: () => [{ kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', apiKey: 'k', model: 'ag/gemini-3.8-flash-high' }],
    chatSender: async () => {
      const start = batchIdx * 8;
      batchIdx += 1;
      const scenes = Array.from({ length: 8 }, (_, k) => {
        const n = start + k + 1;
        const dx = (n * 7) % 120;
        return {
          name: `scene_${n}`,
          caption: `Scene ${n}`,
          svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><defs><linearGradient id="bg_${n}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1e293b"/><stop offset="100%" stop-color="#334155"/></linearGradient></defs><rect width="640" height="360" fill="url(#bg_${n})"/><path d="M0,260 Q180,230 360,255 T640,248 L640,360 L0,360 Z" fill="#0f172a"/><path d="M${210 + dx},130 C${225 + dx},95 ${275 + dx},95 ${290 + dx},130 L${302 + dx},275 L${198 + dx},275 Z" fill="#2563eb" stroke="#1a1a2e" stroke-width="2.5"/><path d="M${222 + dx},105 Q${250 + dx},68 ${278 + dx},105 C${282 + dx},125 ${272 + dx},142 ${250 + dx},144 C${228 + dx},142 ${218 + dx},125 ${222 + dx},105 Z" fill="#fde68a" stroke="#1a1a2e" stroke-width="2"/><path d="M${215 + dx},98 Q${250 + dx},54 ${285 + dx},100 L${278 + dx},82 Q${250 + dx},60 ${220 + dx},82 Z" fill="#1e293b" stroke="#1a1a2e" stroke-width="2"/><ellipse cx="${238 + dx}" cy="112" rx="4" ry="5" fill="#1a1a2e"/><ellipse cx="${262 + dx}" cy="112" rx="4" ry="5" fill="#1a1a2e"/><line x1="${230 + dx}" y1="185" x2="${272 + dx}" y2="210" stroke="#93c5fd" stroke-width="2"/><circle cx="${80 + dx}" cy="75" r="18" fill="#fbbf24"/></svg>`
        };
      });
      return { text: JSON.stringify({ scenes }), content: '', reasoning: '', model_used: 'mock-batch', usage: null, raw: null };
    }
  });
  assert.equal(batchedRes.ok, true, `40-scene batched LLM synthesis must succeed: ${batchedRes.error || ''}`);
  assert.equal(batchedRes.scenes.length, 40, 'Must collect all 40 distinct scenes across 5 batches');
  assert.equal(batchIdx, 5);

  const partialRes = await llm2d.synthesize2DScenesWithLlm({
    prompt: 'Two siblings travel across Japan',
    preset: 'character',
    shots: spec90s40.shots.slice(0, 10).map((s: { id: number; name: string }) => ({ id: `shot_${s.id}`, name: s.name })),
    targetResolver: () => [{ kind: '9router', target_url: 'http://127.0.0.1:20128/v1', baseUrl: 'http://127.0.0.1:20128/v1', apiKey: 'k', model: 'ag/gemini-3.8-flash-high' }],
    chatSender: async () => ({
      text: JSON.stringify({
        scenes: [
          {
            name: 'only_one',
            caption: 'Only one',
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#1e293b"/><path d="M0,260 Q180,230 360,255 T640,248 L640,360 L0,360 Z" fill="#0f172a"/><path d="M210,130 C225,95 275,95 290,130 L302,275 L198,275 Z" fill="#2563eb" stroke="#1a1a2e" stroke-width="2.5"/><path d="M222,105 Q250,68 278,105 C282,125 272,142 250,144 Z" fill="#fde68a" stroke="#1a1a2e" stroke-width="2"/><path d="M215,98 Q250,54 285,100 L278,82 Z" fill="#1e293b" stroke="#1a1a2e" stroke-width="2"/><circle cx="80" cy="75" r="18" fill="#fbbf24"/><ellipse cx="238" cy="112" rx="4" ry="5" fill="#1a1a2e"/><line x1="230" y1="185" x2="272" y2="210" stroke="#93c5fd" stroke-width="2"/></svg>'
          }
        ]
      }),
      content: '',
      reasoning: '',
      model_used: 'mock-partial',
      usage: null,
      raw: null
    })
  });
  assert.equal(partialRes.ok, false, 'Partial scene return (1/10) must fail loudly instead of silently truncating');

  console.log('\nAll test_yamanaka_prompt_art_pipeline tests passed successfully!');
}

main().catch((err) => {
  console.error('test_yamanaka_prompt_art_pipeline failed:', err);
  process.exit(1);
});
