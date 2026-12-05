/**
 * Asset, parallax backdrop plate, deterministic subtitle cue normalization,
 * and recursive Three.js GPU tree disposal helpers for Threlte episodes.
 */
import type * as THREE from 'three';

export interface BackdropPlateSpec {
  id: string;
  url: string;
  z: number;
  width: number;
  height: number;
  x?: number;
  y?: number;
  parallaxFactor: number;
  opacity?: number;
}

export interface SubtitleCueSpec {
  id?: string;
  speaker?: string;
  text: string;
  startSec: number;
  endSec: number;
}

export interface SubtitleNormalizeOptions {
  characterMap?: ReadonlyMap<string, string>;
  fallbackCast?: ReadonlyArray<string>;
  prompt?: string;
  llmScenes?: ReadonlyArray<Record<string, unknown>>;
  shots?: ReadonlyArray<{ startSec?: number; endSec?: number; description?: string; caption?: string; dialogue?: string }>;
}

export interface ResolvedCharacterDisplay {
  id: string;
  name: string;
}

export interface ActiveSubtitleState {
  speaker?: string;
  text: string;
}

export interface NormalizedMotionCue {
  id: string;
  actor: string;
  motion: string;
  startSec: number;
  endSec: number;
}

export interface SliceableCameraKeyframe {
  frame?: number;
  position: [number, number, number];
  target: [number, number, number];
  dutchDeg?: number;
  fov?: number;
}

export interface SliceableCameraRail {
  keyframes: SliceableCameraKeyframe[];
  easing?: 'linear' | 'quintic';
  dutchDeg?: number;
  fov?: number;
  trauma?: number;
}

const HIGH_ENERGY_CUE_RE = /(impact|clash|strike|explosion|flash|burst|shatter|smash|finisher|ult)/i;
const GENERIC_ACTOR_ID_RE = /^(?:0?\d+[_-]?(?:lead|companion|protagonist|counterpart|rival|hero|support)|speaker[_-]?[a-z0-9]+|char(?:acter)?[_-]?\d+|npc[_-]?\d+|actor[_-]?\d+|lead|companion|default|narrator)$/i;
const STOCK_FILLER_LINE_RE = /^(?:the light looks calm today\.?|take a moment before we begin\.?|everything is in place\.?|until next time\.?|let us begin\.?|stay focused and move forward\.?|we are ready when you are\.?)$/i;

export function isGenericActorIdentifier(value: unknown): boolean {
  const s = typeof value === 'string' ? value.trim() : '';
  return !s || GENERIC_ACTOR_ID_RE.test(s);
}

export function isStockFillerLine(value: unknown): boolean {
  const s = typeof value === 'string' ? value.trim() : '';
  return Boolean(s && STOCK_FILLER_LINE_RE.test(s));
}

export function inferPromptCastNames(prompt = ''): string[] {
  const p = prompt.trim();
  if (/(?:kakak\s+beradik|kakak\s*(?:&|dan|and)\s*adik)/i.test(p) || (/\b(?:kakak|abang|mbak)\b/i.test(p) && /\badik\b/i.test(p))) {
    return ['Kakak', 'Adik'];
  }
  if (/\b(?:kakak|adik|saudara)\b/i.test(p)) return ['Kakak', 'Adik'];
  if (/\b(?:brothers?)\b/i.test(p)) return ['Older Brother', 'Younger Brother'];
  if (/\b(?:sisters?)\b/i.test(p)) return ['Older Sister', 'Younger Sister'];
  if (/\b(?:siblings?|twins?|kembar)\b/i.test(p)) return ['Elder Sibling', 'Younger Sibling'];
  if (/\b(?:couriers?|messengers?)\b/i.test(p)) return ['Lead Courier', 'Partner Courier'];
  if (/\b(?:duel|versus|vs\.?|rivals?)\b/i.test(p)) return ['Challenger', 'Rival'];
  return ['Protagonist', 'Companion'];
}

