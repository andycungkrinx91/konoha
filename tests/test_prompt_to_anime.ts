#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const animeStory = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story'));
const chuninSearch = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'chunin_reference_search'));
const cacheMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'yamanaka_asset_cache'));
const serverMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'threlte_video_server'));
const rendererMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'threlte_video_renderer'));
const audioMaster = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'stem_audio_master'));

function createSolidPng(width = 16, height = 16) {
  const zlib = require('zlib');
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = 48;
      raw[px + 1] = 128;
      raw[px + 2] = 220;
      raw[px + 3] = 255;
    }
  }
  const crc32 = (buf) => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      crc ^= buf[i];
      for (let b = 0; b < 8; b += 1) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function makeMono22kWav(durationSec = 0.25, freqHz = 330) {
  const sampleRate = 22050;
  const frameCount = Math.max(1, Math.round(durationSec * sampleRate));
  const pcm = Buffer.alloc(frameCount * 2);
  for (let i = 0; i < frameCount; i += 1) {
    const sample = Math.sin((Math.PI * 2 * freqHz * i) / sampleRate) * 0.35;
    pcm.writeInt16LE(Math.round(sample * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function httpGetRaw(url) {
  return new Promise<ReturnType<typeof JSON.parse>>((resolve, reject) => {
    http.get(url, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

async function runTests() {
  console.log('Running test_prompt_to_anime.js...');

  const promptText = 'Kage and Chunin clash on a sunset village bridge with katana sparks, shoji study dialogue, and lantern market wind.';
  const compiled = animeStory.compilePromptToStorySpec(promptText);
  assert.strictEqual(animeStory.validateAnimeStorySpec(compiled).ok, true, 'Compiled AnimeStorySpec must validate');
  assert.strictEqual(compiled.aiImageGeneration, false);
  assert.ok(compiled.totalFrames >= 24, 'Default compiled episode must cover at least 1s');
  assert.ok(Array.isArray(compiled.assetQueries) && compiled.assetQueries.length >= 3);
  for (const q of compiled.assetQueries) {
    assert.strictEqual(/\b2d\b/i.test(q.query), false, `Query must stay free-role without '2d': ${q.query}`);
  }
  assert.ok(compiled.cues.some((c) => typeof c.text === 'string' && c.text.trim().length > 0), 'Compiled cues must carry subtitle text');
  console.log('  ✓ compiled AnimeStorySpec & dynamic assetQueries');

  const dynQuery = chuninSearch.buildDynamicSearchQuery({
    role: 'sfx_katana',
    kind: 'audio',
    query: 'katana sword clash',
    tags: ['anime', 'impact']
  });
  assert.strictEqual(/\b2d\b/i.test(dynQuery), false, 'buildDynamicSearchQuery must never append 2d');
  assert.ok(dynQuery.includes('katana'), 'Dynamic query must preserve prompt descriptor');

  assert.throws(() => animeStory.compilePromptToStorySpec(''), /non-empty|prompt/i);

  // Structured Pandoc multi-line Indonesian storyboard regression + non-combat dynamic scenes
  const idStoryboard = [
    '# Storyboard Konten: Adab Terhadap Orang Tua',
    '',
    '**Tema:** Ridha Orang Tua, Jalan Menuju Ridha Allah\\',
    '**Durasi:** 60--90 detik\\',
    '**Gaya visual:** Anime cinematic\\',
    '**Tone:** Emosional, inspiratif, edukatif',
    '',
    '## Storyboard',
    '',
    '  -----------------------------------------------------------------------',
    '  Scene             Visual dan Aksi   Narasi /          Arahan Shot',
    '                                      Voice-over',
    '  ----------------- ----------------- ----------------- -----------------',
    '  1\\. Opening ---   Seorang anak muda "Di zaman         Medium close-up;',
    '  Kehidupan Modern  sibuk bermain     sekarang, kita    pencahayaan',
    '                    ponsel dan kurang sering terlalu    dingin, suasana',
    '                    memperhatikan     sibuk... hingga   kamar modern.',
    '                    keadaan sekitar.  lupa pada orang',
    '                                      tua."',
    '',
    '  2\\. Orang Tua     Ayah dan ibu      "Padahal,         Close-up;',
    '  yang Selalu Ada   tersenyum hangat  merekalah yang    pencahayaan',
    '                    di rumah,         selalu ada dan    hangat dan',
    '                    menunjukkan kasih menyayangi kita   lembut.',
    '                    sayang sederhana. tanpa syarat."',
    '',
    '  3\\. Contoh Adab   Anak mendekat,    "Islam            Medium shot;',
    '  yang Baik         mencium tangan    mengajarkan kita  fokus pada gestur',
    '                    orang tua dengan  untuk selalu      hormat dan',
    '                    penuh hormat.     menghormati."     ekspresi.',
    '',
    '  4\\. Closing       Pemandangan       "Jaga adab,       Wide shot;',
    '                    masjid saat senja bahagiakan orang  cahaya matahari',
    '                    dengan pesan.     tua."             terbenam.',
    '  -----------------------------------------------------------------------'
  ].join('\n');
  const sbSpec = animeStory.compilePromptToStorySpec(idStoryboard);
  assert.strictEqual(animeStory.validateAnimeStorySpec(sbSpec).ok, true, 'Structured Indonesian storyboard must validate cleanly');
  assert.strictEqual(sbSpec.title, 'Adab Terhadap Orang Tua');
  assert.strictEqual(sbSpec.stage, 'art', 'Family/educational storyboard must stay in dynamic art mode (never ninja sprites)');
  assert.strictEqual(sbSpec.totalFrames, 90 * 24, '60--90 detik duration header must compile to 90s @ 24fps');
  assert.strictEqual(sbSpec.shots.length, 4, 'Must preserve exact 4 storyboard table rows');
  assert.strictEqual(sbSpec.cues.length, 4, 'Must preserve exact narration cue per storyboard row');
  assert.ok(sbSpec.cues[0].text.includes('Di zaman sekarang, kita sering terlalu sibuk'));
  assert.ok(sbSpec.cues[3].text.includes('Jaga adab, bahagiakan orang tua.'));
  assert.ok(sbSpec.shots[0].cameraAngle.includes('Medium close-up'));
  assert.ok(sbSpec.shots[3].cameraAngle.includes('Wide shot'));
  assert.notStrictEqual(sbSpec.shots[0].light, sbSpec.shots[1].light, 'Cold indoor opening and warm family scene must have distinct per-shot lighting');
  assert.strictEqual(sbSpec.shots.some((s) => s.sceneType === 'combat'), false, 'Non-combat storyboard must never classify shots as combat');
  assert.strictEqual(animeStory.hasStructuredStoryboard('Single short prompt'), false);
  console.log('  ✓ structured Pandoc storyboard parsing & dynamic non-combat scenes verified');

  const requestedUrls: ReturnType<typeof JSON.parse>[] = [];
  const mockFetch = async (url) => {
    requestedUrls.push(String(url));
    if (String(url).includes('api.openverse.org/v1/audio')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [{
            id: 'ov-aud-1',
            title: 'Anime Sword Soundboard Clip',
            creator: 'Soundboard User',
            foreign_landing_url: 'https://soundboard.example/katana',
            url: 'https://cdn.soundboard.example/katana.wav',
            license: 'by-nc-nd',
            license_version: '4.0'
          }]
        })
      };
    }
    if (String(url).includes('api.polyhaven.com/assets')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          kloofendal_sky: { name: 'Kloofendal Sunset Sky', type: 0, categories: ['sunset', 'sky'] }
        })
      };
    }
    if (String(url).includes('api.polyhaven.com/files/')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          hdri: { '1k': { hdr: { url: 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/kloofendal_1k.hdr' } } }
        })
      };
    }
    if (String(url).includes('api.openverse.org/v1/images')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              id: 'ov-img-nc',
              title: 'Restricted NC Backdrop',
              creator: 'Restricted Creator',
              foreign_landing_url: 'https://openverse.org/photos/nc',
              url: 'https://cdn.example/nc.jpg',
              license: 'by-nc',
              license_version: '4.0'
            },
            {
              id: 'ov-img-cc0',
              title: 'Village Lantern Street Plate',
              creator: 'Commons Artist',
              foreign_landing_url: 'https://openverse.org/photos/cc0',
              url: 'https://cdn.example/village.png',
              license: 'cc0',
              license_version: '1.0'
            }
          ]
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const discovered = await chuninSearch.discoverInternetAssets([
    { role: 'sfx_katana', kind: 'audio', query: 'katana clash impact' },
    { role: 'voice_kage', kind: 'voice', query: 'Kage command dialogue' },
    { role: 'backdrop_village', kind: 'backdrop', query: 'village lantern street' }
  ], { fetchFn: mockFetch, maxResultsPerIntent: 2 });

  assert.strictEqual(requestedUrls.some((u) => /\b2d\b/i.test(u)), false, 'Outbound discovery URLs must never inject 2d');
  const audioOut = discovered.filter((d) => d.assetKind === 'audio' || d.assetKind === 'voice');
  assert.ok(audioOut.length >= 2, 'Audio and voice discovery must succeed without license rejection');
  const visualOut = discovered.filter((d) => d.assetKind === 'visual');
  assert.ok(visualOut.some((v) => v.title.includes('Village Lantern')), 'Editable CC0 visual backdrop must pass');
  assert.strictEqual(visualOut.some((v) => v.title.includes('Restricted NC')), false, 'NC visual backdrop must be rejected');
  console.log('  ✓ chunin unrestricted audio/voice + visual license gate');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_prompt_anime_'));
  try {
    const cacheRoot = path.join(tmpDir, 'cache');
    const rawPngPath = path.join(tmpDir, 'backdrop.png');
    const rawWavPath = path.join(tmpDir, 'katana.wav');
    fs.writeFileSync(rawPngPath, createSolidPng(16, 16));
    fs.writeFileSync(rawWavPath, makeMono22kWav(0.25, 440));

    const cachedVisual = await cacheMod.cacheVisualAsset(rawPngPath, { cacheDir: cacheRoot });
    const cachedAudio = await cacheMod.cacheAndNormalizeAudio(rawWavPath, { cacheDir: cacheRoot });
    assert.ok(cachedVisual.loopbackUrl.startsWith('/cached-assets/'));
    assert.ok(fs.existsSync(cachedVisual.filePath));
    assert.strictEqual(cachedAudio.sampleRate, 44100);
    assert.strictEqual(cachedAudio.channels, 2);
    assert.strictEqual(cachedAudio.codec, 'pcm_s16le');

    const previewSrv = await serverMod.startEpisodePreviewServer({
      cacheDir: cacheMod.resolveVisualCacheDir(cacheRoot)
    });
    try {
      const port = previewSrv.server.address().port;
      const okAsset = await httpGetRaw(`http://127.0.0.1:${port}${cachedVisual.loopbackUrl}`);
      assert.strictEqual(okAsset.status, 200);
      assert.strictEqual(okAsset.body[0], 0x89);
      const traversalRes = await httpGetRaw(`http://127.0.0.1:${port}/cached-assets/../../package.json`);
      assert.strictEqual(traversalRes.status, 404);
    } finally {
      await serverMod.closeEpisodeResources(null, previewSrv.server);
    }
    console.log('  ✓ local cache & loopback /cached-assets verified');

    const searchAdapter = chuninSearch.createChuninSearchAdapter({
      fetchFn: mockFetch,
      offlineFixtures: [
        {
          role: 'environment_skybox',
          title: 'Sunset Sky HDRI',
          creator: 'Poly Haven',
          sourceUrl: 'https://polyhaven.com/a/kloofendal',
          assetUrl: 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/kloofendal_1k.hdr',
          license: 'CC0 1.0',
          attribution: 'Sunset Sky by Poly Haven (CC0 1.0)',
          editable: true,
          suitability: 'Equirectangular sunset skybox',
          assetKind: 'visual'
        },
        {
          role: 'backdrop_plate',
          title: 'Cached Village Backdrop',
          creator: 'Konoha Commons',
          sourceUrl: 'https://commons.wikimedia.org/wiki/File:Village.png',
          assetUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Village.png',
          license: 'CC0 1.0',
          attribution: 'Village Plate (CC0 1.0)',
          editable: true,
          suitability: 'Village bridge backdrop plate',
          assetKind: 'visual'
        },
        {
          role: 'sfx_action',
          title: 'Soundboard Katana Swing',
          creator: 'Web Soundboard',
          sourceUrl: 'https://soundboard.example/swing',
          assetUrl: cachedAudio.filePath,
          license: 'BBC RemArc',
          attribution: 'Soundboard SFX',
          editable: false,
          suitability: 'Action swing SFX',
          assetKind: 'audio'
        },
        {
          role: 'bgm_theme',
          title: 'Anime Duel Score',
          creator: 'Web Archive',
          sourceUrl: 'https://archive.org/details/duel-bgm',
          assetUrl: cachedAudio.filePath,
          license: 'Pixabay License',
          attribution: 'Duel BGM',
          editable: false,
          suitability: 'Duel background music',
          assetKind: 'audio'
        },
        {
          role: 'voice_01_protagonist',
          title: 'Protagonist Voice Clip',
          creator: 'Anime Voice Board',
          sourceUrl: 'https://soundboard.example/voice',
          assetUrl: cachedAudio.filePath,
          license: 'Unknown',
          attribution: 'Voice Clip',
          editable: false,
          suitability: 'Character dialogue cue',
          assetKind: 'voice'
        }
      ]
    });

    const outDir = path.join(tmpDir, 'render-out');
    const audioAdapter = audioMaster.createSaiAudioMasterAdapter({ outDir });
    const visualAdapter = rendererMod.createSaiVisualRenderAdapter({
      outDir,
      width: 128,
      height: 72,
      computeMode: 'cpu',
      cacheDir: cacheMod.resolveVisualCacheDir(cacheRoot)
    });

    const app = animeStory.buildAnimeStoryGraph({
      compilePrompt: async (p) => {
        const base = animeStory.compilePromptToStorySpec(p, { durationSeconds: 4, fps: 24 });
        const leadActor = base.characters[0]?.id || '01_protagonist';
        return {
          ...base,
          totalFrames: 4,
          shots: [{ ...base.shots[0], a: 0, b: 4 }],
          cues: [{ id: 'sub_1', speaker: leadActor, start: 0, end: 0.16, text: 'Hold the gate.', subtitle: 'Hold the gate.' }],
          motionCues: [{ id: 'm_1', actor: leadActor, motion: 'dash', start: 0, end: 0.16 }],
          cameraRail: undefined,
          skyboxUrl: cachedVisual.loopbackUrl,
          backdropPlates: [{
            id: 'plate-village',
            url: cachedVisual.loopbackUrl,
            x: 0,
            y: 1.2,
            z: -24,
            width: 18,
            height: 9,
            parallaxFactor: 0.12
          }]
        };
      },
      discoverAssets: (st) => searchAdapter('chunin_reference_search', st),
      masterAudio: audioAdapter,
      renderVisual: visualAdapter
    });

    const runResult = await app.invoke(
      { threadId: 'prompt_to_anime_e2e', prompt: promptText, soundLanguage: 'ja', translateTo: 'id' },
      { configurable: { thread_id: 'prompt_to_anime_e2e' } }
    );

    assert.strictEqual(runResult.deliveryStatus, 'delivered_pending_human_signoff');
    assert.ok(runResult.masterAudioPath && fs.existsSync(runResult.masterAudioPath), 'Mastered mix.wav must exist');
    assert.strictEqual(fs.readFileSync(runResult.masterAudioPath).subarray(0, 4).toString('ascii'), 'RIFF');
    assert.ok(runResult.renderedVideoPath && fs.existsSync(runResult.renderedVideoPath), 'Rendered episode.mp4 must exist');
    assert.ok(fs.readFileSync(runResult.renderedVideoPath).subarray(0, 16).includes(Buffer.from('ftyp')));
    assert.ok(runResult.contactFrames.includes(0) && runResult.contactFrames.includes(3));
    console.log('  ✓ e2e prompt-to-anime graph render + sidechain mix verified');

    const failCheckApp = animeStory.buildAnimeStoryGraph();
    const blockedVisualRun = await failCheckApp.invoke(
      {
        threadId: 'prompt_blocked_visual',
        storySpec: compiled,
        references: [{
          role: 'backdrop',
          title: 'NC Visual',
          creator: 'Unknown',
          sourceUrl: 'https://example.org/img',
          assetUrl: 'https://example.org/img.png',
          license: 'CC-BY-NC 4.0',
          attribution: 'None',
          editable: true,
          suitability: 'Should be rejected for visual NC license',
          assetKind: 'visual'
        }]
      },
      { configurable: { thread_id: 'prompt_blocked_visual' } }
    );
    assert.strictEqual(blockedVisualRun.errorClass, 'invalid_reference_license');
    assert.strictEqual(blockedVisualRun.deliveryStatus, 'failed_invalid_reference');

    const badLangRun = await failCheckApp.invoke(
      { threadId: 'prompt_bad_lang', prompt: promptText, soundLanguage: 'xx' },
      { configurable: { thread_id: 'prompt_bad_lang' } }
    );
    assert.strictEqual(badLangRun.deliveryStatus, 'failed_invalid_input');

    // Auto options and generic world fallback stay creative without village_bridge or petals bias
    const promptWorldSpec = animeStory.compilePromptToStorySpec('Clockwork owl hovering over lanternless copper canyons', {
      biome: 'auto',
      sceneType: 'auto',
      lightingPreset: 'auto',
      vfxTheme: 'auto',
    });
    assert.strictEqual(promptWorldSpec.biome, 'desert_dunes');
    const freeWorldSpec = animeStory.compilePromptToStorySpec('Geometric glass prism refracting prism rays', {
      biome: 'auto',
      sceneType: 'auto',
      lightingPreset: 'auto',
      vfxTheme: 'auto',
    });
    assert.strictEqual(freeWorldSpec.biome, 'prompt_world');
    assert.strictEqual(freeWorldSpec.threlteStage?.vfxTheme, 'ambient');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('test_prompt_to_anime.js PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
