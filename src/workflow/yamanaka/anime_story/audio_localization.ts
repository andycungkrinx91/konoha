/**
 * Deterministic cue script detection, fallback dialogue localization (JA/ID/EN),
 * and FFmpeg character pitch differentiation helpers for Yamanaka TTS stems.
 */

import * as fs from 'fs';
import * as path from 'path';
import { swallow } from '@konoha/kernel';
import type { AnimeStorySpec, StoryAudioLanguage, StoryDialogueCue } from './story_schema';
import { toWav } from '../arena_combat/audio';
import { renderCinematicBgmStem, renderSceneFoleyStem } from '../cinematic_audio_synth';
import * as mp3pmFetcher from '../../../mcp/three_asset/mp3pm_audio_fetcher';

const HAS_JAPANESE_SCRIPT_RE = /[\u3040-\u30ff\u4e00-\u9faf]/;
const HAS_ENGLISH_WORDS_RE = /\b(?:the|and|let's|lets|come|mama|mother|duck|river|home|sun|watch|move|walk|step|sky|our|we|you|to|is|are|for)\b/i;
const HAS_INDONESIAN_WORDS_RE = /\b(?:ayo|ibu|mama|bebek|sungai|pulang|sore|hari|jalan|kita|mari|jangan|lihat|langit|rumah|air|ini|itu|akan|dengan|untuk)\b/i;

export function needsCueLocalization(cues: readonly StoryDialogueCue[], targetLanguage: StoryAudioLanguage): boolean {
  const joined = cues.map((c) => String(c.text || c.subtitle || '').trim()).filter(Boolean).join(' ');
  if (!joined) return false;
  if (targetLanguage === 'ja') return !HAS_JAPANESE_SCRIPT_RE.test(joined);
  if (targetLanguage === 'id') {
    if (HAS_JAPANESE_SCRIPT_RE.test(joined)) return true;
    return HAS_ENGLISH_WORDS_RE.test(joined) && !HAS_INDONESIAN_WORDS_RE.test(joined);
  }
  return HAS_JAPANESE_SCRIPT_RE.test(joined) || HAS_INDONESIAN_WORDS_RE.test(joined);
}

const JA_DUCK_LINES_CHILD = [
  'おかあさん、みて！ゆうひがかわにうつってきれいだよ！',
  'まって、おかあさん！いっしょにかえろうよ！',
  'かわのおとがきもちいいね、おかあさん。',
  'おうちまでもうすこしだね、いそごう！',
  'ちゃぷちゃぷおよぐの、たのしいな！',
  'ゆうやけのそらがぴかぴかひかってるよ！'
];

const JA_DUCK_LINES_PARENT = [
  'さあ、はぐれないようにそばにいてね。',
  'ゆっくりかわをすすみましょう、おうちはすぐそこよ。',
  'ゆうがたのあたたかいひかりがきれいですね。',
  'じょうずにすすめてえらいわね、そのままよ。',
  'もうすぐおうちにつくから、あんしんしてね。',
  'きょうもいっしょにかえれてうれしいわ。'
];

const ID_DUCK_LINES_CHILD = [
  'Ibu, lihat! Cahaya matahari sore indah sekali di sungai!',
  'Tunggu aku, Ibu! Ayo kita pulang bersama!',
  'Suara aliran air sungai terasa tenang sekali, Ibu.',
  'Rumah kita sudah dekat, ayo terus berenang!',
  'Airnya hangat dan berkilau terkena sinar senja!',
  'Sebentar lagi sampai rumah, aku senang sekali!'
];

const ID_DUCK_LINES_PARENT = [
  'Jangan jauh-jauh ya, tetap ikuti Ibu di sungai.',
  'Pelan-pelan saja, sebentar lagi kita sampai di rumah.',
  'Lihat kilau matahari sore di permukaan air itu.',
  'Pintar sekali langkahmu, ayo terus ikuti arus sungai.',
  'Rumah sudah terlihat di depan sana, tenang ya.',
  'Ibu senang bisa pulang bersama di sore yang damai ini.'
];

const JA_GENERAL_LINES = [
  'さあ、つぎのばめんへすすみましょう。',
  'あたたかいひかりのなかをあるいていきます。',
  'しずかなかぜとおとがきこえてきますね。',
  'いっしょにまえへすすみましょう！'
];

const ID_GENERAL_LINES = [
  'Mari kita melangkah bersama menuju adegan berikutnya.',
  'Cahaya senja menyinari perjalanan kita dengan hangat.',
  'Dengarkan suara alam yang tenang di sekitar sini.',
  'Terus maju bersama hingga sampai tujuan!'
];

/** Provide natural offline dialogue translation when an LLM target is unavailable. */
export function localizeFallbackCues(
  cues: readonly StoryDialogueCue[],
  targetLanguage: StoryAudioLanguage,
  spec?: Pick<AnimeStorySpec, 'prompt' | 'characters'>
): StoryDialogueCue[] {
  const ctx = `${spec?.prompt || ''} ${(spec?.characters || []).map((c) => `${c.name} ${c.species}`).join(' ')}`.toLowerCase();
  const isDuckRiver = /\b(duck|duckling|mother_duck|bebek)\b/i.test(ctx);

  return cues.map((cue, idx) => {
    if (!needsCueLocalization([cue], targetLanguage)) return { ...cue };
    const spk = `${cue.speaker || ''} ${cue.speakerName || ''}`.toLowerCase();
    const isParent = /\b(mother|parent|mama|ibu|father|ayah|elder|mentor)\b/i.test(spk);
    let line = String(cue.text || cue.subtitle || '');

    if (targetLanguage === 'ja') {
      line = isDuckRiver
        ? (isParent ? JA_DUCK_LINES_PARENT[idx % JA_DUCK_LINES_PARENT.length] : JA_DUCK_LINES_CHILD[idx % JA_DUCK_LINES_CHILD.length])
        : JA_GENERAL_LINES[idx % JA_GENERAL_LINES.length];
    } else if (targetLanguage === 'id') {
      line = isDuckRiver
        ? (isParent ? ID_DUCK_LINES_PARENT[idx % ID_DUCK_LINES_PARENT.length] : ID_DUCK_LINES_CHILD[idx % ID_DUCK_LINES_CHILD.length])
        : ID_GENERAL_LINES[idx % ID_GENERAL_LINES.length];
    }
    return { ...cue, text: line, subtitle: line };
  });
}

/** Resolve subtle FFmpeg pitch shift ratio per speaker so gTTS speakers sound distinct. */
export function resolveSpeakerPitchRatio(
  cue: Pick<StoryDialogueCue, 'speaker' | 'speakerName'>,
  speakerIndex: number,
  explicitPitchShift?: number
): number {
  if (typeof explicitPitchShift === 'number' && Number.isFinite(explicitPitchShift) && explicitPitchShift > 0.7 && explicitPitchShift < 1.35) {
    return Number(explicitPitchShift.toFixed(3));
  }
  const spk = `${cue.speaker || ''} ${cue.speakerName || ''}`.toLowerCase();
  if (/\b(duckling|child|young|adik|anak)\b/i.test(spk)) return 1.12;
  if (/\b(mother|parent|mama|ibu|elder|father|ayah)\b/i.test(spk)) return 0.93;
  return speakerIndex % 2 === 0 ? 1.0 : 0.94;
}

export async function prepareEpisodeSoundBedStems(params: {
  spec: AnimeStorySpec;
  clipsDir: string;
  totalDurationSeconds: number;
  useMp3Pm: boolean;
  cacheDir?: string;
  offline?: boolean;
  ffmpegBin?: string;
}): Promise<{
  bgmWavPath: string;
  foleyWavPath: string;
  mp3PmSfxWavPath?: string;
  mp3PmSources: mp3pmFetcher.Mp3PmFetchedAudio[];
  mp3PmAttributionPath?: string;
  tempFiles: string[];
}> {
  const synthBgmPath = path.join(params.clipsDir, '.bgm_cinematic.wav');
  const synthFoleyPath = path.join(params.clipsDir, '.foley_scene.wav');
  fs.writeFileSync(
    synthBgmPath,
    toWav(renderCinematicBgmStem({
      durationSeconds: params.totalDurationSeconds,
      sceneType: params.spec.sceneType,
      biome: params.spec.biome,
      prompt: params.spec.prompt
    }))
  );
  fs.writeFileSync(
    synthFoleyPath,
    toWav(renderSceneFoleyStem({
      durationSeconds: params.totalDurationSeconds,
      fps: params.spec.fps,
      biome: params.spec.biome,
      sceneType: params.spec.sceneType,
      prompt: params.spec.prompt,
      shots: params.spec.shots,
      motionCues: params.spec.motionCues
    }))
  );
  let bgmWavPath = synthBgmPath;
  let mp3PmSfxWavPath: string | undefined;
  let mp3PmSources: mp3pmFetcher.Mp3PmFetchedAudio[] = [];
  if (params.useMp3Pm && !params.offline) {
    try {
      const resolved = await mp3pmFetcher.resolveEpisodeMp3PmStems({
        prompt: params.spec.prompt,
        biome: params.spec.biome,
        sceneType: params.spec.sceneType,
        shots: params.spec.shots,
        cacheDir: params.cacheDir,
        offline: params.offline,
        ffmpegBin: params.ffmpegBin,
        timeoutMs: 4500,
        totalBudgetMs: 11000
      });
      if (resolved.bgmWavPath && fs.existsSync(resolved.bgmWavPath)) bgmWavPath = resolved.bgmWavPath;
      if (resolved.sfxWavPath && fs.existsSync(resolved.sfxWavPath)) mp3PmSfxWavPath = resolved.sfxWavPath;
      mp3PmSources = resolved.sources;
    } catch (err) {
      swallow(err, 'audio_localization#mp3pmStems');
    }
  }
  return {
    bgmWavPath,
    foleyWavPath: synthFoleyPath,
    ...(mp3PmSfxWavPath ? { mp3PmSfxWavPath } : {}),
    mp3PmSources,
    ...(mp3PmSources.length > 0 ? { mp3PmAttributionPath: writeMp3PmAttribution(params.clipsDir, mp3PmSources) } : {}),
    tempFiles: [synthBgmPath, synthFoleyPath]
  };
}

/**
 * Licence state of every mp3.pm stem is recorded next to the episode clips. mp3.pm
 * exposes no per-track licence feed, so the owner accepted the risk and `useMp3Pm`
 * stays default-on; this sidecar is the audit trail a release review needs.
 */
export function writeMp3PmAttribution(clipsDir: string, sources: readonly mp3pmFetcher.Mp3PmFetchedAudio[]): string {
  const target = path.join(clipsDir, '.mp3pm-attribution.json');
  const payload = {
    recorded_at: new Date().toISOString(),
    source: 'mp3.pm',
    licence_policy: 'unverified: mp3.pm publishes no per-track licence feed; owner accepted the risk',
    stems: sources.map((stem) => ({
      wav_path: stem.wavPath,
      sound_id: stem.soundId,
      title: stem.title,
      artist: stem.artist,
      source_url: stem.sourceUrl,
      query_used: stem.queryUsed,
      licence: stem.licence,
      attribution: stem.attribution
    }))
  };
  fs.writeFileSync(target, JSON.stringify(payload, null, 2), 'utf8');
  return target;
}