export function resolveCharacterDisplayList(
  rawChars: unknown,
  prompt = ''
): { entries: ResolvedCharacterDisplay[]; map: Map<string, string>; names: string[] } {
  const fallbackCast = inferPromptCastNames(prompt);
  const map = new Map<string, string>();
  const entries: ResolvedCharacterDisplay[] = [];

  if (Array.isArray(rawChars)) {
    for (let idx = 0; idx < Math.min(6, rawChars.length); idx += 1) {
      const item = rawChars[idx];
      if (typeof item === 'string') {
        const resolvedName = isGenericActorIdentifier(item) ? fallbackCast[idx % fallbackCast.length] : item.trim();
        entries.push({ id: item.trim() || `char-${idx}`, name: resolvedName });
        if (item.trim()) map.set(item.trim().toLowerCase(), resolvedName);
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const rawId = String(obj.id || '').trim();
      const rawName = String(obj.displayName || obj.name || obj.label || '').trim();
      const resolvedName = !isGenericActorIdentifier(rawName)
        ? rawName
        : (!isGenericActorIdentifier(rawId) ? rawId : fallbackCast[idx % fallbackCast.length]);
      entries.push({ id: rawId || resolvedName, name: resolvedName });
      if (rawId) map.set(rawId.toLowerCase(), resolvedName);
      if (rawName) map.set(rawName.toLowerCase(), resolvedName);
    }
  }

  const names = entries.map((e) => e.name).filter(Boolean);
  if (names.length > 0) {
    if (!map.has('01_lead')) map.set('01_lead', names[0]);
    if (!map.has('02_companion')) map.set('02_companion', names[1] || fallbackCast[1] || names[0]);
  } else {
    map.set('01_lead', fallbackCast[0]);
    map.set('02_companion', fallbackCast[1] || fallbackCast[0]);
  }
  return { entries, map, names: names.length > 0 ? names : fallbackCast };
}

export function resolveSpeakerLabel(
  rawSpeaker: unknown,
  rawSpeakerName: unknown,
  options?: SubtitleNormalizeOptions,
  cueIdx = 0
): string | undefined {
  if (typeof rawSpeakerName === 'string' && !isGenericActorIdentifier(rawSpeakerName)) {
    return rawSpeakerName.trim();
  }
  const raw = typeof rawSpeaker === 'string' ? rawSpeaker.trim() : '';
  if (!raw) return undefined;
  const mapped = options?.characterMap?.get(raw.toLowerCase());
  if (mapped && !isGenericActorIdentifier(mapped)) return mapped;
  if (isGenericActorIdentifier(raw)) {
    const fb = options?.fallbackCast;
    return fb && fb.length > 0 ? fb[cueIdx % fb.length] : undefined;
  }
  return raw;
}

export function mapLightHintToPresetId(rawLight: unknown): 'studio' | 'anime-cel' | 'sunset' | 'cyberpunk' {
  const s = String(rawLight || '').trim().toLowerCase();
  if (s === 'studio' || s === 'anime-cel' || s === 'sunset' || s === 'cyberpunk') return s;
  if (/(sunset|golden|warm|candle|lamp|dusk|autumn|amber|study|hearth)/.test(s)) return 'sunset';
  if (/(cyber|neon|night|midnight|moon|rain|storm|noir)/.test(s)) return 'cyberpunk';
  if (/(day|morning|bright|cel|anime|spring|sakura|meadow|outdoor|village)/.test(s)) return 'anime-cel';
  return 'studio';
}

export function extractExplicitImpactFrames(spec: Record<string, unknown>, fps: number): number[] {
  const out = new Set<number>();
  if (Array.isArray(spec.impactFrames)) {
    for (const f of spec.impactFrames) {
      const n = Math.round(Number(f));
      if (Number.isFinite(n) && n >= 0) out.add(n);
    }
  }
  const cueLists = [spec.cues, spec.motionCues];
  for (const list of cueLists) {
    if (!Array.isArray(list)) continue;
    for (const cue of list) {
      if (!cue || typeof cue !== 'object') continue;
      const c = cue as Record<string, unknown>;
      const tag = `${c.type || ''} ${c.kind || ''} ${c.action || ''} ${c.motion || ''} ${c.label || ''}`;
      const isImpact = Boolean(c.impactFlash || c.flash || c.highEnergy) || HIGH_ENERGY_CUE_RE.test(tag);
      if (!isImpact) continue;
      if (Number.isFinite(Number(c.frame))) {
        out.add(Math.max(0, Math.round(Number(c.frame))));
      } else if (Number.isFinite(Number(c.time ?? c.t ?? c.at ?? c.startSec))) {
        const sec = Number(c.time ?? c.t ?? c.at ?? c.startSec);
        if (sec >= 0) out.add(Math.round(sec * fps));
      }
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

export function resolveExplicitStageMode(
  rawStage: unknown,
  stageCfg: Record<string, unknown> = {}
): 'sprite' | 'art' | undefined {
  const candidate = String(rawStage ?? stageCfg.stage ?? stageCfg.engine ?? '').trim().toLowerCase();
  if (candidate === 'sprite' || candidate === 'art') return candidate;
  return undefined;
}

const NINJA_STORY_RE = /\b(ninja|shinobi|konoha|naruto|sasuke|kakashi|hokage|kage|jonin|anbu|akatsuki|chunin|genin|sannin|sharingan|kunai|shuriken)\b/i;
const COMBAT_GENRE_RE = /\b(combat|action|duel|clash|fight|battle|ambush|chase)\b/i;
const NON_COMBAT_GENRE_RE = /\b(family|keluarga|educational|education|lesson|lecture|school|classroom|slice_of_life|drama|dialogue|study|study_room|indoor|ambient)\b/i;
const NON_NINJA_SPECIES_RE = /^(?:human_apprentice|civilian|scholar|duckling|mother_duck|family|student|teacher)$/i;

/**
 * Resolves effective stage mode ('art' | 'sprite'), defaulting all non-combat /
 * non-ninja storyboards to 'art' and blocking accidental ninja sprite fallbacks
 * on family, educational, drama, or slice-of-life stories.
 */
export function resolveEffectiveStageMode(
  explicitStage: 'sprite' | 'art' | undefined,
  src: Record<string, unknown>,
  promptText: string,
  sceneType: string
): 'sprite' | 'art' {
  if (explicitStage === 'art') return 'art';
  const preset = String(src.preset ?? src.stylePreset ?? '').trim().toLowerCase();
  if (preset === 'product_shot' || preset === 'room' || preset === 'logo_3d') return 'art';
  const chars = Array.isArray(src.characters) ? src.characters : [];
  const hasNonNinjaChar = chars.some((c) => {
    if (!c || typeof c !== 'object') return false;
    const rec = c as Record<string, unknown>;
    return NON_NINJA_SPECIES_RE.test(String(rec.species || rec.role || ''));
  });
  const hasNinjaPrompt = NINJA_STORY_RE.test(promptText);
  const isNonCombatGenre = NON_COMBAT_GENRE_RE.test(sceneType);
  if (explicitStage === 'sprite') {
    if (hasNonNinjaChar || (!hasNinjaPrompt && isNonCombatGenre)) return 'art';
    return 'sprite';
  }
  const hasUploadedOrLlm = (Array.isArray(src.sourceImages) && src.sourceImages.length > 0)
    || Boolean(src.llmArtwork && typeof src.llmArtwork === 'object' && Array.isArray((src.llmArtwork as Record<string, unknown>).scenes) && ((src.llmArtwork as Record<string, unknown>).scenes as unknown[]).length > 0);
  if (hasUploadedOrLlm || hasNonNinjaChar || (isNonCombatGenre && !COMBAT_GENRE_RE.test(promptText))) {
    return 'art';
  }
  return hasNinjaPrompt && COMBAT_GENRE_RE.test(`${promptText} ${sceneType}`) ? 'sprite' : 'art';
}

export function deriveShotMotionLabel(
  shot: { pose?: string; actionBeat?: string; description?: string; name?: string; sceneType?: string } | undefined,
  fallbackSceneType: string
): string | undefined {
  if (!shot) return undefined;
  if (typeof shot.pose === 'string' && shot.pose.trim()) return shot.pose.trim().toLowerCase();
  const text = `${shot.actionBeat || ''} ${shot.description || ''} ${shot.name || ''}`.toLowerCase();
  if (/\b(explain|teach|lesson|point|present|chalkboard|show)\b/.test(text)) return 'explain';
  if (/\b(comfort|hug|embrace|reassure|console|care)\b/.test(text)) return 'comfort';
  if (/\b(sit|seat|desk|read|study|eat|dinner|meal)\b/.test(text)) return 'sit';
  if (/\b(wave|greet|hello|smile|welcome)\b/.test(text)) return 'wave';
  if (/\b(think|wonder|ponder|reflect)\b/.test(text)) return 'think';
  if (/\b(walk|stride|stroll|step|path|journey)\b/.test(text)) return 'walk';
  if (/\b(run|sprint|hurry|chase)\b/.test(text)) return 'run';
  if (/\b(talk|chat|speak|listen|converse|discuss|dialogue)\b/.test(text)) return 'talk';
  if (COMBAT_GENRE_RE.test(`${shot.sceneType || fallbackSceneType} ${text}`)) return 'combat';
  return undefined;
}

export function normalizeEpisodeMotionCues(rawCues: unknown, fps = 24): NormalizedMotionCue[] {
  if (!Array.isArray(rawCues) || rawCues.length === 0) return [];
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  const out: NormalizedMotionCue[] = [];
  for (let i = 0; i < rawCues.length; i += 1) {
    const entry = rawCues[i];
    if (!entry || typeof entry !== 'object') continue;
    const c = entry as Record<string, unknown>;
    const actor = String(c.actor || '').trim();
    const motion = String(c.motion || '').trim();
    if (!actor || !motion) continue;
    let startSec = Number(c.startSec ?? c.start ?? c.a ?? c.time ?? c.t);
    if (!Number.isFinite(startSec) && Number.isFinite(Number(c.startFrame ?? c.frame))) {
      startSec = Number(c.startFrame ?? c.frame) / safeFps;
    }
    if (!Number.isFinite(startSec) || startSec < 0) startSec = 0;
    let endSec = Number(c.endSec ?? c.end ?? c.b);
    if (!Number.isFinite(endSec) && Number.isFinite(Number(c.endFrame))) {
      endSec = Number(c.endFrame) / safeFps;
    }
    if (!Number.isFinite(endSec) || endSec <= startSec) {
      endSec = startSec + 2.0;
    }
    out.push({
      id: c.id ? String(c.id) : `mc-${i}`,
      actor,
      motion,
      startSec,
      endSec
    });
  }
  return out;
}

function interpolateKeyVec3(
  points: ReadonlyArray<readonly [number, number, number]>,
  u: number,
  fallback: [number, number, number]
): [number, number, number] {
  if (!points.length) return fallback;
  if (points.length === 1) return [points[0][0], points[0][1], points[0][2]];
  const scaled = Math.max(0, Math.min(1, u)) * (points.length - 1);
  const idx = Math.min(points.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = points[idx];
  const b = points[idx + 1];
  return [
    a[0] + (b[0] - a[0]) * frac,
    a[1] + (b[1] - a[1]) * frac,
    a[2] + (b[2] - a[2]) * frac
  ];
}

function interpolateKeyNum(values: readonly number[], u: number, fallback: number): number {
  if (!values.length) return fallback;
  if (values.length === 1) return values[0];
  const scaled = Math.max(0, Math.min(1, u)) * (values.length - 1);
  const idx = Math.min(values.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  return values[idx] + (values[idx + 1] - values[idx]) * frac;
}

/**
 * Slices an AnimeStorySpec episode-level cameraRail into a per-shot [startSec, endSec] rail
 * so every shot receives its own progressive dolly, pan, dutch tilt, and FOV arc.
 */
export function sliceCameraRailForShot(
  rawRail: unknown,
  startSec: number,
  endSec: number,
  durationSec: number
): SliceableCameraRail | undefined {
  if (!rawRail || typeof rawRail !== 'object') return undefined;
  const rail = rawRail as {
    keyframes?: Array<{
      position?: readonly number[];
      target?: readonly number[];
      dutchDeg?: number;
      fov?: number;
    }>;
    easing?: 'linear' | 'quintic';
    dutchDeg?: number;
    fov?: number;
    trauma?: number;
  };
  const kfs = Array.isArray(rail.keyframes) ? rail.keyframes : [];
  if (kfs.length < 2) return undefined;

  const positions = kfs.map((k): [number, number, number] => [
    Number(k?.position?.[0]) || 0,
    Number(k?.position?.[1]) || 1.32,
    Number(k?.position?.[2]) || 6.0
  ]);
  const targets = kfs.map((k): [number, number, number] => [
    Number(k?.target?.[0]) || 0,
    Number(k?.target?.[1]) || 0.94,
    Number(k?.target?.[2]) || 0
  ]);
  const dutches = kfs.map((k) => Number.isFinite(Number(k?.dutchDeg)) ? Number(k.dutchDeg) : (Number(rail.dutchDeg) || 0));
  const fovs = kfs.map((k) => Number.isFinite(Number(k?.fov)) ? Number(k.fov) : (Number(rail.fov) || 42));

  const safeDur = Math.max(0.01, durationSec || 1);
  const uStart = Math.max(0, Math.min(1, startSec / safeDur));
  const uEnd = Math.max(uStart + 0.01, Math.min(1, endSec / safeDur));
  const uMid = (uStart + uEnd) * 0.5;

  return {
    easing: rail.easing === 'quintic' ? 'quintic' : 'linear',
    dutchDeg: Number(rail.dutchDeg) || 0,
    fov: Number(rail.fov) || 42,
    trauma: Number.isFinite(Number(rail.trauma)) ? Number(rail.trauma) : undefined,
    keyframes: [uStart, uMid, uEnd].map((u) => ({
      position: interpolateKeyVec3(positions, u, [0, 1.32, 6.0]),
      target: interpolateKeyVec3(targets, u, [0, 0.94, 0]),
      dutchDeg: interpolateKeyNum(dutches, u, 0),
      fov: interpolateKeyNum(fovs, u, 42)
    }))
  };
}

export function normalizeAssetUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeBackdropPlates(rawPlates: unknown): BackdropPlateSpec[] {
  if (!Array.isArray(rawPlates) || rawPlates.length === 0) return [];
  const out: BackdropPlateSpec[] = [];
  for (let idx = 0; idx < rawPlates.length; idx++) {
    const entry = rawPlates[idx];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const url = normalizeAssetUrl(obj.url ?? obj.src ?? obj.imageUrl);
    if (!url) continue;
    const z = Number.isFinite(Number(obj.z)) ? Number(obj.z) : -24 - idx * 6;
    const width = Number.isFinite(Number(obj.width)) && Number(obj.width) > 0 ? Number(obj.width) : 22;
    const height = Number.isFinite(Number(obj.height)) && Number(obj.height) > 0 ? Number(obj.height) : 12;
    const x = Number.isFinite(Number(obj.x)) ? Number(obj.x) : 0;
    const y = Number.isFinite(Number(obj.y)) ? Number(obj.y) : 1.2;
    const parallaxFactor = Number.isFinite(Number(obj.parallaxFactor))
      ? Number(obj.parallaxFactor)
      : Number((0.15 + idx * 0.08).toFixed(3));
    const opacity = Number.isFinite(Number(obj.opacity))
      ? Math.max(0, Math.min(1, Number(obj.opacity)))
      : 1;
    out.push({
      id: String(obj.id || `plate-${idx}`),
      url,
      z,
      width,
      height,
      x,
      y,
      parallaxFactor,
      opacity
    });
  }
  return out;
}

function findShotIndexForCueWindow(
  shots: SubtitleNormalizeOptions['shots'],
  startSec: number,
  endSec: number,
  fallbackIdx: number
): number {
  if (!Array.isArray(shots) || shots.length === 0) return fallbackIdx;
  const midSec = (startSec + endSec) * 0.5;
  for (let i = 0; i < shots.length; i += 1) {
    const sh = shots[i];
    if (typeof sh.startSec === 'number' && typeof sh.endSec === 'number') {
      if (midSec >= sh.startSec && midSec < sh.endSec) return i;
    }
  }
  return fallbackIdx;
}

export function normalizeSubtitleCues(
  rawCues: unknown,
  fps = 24,
  options?: SubtitleNormalizeOptions
): SubtitleCueSpec[] {
  if (!Array.isArray(rawCues) || rawCues.length === 0) return [];
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  const out: SubtitleCueSpec[] = [];
  for (let idx = 0; idx < rawCues.length; idx++) {
    const entry = rawCues[idx];
    if (!entry || typeof entry !== 'object') continue;
    const c = entry as Record<string, unknown>;
    const rawText = c.subtitle ?? c.text ?? c.line ?? c.dialogue;
    let text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text) continue;

    let startSec = Number(c.startSec ?? c.start ?? c.a ?? c.time ?? c.t);
    if (!Number.isFinite(startSec) && Number.isFinite(Number(c.startFrame ?? c.frame))) {
      startSec = Number(c.startFrame ?? c.frame) / safeFps;
    }
    if (!Number.isFinite(startSec) || startSec < 0) startSec = 0;

    let endSec = Number(c.endSec ?? c.end ?? c.b);
    if (!Number.isFinite(endSec) && Number.isFinite(Number(c.endFrame))) {
      endSec = Number(c.endFrame) / safeFps;
    }
    if (!Number.isFinite(endSec) && Number.isFinite(Number(c.durationSec ?? c.duration))) {
      endSec = startSec + Math.max(0.1, Number(c.durationSec ?? c.duration));
    }
    if (!Number.isFinite(endSec) || endSec <= startSec) {
      endSec = startSec + 2.5;
    }

    const matchedShotIdx = findShotIndexForCueWindow(options?.shots, startSec, endSec, idx);
    const sceneFallback = options?.llmScenes?.[matchedShotIdx];
    const shotFallback = options?.shots?.[matchedShotIdx];
    if (isStockFillerLine(text)) {
      const replacement = [
        sceneFallback?.dialogue,
        sceneFallback?.caption,
        shotFallback?.dialogue,
        shotFallback?.description
      ].find((cand) => typeof cand === 'string' && cand.trim() && !isStockFillerLine(cand));
      if (typeof replacement !== 'string') continue;
      text = replacement.trim();
    }

    const speaker = resolveSpeakerLabel(
      c.speaker ?? c.character ?? c.name ?? sceneFallback?.speaker,
      c.speakerName ?? sceneFallback?.speakerName,
      options,
      matchedShotIdx
    );

    out.push({
      id: c.id ? String(c.id) : `cue-${idx}`,
      speaker,
      text,
      startSec,
      endSec
    });
  }
  return out.sort((a, b) => (a.startSec - b.startSec) || (a.endSec - b.endSec));
}

export function synthesizeSceneSubtitleCues(
  rawLlmScenes: ReadonlyArray<Record<string, unknown>> | undefined,
  shotWindows: ReadonlyArray<{ startSec: number; endSec: number }>,
  options: SubtitleNormalizeOptions
): SubtitleCueSpec[] {
  if (!Array.isArray(rawLlmScenes) || rawLlmScenes.length === 0) return [];
  return rawLlmScenes
    .map((scene, idx): SubtitleCueSpec | null => {
      const line = typeof scene?.dialogue === 'string' ? scene.dialogue.trim() : '';
      if (!line || isStockFillerLine(line)) return null;
      const win = shotWindows[idx] || { startSec: idx * 2, endSec: (idx + 1) * 2 };
      const speaker = resolveSpeakerLabel(scene?.speaker, scene?.speakerName, options, idx);
      return { id: `scene-cue-${idx}`, speaker, text: line, startSec: win.startSec, endSec: win.endSec };
    })
    .filter((item): item is SubtitleCueSpec => item !== null);
}

export function evaluateActiveSubtitle(
  cues: SubtitleCueSpec[] | undefined,
  timeSec: number
): ActiveSubtitleState | null {
  if (!Array.isArray(cues) || cues.length === 0 || !Number.isFinite(timeSec)) return null;
  for (const cue of cues) {
    if (timeSec >= cue.startSec && timeSec < cue.endSec) {
      return cue.speaker ? { speaker: cue.speaker, text: cue.text } : { text: cue.text };
    }
  }
  return null;
}

export function resolveBeatAndImpactEnvelope(
  frameIndex: number,
  fps: number,
  beatFrames: number[],
  impactFrames: number[],
  baseTrauma: number
): { trauma: number; beatPulse: number; impactFlash: boolean } {
  let trauma = Math.max(0, Math.min(1, Number.isFinite(baseTrauma) ? baseTrauma : 0));
  let beatPulse = 0;
  let impactFlash = false;

  for (const rawBeat of beatFrames) {
    const beat = Math.round(Number(rawBeat));
    if (!Number.isFinite(beat) || beat < 0) continue;
    const deltaFrames = frameIndex - beat;
    if (deltaFrames >= 0) {
      const pulse = Math.exp(-5.5 * (deltaFrames / fps)) * 0.45;
      if (pulse > beatPulse) beatPulse = pulse;
    }
  }

  for (const rawImpact of impactFrames) {
    const impact = Math.round(Number(rawImpact));
    if (!Number.isFinite(impact) || impact < 0) continue;
    if (frameIndex === impact) {
      impactFlash = true;
      trauma = Math.max(trauma, 0.92);
      beatPulse = 1;
      continue;
    }
    const deltaFrames = frameIndex - impact;
    if (deltaFrames > 0) {
      const dtSec = deltaFrames / fps;
      trauma = Math.max(trauma, Math.max(0, 0.92 - 1.35 * dtSec));
      beatPulse = Math.max(beatPulse, Math.exp(-5.5 * dtSec));
    }
  }

  return {
    trauma: Math.max(0, Math.min(1, trauma)),
    beatPulse: Math.max(0, Math.min(1, beatPulse)),
    impactFlash
  };
}

const PBR_TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'alphaMap'
] as const;

interface DisposableResource {
  dispose?: () => void;
  [key: string]: unknown;
}

function disposeMaterialResource(mat: DisposableResource | null | undefined, sharedResources: Set<unknown>): void {
  if (!mat || sharedResources.has(mat)) return;
  for (const slot of PBR_TEXTURE_SLOTS) {
    const tex = mat[slot] as DisposableResource | null | undefined;
    if (tex && !sharedResources.has(tex) && typeof tex.dispose === 'function') {
      tex.dispose();
    }
  }
  if (typeof mat.dispose === 'function') {
    mat.dispose();
  }
}

/**
 * Recursively disposes geometries, original/toon materials, and all PBR texture maps
 * in a Three.js object subtree while skipping shared scene singletons.
 */
export function disposeObjectTree(
  root: THREE.Object3D | null | undefined,
  sharedResources: Set<unknown> = new Set()
): void {
  if (!root) return;
  root.traverse((obj: THREE.Object3D) => {
    const meshObj = obj as THREE.Object3D & { geometry?: DisposableResource; material?: unknown };
    if (meshObj.geometry && !sharedResources.has(meshObj.geometry) && typeof meshObj.geometry.dispose === 'function') {
      meshObj.geometry.dispose();
    }
    const mats: DisposableResource[] = [];
    const collect = (m: unknown) => {
      if (!m) return;
      if (Array.isArray(m)) mats.push(...(m as DisposableResource[]));
      else mats.push(m as DisposableResource);
    };
    collect(meshObj.material);
    collect(obj.userData?.__origMaterial);
    collect(obj.userData?.__toonMaterial);

    const seen = new Set<DisposableResource>();
    for (const m of mats) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      disposeMaterialResource(m, sharedResources);
    }
  });
}
