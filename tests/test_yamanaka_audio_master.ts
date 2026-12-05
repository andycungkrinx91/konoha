#!/usr/bin/env node
'use strict';

/**
 * Verifies real multi-speaker speech synthesis (`edge-tts` + `piper` fallback),
 * batch LLM cue translation (`translateCues`), FFmpeg `adelay`/`amix`/`loudnorm`
 * mixing (`mix.wav` + `dub_<lang>.wav`), AnimeStorySpec audio schema validation, and
 * strict/error paths.
 */

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { writeFakeCli } = require('./helpers/fake_cli.ts');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const { compilePromptToStorySpec, validateAnimeStorySpec } = require(
  path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story')
);
const audioMaster = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'anime_story', 'audio_master'));
const arenaAudio = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'arena_combat', 'audio'));

function makeToneWavBuffer(freqHz = 330, durationSec = 0.25): Buffer {
  const sampleRate = 44100;
  const frames = Math.max(1, Math.round(sampleRate * durationSec));
  const buf = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i += 1) {
    const val = Math.sin((Math.PI * 2 * freqHz * i) / sampleRate) * 0.35;
    buf[i * 2] = val;
    buf[i * 2 + 1] = val;
  }
  return arenaAudio.toWav(buf);
}

function assertValidStereoPcmWav(filePath: string): void {
  const raw = fs.readFileSync(filePath);
  assert.ok(raw.length > 44, `Expected non-empty WAV at ${filePath}`);
  assert.strictEqual(raw.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.strictEqual(raw.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.strictEqual(raw.readUInt16LE(20), 1);
  assert.strictEqual(raw.readUInt16LE(22), 2);
  assert.strictEqual(raw.readUInt32LE(24), 44100);
}

function createFakeTtsClis(binDir: string, logFile: string): { edgeBin: string; piperBin: string; fakeWavBytes: Buffer } {
  const wavFixturePath = path.join(path.dirname(binDir), 'fixture_voice.wav');
  const fakeWavBytes = makeToneWavBuffer(440, 0.22);
  fs.writeFileSync(wavFixturePath, fakeWavBytes);

  const edgeBin = writeFakeCli(binDir, 'edge-tts', {
    nodeScript: `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: 'edge-tts', args }) + '\\n');
if (process.env.MOCK_EDGE_FAIL === '1') {
  process.stderr.write('Simulated edge-tts network error\\n');
  process.exit(1);
}
const outIdx = args.indexOf('--write-media');
if (outIdx === -1 || !args[outIdx + 1]) process.exit(2);
fs.copyFileSync(${JSON.stringify(wavFixturePath)}, args[outIdx + 1]);
`
  });

  const piperBin = writeFakeCli(binDir, 'piper', {
    nodeScript: `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
let stdinText = '';
process.stdin.on('data', (d) => { stdinText += d.toString('utf8'); });
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: 'piper', args, stdinText: stdinText.trim() }) + '\\n');
  if (process.env.MOCK_PIPER_FAIL === '1') {
    process.stderr.write('Simulated piper failure\\n');
    process.exit(1);
  }
  const fIdx = args.indexOf('-f');
  if (fIdx === -1 || !args[fIdx + 1]) process.exit(2);
  fs.copyFileSync(${JSON.stringify(wavFixturePath)}, args[fIdx + 1]);
});
`
  });

  return { edgeBin, piperBin, fakeWavBytes };
}

async function main(): Promise<void> {
  console.log('Running test_yamanaka_audio_master...');
  const qaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-yamanaka-audio-'));
  const binDir = path.join(qaRoot, 'bin');
  const outDir = path.join(qaRoot, 'job_out');
  const callLog = path.join(qaRoot, 'tts_calls.jsonl');
  const prevOffline = process.env.KONOHA_OFFLINE;

  try {
    // Schema & prompt compiler validation for selectable audio fields
    const compiled = compilePromptToStorySpec('Two siblings walk by a river at dawn for 8 seconds', {
      durationSeconds: 8,
      shotCount: 4,
      fps: 24,
      audioLanguage: 'en',
      dubLanguage: 'id',
      audioEngine: 'edge-tts',
      voiceMap: { sibling_a: 'en-US-AriaNeural', sibling_b: 'en-US-GuyNeural' }
    });
    assert.ok(compiled.cues.length >= 2, '8s 4-shot prompt must produce at least 2 dialogue cues');
    assert.strictEqual(compiled.audioLanguage, 'en');
    assert.strictEqual(compiled.dubLanguage, 'id');
    assert.strictEqual(compiled.audioEngine, 'edge-tts');
    assert.deepStrictEqual(compiled.voiceMap, { sibling_a: 'en-US-AriaNeural', sibling_b: 'en-US-GuyNeural' });
    assert.strictEqual(validateAnimeStorySpec(compiled).ok, true);
    assert.strictEqual(validateAnimeStorySpec({ ...compiled, audioLanguage: 'zz' as any }).ok, false);
    assert.strictEqual(validateAnimeStorySpec({ ...compiled, dubLanguage: 'fr' as any }).ok, false);
    assert.strictEqual(validateAnimeStorySpec({ ...compiled, audioEngine: 'unknown' as any }).ok, false);
    assert.strictEqual(validateAnimeStorySpec({ ...compiled, voiceMap: { s1: 'bad\nvoice' } }).ok, false);

    // Voice map resolution and batch LLM translation (plus strict error path)
    assert.strictEqual(
      audioMaster.resolveCueVoice({ speaker: 'hero', speakerName: 'Hero' }, 'ja', 'edge-tts', { hero: 'ja-JP-KeitaNeural' }, 0),
      'ja-JP-KeitaNeural'
    );
    assert.strictEqual(
      audioMaster.resolveCueVoice({ speaker: 'hero', speakerName: 'Hero' }, 'id', 'piper', undefined, 0),
      'piper-id-news'
    );

    const noopTr = await audioMaster.translateCues(compiled.cues, 'en', 'en', { strict: true });
    assert.strictEqual(noopTr.translated, false);

    const translatedRes = await audioMaster.translateCues(compiled.cues.slice(0, 2), 'en', 'id', {
      targetResolver: () => [{ kind: 'custom', target_url: 'http://127.0.0.1:9/v1', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-tr' }],
      chatSender: async () => {
        const translations: Record<string, string> = {};
        for (const c of compiled.cues.slice(0, 2)) {
          translations[c.id] = `Dialog ID: ${c.id}`;
        }
        return { text: JSON.stringify({ translations }), content: '', reasoning: '', model_used: 'mock-tr', usage: null, raw: null };
      }
    });
    assert.strictEqual(translatedRes.translated, true);
    assert.strictEqual(translatedRes.cues[0].text, `Dialog ID: ${compiled.cues[0].id}`);

    await assert.rejects(
      () => audioMaster.translateCues(compiled.cues.slice(0, 1), 'en', 'id', { strict: true, targetResolver: () => [] }),
      /No LLM chat target configured/
    );

    // Edge-TTS, Piper fallback, offline bypass, and strict failures via fake_cli
    const { edgeBin, piperBin } = createFakeTtsClis(binDir, callLog);
    const clipsDir = path.join(outDir, 'clips');
    const c1 = compiled.cues[0];

    delete process.env.KONOHA_OFFLINE;
    const edgeRes = await audioMaster.synthesizeCueAudio(c1, {
      language: 'id',
      engine: 'edge-tts',
      voiceMap: { [c1.speaker]: 'id-ID-ArdiNeural' },
      outDir: clipsDir,
      edgeTtsBin: edgeBin,
      piperBin,
      strict: true
    });
    assert.strictEqual(edgeRes.engineUsed, 'edge-tts');
    assert.strictEqual(edgeRes.voice, 'id-ID-ArdiNeural');
    assertValidStereoPcmWav(edgeRes.wavPath);

    // Edge-TTS failure -> falls back to Piper cleanly
    process.env.MOCK_EDGE_FAIL = '1';
    try {
      const piperFallback = await audioMaster.synthesizeCueAudio(c1, {
        language: 'ja',
        engine: 'edge-tts',
        outDir: clipsDir,
        edgeTtsBin: edgeBin,
        piperBin,
        strict: true
      });
      assert.strictEqual(piperFallback.engineUsed, 'piper');
      assertValidStereoPcmWav(piperFallback.wavPath);
    } finally {
      delete process.env.MOCK_EDGE_FAIL;
    }

    // Offline mode forces Piper directly without invoking edge-tts
    const countBeforeOffline = fs.readFileSync(callLog, 'utf8').trim().split(/\r?\n/).length;
    process.env.KONOHA_OFFLINE = '1';
    const offlinePiper = await audioMaster.synthesizeCueAudio(c1, {
      language: 'en',
      engine: 'edge-tts',
      outDir: clipsDir,
      edgeTtsBin: edgeBin,
      piperBin,
      strict: true
    });
    assert.strictEqual(offlinePiper.engineUsed, 'piper');
    const offlineCalls = fs.readFileSync(callLog, 'utf8').trim().split(/\r?\n/).slice(countBeforeOffline).map((l: string) => JSON.parse(l));
    assert.strictEqual(offlineCalls.some((c: { bin: string }) => c.bin === 'edge-tts'), false);

    // Both TTS engines failing with strict:true raises explicit error
    process.env.MOCK_EDGE_FAIL = '1';
    process.env.MOCK_PIPER_FAIL = '1';
    await assert.rejects(
      () => audioMaster.synthesizeCueAudio(c1, {
        language: 'en',
        engine: 'edge-tts',
        outDir: clipsDir,
        edgeTtsBin: edgeBin,
        piperBin,
        offline: false,
        strict: true
      }),
      /TTS synthesis failed/
    );
    delete process.env.MOCK_EDGE_FAIL;
    delete process.env.MOCK_PIPER_FAIL;
    delete process.env.KONOHA_OFFLINE;

    // End-to-end masterEpisodeAudio with real ffmpeg mix.wav and dub_id.wav
    const synthEvents: Array<{ cueId: string; language: string; engine: string }> = [];
    const dubEvents: Array<{ dubLanguage: string; dubPath: string }> = [];
    const miniSpec = {
      ...compiled,
      fps: 24,
      totalFrames: 96,
      shots: [{ id: 1, name: 'open', a: 0, b: 96, light: 'day' }],
      cues: [
        { id: 'c1', speaker: compiled.characters[0].id, speakerName: compiled.characters[0].name, start: 0.2, end: 1.5, text: 'Good morning by the river.' },
        { id: 'c2', speaker: compiled.characters[compiled.characters.length - 1].id, start: 1.8, end: 3.4, text: 'Let us cross the bridge together.' }
      ],
      motionCues: []
    };

    const masterRes = await audioMaster.masterEpisodeAudio(miniSpec, outDir, {
      audioLanguage: 'en',
      dubLanguage: 'id',
      audioEngine: 'edge-tts',
      edgeTtsBin: edgeBin,
      piperBin,
      targetResolver: () => [{ kind: 'custom', target_url: 'http://127.0.0.1:9/v1', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'mock-tr' }],
      chatSender: async () => ({
        text: JSON.stringify({ translations: { c1: 'Selamat pagi di tepi sungai.', c2: 'Ayo kita seberangi jembatan bersama.' } }),
        content: '', reasoning: '', model_used: 'mock-tr', usage: null, raw: null
      }),
      onCueSynthesized: (ev: { cueId: string; language: string; engine: string }) => synthEvents.push(ev),
      onDubReady: (ev: { dubLanguage: string; dubPath: string }) => dubEvents.push(ev)
    });

    assert.strictEqual(masterRes.masterAudioPath, path.join(outDir, 'mix.wav'));
    assert.strictEqual(masterRes.dubAudioPath, path.join(outDir, 'dub_id.wav'));
    assertValidStereoPcmWav(masterRes.masterAudioPath);
    assertValidStereoPcmWav(masterRes.dubAudioPath);
    assert.strictEqual(synthEvents.length, 4);
    assert.strictEqual(dubEvents.length, 1);

    // buildMasterMix fails loudly when ffmpeg exits non-zero
    await assert.rejects(
      () => audioMaster.buildMasterMix([{ cue: miniSpec.cues[0], wavPath: masterRes.cueAudioPaths[0] }], {
        outDir,
        outputFileName: 'bad_mix.wav',
        totalDurationSeconds: 2,
        ffmpegRunner: async () => { throw new Error('Simulated ffmpeg failure'); }
      }),
      /Simulated ffmpeg failure/
    );

    console.log('\n✔ test_yamanaka_audio_master PASSED\n');
  } finally {
    if (prevOffline === undefined) delete process.env.KONOHA_OFFLINE;
    else process.env.KONOHA_OFFLINE = prevOffline;
    tryRmSyncWithRetry(qaRoot, {
      recursive: true,
      force: true,
      maxRetries: 10,
      ignoreRetryablePlatforms: ['win32'],
      label: 'test_yamanaka_audio_master'
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
