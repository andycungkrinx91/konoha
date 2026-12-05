/**
 * Selectable audio language, dubbing, voice mapping, and SSE audio track status helpers
 * for Yamanaka Creative Studio (pure TypeScript; directly testable in Node).
 */
export type YamanakaAudioLanguage = 'ja' | 'en' | 'id';
export type YamanakaDubLanguage = 'none' | 'id' | 'en' | 'ja';
export type YamanakaAudioEngine = 'edge-tts' | 'piper';

export interface YamanakaVoiceOption {
  id: string;
  label: string;
  language: YamanakaAudioLanguage;
  engine: YamanakaAudioEngine;
}

export interface YamanakaAudioJobState {
  statusText: string;
  cuesSynthesized: number;
  mixReady: boolean;
  dubReady: boolean;
  mixUrl: string | null;
  dubUrl: string | null;
}

export const AUDIO_LANGUAGE_OPTIONS: ReadonlyArray<{ id: YamanakaAudioLanguage; label: string }> = [
  { id: 'en', label: 'English' },
  { id: 'id', label: 'Indonesian' },
  { id: 'ja', label: 'Japanese' }
];

export const DUB_LANGUAGE_OPTIONS: ReadonlyArray<{ id: YamanakaDubLanguage; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'id', label: 'Indonesian' },
  { id: 'en', label: 'English' },
  { id: 'ja', label: 'Japanese' }
];

export const AUDIO_ENGINE_OPTIONS: ReadonlyArray<{ id: YamanakaAudioEngine; label: string }> = [
  { id: 'edge-tts', label: 'Edge Neural TTS' },
  { id: 'piper', label: 'Piper Local' }
];

export const VOICE_PRESET_OPTIONS: ReadonlyArray<YamanakaVoiceOption> = [
  { id: 'en-US-AriaNeural', label: 'Aria (Warm Lead)', language: 'en', engine: 'edge-tts' },
  { id: 'en-US-GuyNeural', label: 'Guy (Baritone)', language: 'en', engine: 'edge-tts' },
  { id: 'id-ID-GadisNeural', label: 'Gadis (Expressive)', language: 'id', engine: 'edge-tts' },
  { id: 'id-ID-ArdiNeural', label: 'Ardi (Narrator)', language: 'id', engine: 'edge-tts' },
  { id: 'ja-JP-NanamiNeural', label: 'Nanami (Bright Lead)', language: 'ja', engine: 'edge-tts' },
  { id: 'ja-JP-KeitaNeural', label: 'Keita (Youth Lead)', language: 'ja', engine: 'edge-tts' },
  { id: 'piper-en-amy', label: 'Piper Amy (Local)', language: 'en', engine: 'piper' },
  { id: 'piper-id-news', label: 'Piper ID (Local)', language: 'id', engine: 'piper' },
  { id: 'piper-ja-kokoro', label: 'Piper Kokoro (Local)', language: 'ja', engine: 'piper' }
];

export function resolveAudioPayloadFields(opts: {
  audioLanguage?: YamanakaAudioLanguage;
  dubLanguage?: YamanakaDubLanguage;
  voiceMap?: Record<string, string>;
  audioEngine?: YamanakaAudioEngine;
}): {
  audioLanguage?: YamanakaAudioLanguage;
  dubLanguage?: YamanakaDubLanguage;
  voiceMap?: Record<string, string>;
  audioEngine?: YamanakaAudioEngine;
  soundLanguage?: string;
  translateTo?: string;
} {
  const cleanVoiceMap: Record<string, string> = {};
  if (opts.voiceMap && typeof opts.voiceMap === 'object') {
    for (const [k, v] of Object.entries(opts.voiceMap)) {
      if (typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim()) {
        cleanVoiceMap[k.trim()] = v.trim();
      }
    }
  }
  const hasVoices = Object.keys(cleanVoiceMap).length > 0;
  return {
    ...(opts.audioLanguage ? { audioLanguage: opts.audioLanguage, soundLanguage: opts.audioLanguage } : {}),
    ...(opts.dubLanguage
      ? { dubLanguage: opts.dubLanguage, ...(opts.dubLanguage !== 'none' ? { translateTo: opts.dubLanguage } : {}) }
      : {}),
    ...(hasVoices ? { voiceMap: cleanVoiceMap } : {}),
    ...(opts.audioEngine ? { audioEngine: opts.audioEngine } : {})
  };
}

export function parseAudioSseProgress(
  data: Record<string, unknown>,
  prev?: YamanakaAudioJobState | null
): YamanakaAudioJobState | null {
  const ev = String(data?.event || '').trim();
  const base: YamanakaAudioJobState = prev ? { ...prev } : {
    statusText: '',
    cuesSynthesized: 0,
    mixReady: false,
    dubReady: false,
    mixUrl: null,
    dubUrl: null
  };
  const pickUrl = (...vals: unknown[]): string | null => {
    const found = vals.find(
      (v) => typeof v === 'string' && /^(?:https?:\/\/|\/api\/|blob:)/.test(v.trim())
    );
    return typeof found === 'string' ? found.trim() : null;
  };
  if (ev === 'audio_cue_synthesized') {
    const count = base.cuesSynthesized + 1;
    const speaker = typeof data.speaker === 'string' && data.speaker.trim() ? ` (${data.speaker.trim()})` : '';
    return { ...base, cuesSynthesized: count, statusText: `Synthesized voice cue #${count}${speaker}` };
  }
  if (ev === 'audio_mix_ready') {
    const mixUrl = pickUrl(data.mix_url, data.mixUrl, data.audio_url, data.audioUrl, data.url, base.mixUrl);
    return { ...base, mixReady: true, mixUrl, statusText: 'Mixed audio track ready (mix.wav)' };
  }
  if (ev === 'audio_dub_ready') {
    const dubUrl = pickUrl(data.dub_audio_url, data.dubAudioUrl, data.audio_url, data.audioUrl, data.url, base.dubUrl);
    const lang = typeof data.dubLanguage === 'string' && data.dubLanguage.trim() ? ` (${data.dubLanguage.trim().toUpperCase()})` : '';
    return { ...base, dubReady: true, dubUrl, statusText: `Translated dub audio ready${lang}` };
  }
  if (ev === 'job_completed' || ev === 'completed') {
    const mixUrl = pickUrl(data.mix_url, data.mixUrl, data.audio_url, data.audioUrl, base.mixUrl);
    const dubUrl = pickUrl(data.dub_audio_url, data.dubAudioUrl, base.dubUrl);
    if (!mixUrl && !dubUrl && !base.mixReady && !base.dubReady) return prev || null;
    return {
      ...base,
      mixReady: base.mixReady || Boolean(mixUrl),
      dubReady: base.dubReady || Boolean(dubUrl),
      mixUrl,
      dubUrl,
      statusText: dubUrl ? 'Audio mix and dub track ready' : 'Audio mix ready'
    };
  }
  return prev || null;
}
