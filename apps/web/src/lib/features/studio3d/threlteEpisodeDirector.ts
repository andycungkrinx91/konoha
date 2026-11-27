/**
 * Deterministic multi-genre frame director for Yamanaka 2D/3D Dynamic Anime episodes in Threlte.
 * Supports dialogue, slice of life, drama, study/indoor, ambient, and action genres across both
 * StorySpecV4 (`shots: [{ id, name, a, b, light }]`, `characters`, `cues`, `motionCues`, `biome`,
 * `sceneType`, `threlteStage`) and EpisodeSpec inputs with zero wall-clock jitter.
 */
import * as THREE from 'three';
import { getNinjaBySlug, type AnimeMotionMode } from '#lib/shared/ui/ninjaRoster.ts';
import { evaluateNinjaKinematics, type NinjaPoseKey } from '#lib/shared/ui/ninjaKinematics.ts';
import { resolveStudioPreset, type StudioLightingPresetId, type StudioLightPreset } from './animeStudioShaders.ts';
import {
  disposeObjectTree,
  evaluateActiveSubtitle,
  normalizeAssetUrl,
  normalizeBackdropPlates,
  normalizeSubtitleCues,
  type ActiveSubtitleState,
  type BackdropPlateSpec,
  type SubtitleCueSpec
} from './threlteEpisodeAssets.ts';

export {
  disposeObjectTree,
  evaluateActiveSubtitle,
  normalizeAssetUrl,
  normalizeBackdropPlates,
  normalizeSubtitleCues,
  type ActiveSubtitleState,
  type BackdropPlateSpec,
  type SubtitleCueSpec
};

export type CameraEasingMode = 'linear' | 'quintic';
export type EpisodeVfxTheme = 'none' | 'ambient' | 'dust_motes' | 'petals' | 'rain' | 'embers' | 'runic';
export type EpisodeSceneType = 'study_room' | 'dialogue' | 'slice_of_life' | 'drama' | 'indoor' | 'ambient' | 'village' | 'action' | string;

export interface CameraKeyframe {
  position: [number, number, number];
  target: [number, number, number];
  dutchDeg?: number;
  fov?: number;
}

export interface CameraRailSpec {
  keyframes: CameraKeyframe[];
  easing?: CameraEasingMode;
  dutchDeg?: number;
  fov?: number;
}

export interface EpisodeActorSpec {
  id: string;
  slug: string;
  mode?: AnimeMotionMode;
  position?: [number, number, number];
  facing?: 1 | -1;
  scale?: number;
  phaseOffset?: number;
}

export interface EpisodeShotSpec {
  id: string;
  name?: string;
  startSec?: number;
  endSec?: number;
  a?: number;
  b?: number;
  light?: string;
  lightingPreset?: StudioLightingPresetId;
  sceneType?: EpisodeSceneType;
  vfxTheme?: EpisodeVfxTheme;
  skyboxUrl?: string;
  backdropPlates?: BackdropPlateSpec[];
  cameraRail?: CameraRailSpec;
  trauma?: number;
  bloomStrength?: number;
  bokehFocus?: number;
  bokehAperture?: number;
  actors?: EpisodeActorSpec[];
}

export interface EpisodeSpec {
  id?: string;
  title?: string;
  fps?: number;
  durationSec?: number;
  sceneType?: EpisodeSceneType;
  biome?: string;
  vfxTheme?: EpisodeVfxTheme;
  skyboxUrl?: string;
  backdropPlates?: BackdropPlateSpec[];
  threlteStage?: Record<string, unknown>;
  characters?: Array<Record<string, unknown> | string>;
  cues?: Array<Record<string, unknown>>;
  subtitleCues?: SubtitleCueSpec[];
  motionCues?: Array<Record<string, unknown>>;
  beatFrames?: number[];
  impactFrames?: number[];
  letterbox?: boolean;
  shots?: EpisodeShotSpec[];
}

export interface EvaluatedActorFrame {
  id: string;
  slug: string;
  poseKey: NinjaPoseKey;
  phaseLabel: string;
  x: number;
  y: number;
  z: number;
  rotZ: number;
  scaleX: number;
  scaleY: number;
  facing: number;
  vfxOpacity: number;
  vfxScale: number;
  vfxRotZ: number;
}

export interface EpisodeFrameState {
  frameIndex: number;
  totalFrames: number;
  fps: number;
  timeSec: number;
  progress: number;
  shotId: string;
  shotIndex: number;
  shotProgress: number;
  sceneType: EpisodeSceneType;
  vfxTheme: EpisodeVfxTheme;
  lightingPreset: StudioLightingPresetId;
  lightConfig: StudioLightPreset;
  cameraPosition: [number, number, number];
  cameraTarget: [number, number, number];
  dutchDeg: number;
  fov: number;
  trauma: number;
  shakeOffset: [number, number, number];
  beatPulse: number;
  impactFlash: boolean;
  bloomStrength: number;
  bokehFocus: number;
  bokehAperture: number;
  skyboxUrl?: string;
  backdropPlates?: BackdropPlateSpec[];
  activeSubtitle?: ActiveSubtitleState | null;
  actors: EvaluatedActorFrame[];
}

const VALID_VFX_THEMES = new Set<EpisodeVfxTheme>([
  'none', 'ambient', 'dust_motes', 'petals', 'rain', 'embers', 'runic'
]);

const HIGH_ENERGY_CUE_RE = /(impact|clash|strike|explosion|flash|burst|shatter|smash|finisher|ult)/i;

export const DEFAULT_EPISODE_SPEC: EpisodeSpec = {
  id: 'konoha-study-afternoon',
  title: 'Quiet Afternoon in the Hokage Study',
  fps: 24,
  durationSec: 6,
  sceneType: 'study_room',
  biome: 'indoor_study',
  vfxTheme: 'dust_motes',
  beatFrames: [48, 96],
  impactFrames: [],
  letterbox: true,
  shots: [
    {
      id: 'shot-study-establish',
      name: 'Warm Afternoon Study',
      startSec: 0,
      endSec: 3,
      sceneType: 'study_room',
      vfxTheme: 'dust_motes',
      lightingPreset: 'sunset',
      bloomStrength: 0.42,
      bokehFocus: 6.0,
      bokehAperture: 0.00024,
      cameraRail: {
        easing: 'linear',
        dutchDeg: 0,
        fov: 42,
        keyframes: [
          { position: [-1.4, 1.35, 6.8], target: [0, 0.92, 0], dutchDeg: 0, fov: 43 },
          { position: [0.0, 1.3, 6.2], target: [0, 0.94, 0], dutchDeg: 0, fov: 41 },
          { position: [1.3, 1.32, 5.9], target: [0.1, 0.94, 0], dutchDeg: 0.5, fov: 40 }
        ]
      },
      actors: [
        { id: 'speaker-a', slug: 'sannin', mode: 'idle', position: [-1.05, 0.08, 0.1], facing: 1, scale: 1, phaseOffset: 0 },
        { id: 'speaker-b', slug: 'tokubetsu-jonin', mode: 'idle', position: [1.05, 0.08, -0.1], facing: -1, scale: 1, phaseOffset: 0.7 }
      ]
    },
    {
      id: 'shot-courtyard-dialogue',
      name: 'Evening Courtyard Walk',
      startSec: 3,
      endSec: 6,
      sceneType: 'dialogue',
      vfxTheme: 'petals',
      lightingPreset: 'anime-cel',
      bloomStrength: 0.48,
      bokehFocus: 5.4,
      bokehAperture: 0.00028,
      cameraRail: {
        easing: 'linear',
        dutchDeg: 0,
        fov: 40,
        keyframes: [
          { position: [1.4, 1.3, 5.8], target: [0, 0.95, 0], dutchDeg: 0, fov: 40 },
          { position: [-0.9, 1.28, 5.5], target: [0, 0.95, 0], dutchDeg: 0, fov: 39 }
        ]
      },
      actors: [
        { id: 'speaker-a', slug: 'sannin', mode: 'idle', position: [-0.95, 0.08, 0.12], facing: 1, scale: 1, phaseOffset: 0.2 },
        { id: 'speaker-b', slug: 'chunin', mode: 'idle', position: [0.95, 0.08, -0.12], facing: -1, scale: 1, phaseOffset: 0.9 }
      ]
    }
  ]
};

export function easeQuinticInOut(u: number): number {
  const t = Math.max(0, Math.min(1, Number.isFinite(u) ? u : 0));
  return t < 0.5 ? 16 * Math.pow(t, 5) : 1 - Math.pow(-2 * t + 2, 5) / 2;
}

function mapLightHintToPreset(rawLight: unknown): StudioLightingPresetId {
  const s = String(rawLight || '').trim().toLowerCase();
  if (s === 'studio' || s === 'anime-cel' || s === 'sunset' || s === 'cyberpunk') return s;
  if (/(sunset|golden|warm|candle|lamp|dusk|autumn|amber|study|hearth)/.test(s)) return 'sunset';
  if (/(cyber|neon|night|midnight|moon|rain|storm|noir)/.test(s)) return 'cyberpunk';
  if (/(day|morning|bright|cel|anime|spring|sakura|meadow|outdoor|village)/.test(s)) return 'anime-cel';
  return 'studio';
}

export function inferVfxTheme(rawTheme: unknown, sceneType: string, biome: string): EpisodeVfxTheme {
  const explicit = String(rawTheme || '').trim().toLowerCase() as EpisodeVfxTheme;
  if (VALID_VFX_THEMES.has(explicit)) return explicit;
  const ctx = `${sceneType} ${biome}`.toLowerCase();
  if (/(none|clean|minimal|plain|flat)/.test(ctx)) return 'none';
  if (/(rain|storm|monsoon|drizzle|alley_night)/.test(ctx)) return 'rain';
  if (/(sakura|cherry|petal|spring|courtyard|garden|park|slice|school)/.test(ctx)) return 'petals';
  if (/(ember|fire|forge|volcano|bonfire|battlefield|torch)/.test(ctx)) return 'embers';
  if (/(runic|seal|jutsu|chakra|arcane|ritual|magic|spell)/.test(ctx)) return 'runic';
  if (/(study|library|indoor|room|office|cafe|classroom|workshop|archive)/.test(ctx)) return 'dust_motes';
  return 'ambient';
}

function normalizeCharactersToActors(rawChars: unknown, sceneType: string): EpisodeActorSpec[] {
  if (!Array.isArray(rawChars) || rawChars.length === 0) return [];
  const defaultMode: AnimeMotionMode = /(action|combat|chase|run)/i.test(sceneType) ? 'run' : 'idle';
  return rawChars.slice(0, 6).map((entry, idx) => {
    if (typeof entry === 'string') {
      const x = rawChars.length === 1 ? 0 : -1.1 + (idx / Math.max(1, rawChars.length - 1)) * 2.2;
      return { id: `char-${idx}`, slug: entry, mode: defaultMode, position: [x, 0.08, idx % 2 === 0 ? 0.1 : -0.1], facing: x <= 0 ? 1 : -1, scale: 1, phaseOffset: idx * 0.55 };
    }
    const obj = (entry || {}) as Record<string, unknown>;
    const x = rawChars.length === 1 ? 0 : -1.1 + (idx / Math.max(1, rawChars.length - 1)) * 2.2;
    const pos = Array.isArray(obj.position) && obj.position.length === 3
      ? [Number(obj.position[0]) || 0, Number(obj.position[1]) || 0.08, Number(obj.position[2]) || 0] as [number, number, number]
      : [x, 0.08, idx % 2 === 0 ? 0.1 : -0.1] as [number, number, number];
    const mode = (obj.mode || obj.motion || defaultMode) as AnimeMotionMode;
    return {
      id: String(obj.id || obj.name || `char-${idx}`),
      slug: String(obj.slug || obj.agent || obj.character || obj.id || 'sannin'),
      mode,
      position: pos,
      facing: Number(obj.facing) === -1 ? -1 : (pos[0] <= 0 ? 1 : -1),
      scale: Number(obj.scale) > 0 ? Number(obj.scale) : 1,
      phaseOffset: Number.isFinite(Number(obj.phaseOffset)) ? Number(obj.phaseOffset) : idx * 0.55
    };
  });
}

function extractExplicitImpactFrames(spec: Record<string, unknown>, fps: number): number[] {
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

/**
 * Normalizes both StorySpecV4 (`shots: [{ id, name, a, b, light }]`, `characters`,
 * `cues`, `motionCues`, `biome`, `sceneType`, `threlteStage`) and EpisodeSpec into
 * a unified EpisodeSpec with neutral multi-genre defaults.
 */
export function normalizeEpisodeSpec(rawSpec: unknown): EpisodeSpec {
  if (!rawSpec || typeof rawSpec !== 'object') return DEFAULT_EPISODE_SPEC;
  const src = rawSpec as Record<string, unknown>;
  const stageCfg = (src.threlteStage && typeof src.threlteStage === 'object' ? src.threlteStage : {}) as Record<string, unknown>;
  const fps = Number.isFinite(Number(src.fps ?? stageCfg.fps)) && Number(src.fps ?? stageCfg.fps) > 0
    ? Number(src.fps ?? stageCfg.fps)
    : 24;
  const sceneType = String(src.sceneType ?? stageCfg.sceneType ?? 'dialogue');
  const biome = String(src.biome ?? stageCfg.biome ?? '');
  const rootVfxTheme = inferVfxTheme(src.vfxTheme ?? stageCfg.vfxTheme, sceneType, biome);
  const rootSkyboxUrl = normalizeAssetUrl(src.skyboxUrl ?? stageCfg.skyboxUrl);
  const rootBackdropPlates = normalizeBackdropPlates(src.backdropPlates ?? stageCfg.backdropPlates);
  const subtitleCues = Array.isArray(src.subtitleCues)
    ? normalizeSubtitleCues(src.subtitleCues, fps)
    : normalizeSubtitleCues(src.cues ?? stageCfg.cues, fps);
  const sharedActors = normalizeCharactersToActors(src.characters ?? stageCfg.characters, sceneType);
  const rawShots = Array.isArray(src.shots) && src.shots.length > 0 ? src.shots : (DEFAULT_EPISODE_SPEC.shots as EpisodeShotSpec[]);

  let maxEndSec = 0;
  const normalizedShots: EpisodeShotSpec[] = rawShots.map((rawShot, idx) => {
    const s = (rawShot && typeof rawShot === 'object' ? rawShot : {}) as Record<string, unknown>;
    const startSec = Number.isFinite(Number(s.startSec ?? s.a)) ? Number(s.startSec ?? s.a) : idx * 3;
    const endRaw = Number(s.endSec ?? s.b);
    const endSec = Number.isFinite(endRaw) && endRaw > startSec ? endRaw : startSec + 3;
    if (endSec > maxEndSec) maxEndSec = endSec;
    const shotSceneType = String(s.sceneType || sceneType);
    const shotVfxTheme = inferVfxTheme(s.vfxTheme ?? src.vfxTheme ?? stageCfg.vfxTheme, shotSceneType, biome);
    const lightingPreset = mapLightHintToPreset(s.lightingPreset ?? s.light ?? stageCfg.lightingPreset);
    const shotSkyboxUrl = normalizeAssetUrl(s.skyboxUrl);
    const shotBackdropPlates = Array.isArray(s.backdropPlates) ? normalizeBackdropPlates(s.backdropPlates) : undefined;
    const shotActors = Array.isArray(s.actors) && s.actors.length > 0
      ? (s.actors as EpisodeActorSpec[])
      : (sharedActors.length > 0 ? sharedActors : (DEFAULT_EPISODE_SPEC.shots?.[0]?.actors || []));

    return {
      id: String(s.id || `shot-${idx}`),
      name: s.name ? String(s.name) : undefined,
      startSec,
      endSec,
      sceneType: shotSceneType,
      vfxTheme: shotVfxTheme,
      lightingPreset,
      skyboxUrl: shotSkyboxUrl,
      backdropPlates: shotBackdropPlates && shotBackdropPlates.length > 0 ? shotBackdropPlates : undefined,
      cameraRail: (s.cameraRail && typeof s.cameraRail === 'object') ? (s.cameraRail as CameraRailSpec) : undefined,
      trauma: Number.isFinite(Number(s.trauma)) ? Number(s.trauma) : undefined,
      bloomStrength: Number.isFinite(Number(s.bloomStrength)) ? Number(s.bloomStrength) : undefined,
      bokehFocus: Number.isFinite(Number(s.bokehFocus)) ? Number(s.bokehFocus) : undefined,
      bokehAperture: Number.isFinite(Number(s.bokehAperture)) ? Number(s.bokehAperture) : undefined,
      actors: shotActors
    };
  });

  const durationSec = Number.isFinite(Number(src.durationSec)) && Number(src.durationSec) > 0
    ? Number(src.durationSec)
    : Math.max(1 / fps, maxEndSec || 6);

  return {
    id: String(src.id || 'dynamic-anime-episode'),
    title: String(src.title || 'Dynamic 2D Anime Scene'),
    fps,
    durationSec,
    sceneType,
    biome,
    vfxTheme: rootVfxTheme,
    skyboxUrl: rootSkyboxUrl,
    backdropPlates: rootBackdropPlates.length > 0 ? rootBackdropPlates : undefined,
    threlteStage: stageCfg,
    subtitleCues,
    letterbox: typeof src.letterbox === 'boolean' ? src.letterbox : (typeof stageCfg.letterbox === 'boolean' ? stageCfg.letterbox : true),
    beatFrames: Array.isArray(src.beatFrames) ? src.beatFrames.map(Number).filter(Number.isFinite) : [],
    impactFrames: extractExplicitImpactFrames(src, fps),
    shots: normalizedShots
  };
}

function applyRailEasing(u: number, easing: CameraEasingMode = 'linear'): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(u) ? u : 0));
  return easing === 'quintic' ? easeQuinticInOut(clamped) : clamped;
}

function interpolateKeyScalar(values: number[], u: number, fallback: number): number {
  if (!values.length) return fallback;
  if (values.length === 1) return values[0];
  const scaled = Math.max(0, Math.min(1, u)) * (values.length - 1);
  const idx = Math.min(values.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  return THREE.MathUtils.lerp(values[idx], values[idx + 1], frac);
}

function sampleCatmullPoint(points: [number, number, number][], u: number, fallback: [number, number, number]): [number, number, number] {
  if (!points.length) return fallback;
  if (points.length === 1) return [points[0][0], points[0][1], points[0][2]];
  const curve = new THREE.CatmullRomCurve3(
    points.map((p) => new THREE.Vector3(
      Number.isFinite(p[0]) ? p[0] : fallback[0],
      Number.isFinite(p[1]) ? p[1] : fallback[1],
      Number.isFinite(p[2]) ? p[2] : fallback[2]
    ))
  );
  const pt = curve.getPointAt(Math.max(0, Math.min(1, u)));
  return [pt.x, pt.y, pt.z];
}

function resolveBeatAndImpactEnvelope(
  frameIndex: number,
  fps: number,
  beatFrames: number[],
  impactFrames: number[],
  baseTrauma: number
): { trauma: number; beatPulse: number; impactFlash: boolean } {
  let trauma = Math.max(0, Math.min(1, Number.isFinite(baseTrauma) ? baseTrauma : 0));
  let beatPulse = 0;
  let impactFlash = false;

  // Gentle pacing pulses on beatFrames (never trigger monochrome impact flashes)
  for (const rawBeat of beatFrames) {
    const beat = Math.round(Number(rawBeat));
    if (!Number.isFinite(beat) || beat < 0) continue;
    const deltaFrames = frameIndex - beat;
    if (deltaFrames >= 0) {
      const dtSec = deltaFrames / fps;
      const pulse = Math.exp(-5.5 * dtSec) * 0.45;
      if (pulse > beatPulse) beatPulse = pulse;
    }
  }

  // Explicit high-energy impactFrames drive 1-frame flash & trauma shake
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
      const decayedTrauma = Math.max(0, 0.92 - 1.35 * dtSec);
      const decayedPulse = Math.exp(-5.5 * dtSec);
      if (decayedTrauma > trauma) trauma = decayedTrauma;
      if (decayedPulse > beatPulse) beatPulse = decayedPulse;
    }
  }

  return {
    trauma: Math.max(0, Math.min(1, trauma)),
    beatPulse: Math.max(0, Math.min(1, beatPulse)),
    impactFlash
  };
}

/**
 * Evaluates a complete deterministic episode frame at `t = frameIndex / fps`.
 * Identical inputs always yield identical outputs with zero wall-clock dependencies.
 */
export function evaluateEpisodeFrame(
  rawSpec: EpisodeSpec | Record<string, unknown> | null | undefined,
  rawFrameIndex: number,
  rawTotalFrames: number,
  rawFps = 24
): EpisodeFrameState {
  const spec = normalizeEpisodeSpec(rawSpec);
  const fps = Number.isFinite(rawFps) && rawFps > 0 ? rawFps : (Number(spec.fps) > 0 ? Number(spec.fps) : 24);
  const totalFrames = Math.max(1, Math.round(Number.isFinite(rawTotalFrames) && rawTotalFrames > 0 ? rawTotalFrames : fps * (Number(spec.durationSec) || 6)));
  const frameIndex = Math.max(0, Math.min(totalFrames - 1, Math.round(Number.isFinite(rawFrameIndex) ? rawFrameIndex : 0)));
  const timeSec = frameIndex / fps;
  const durationSec = Math.max(1 / fps, Number(spec.durationSec) > 0 ? Number(spec.durationSec) : totalFrames / fps);
  const progress = totalFrames > 1 ? frameIndex / (totalFrames - 1) : 0;

  const shots = Array.isArray(spec.shots) && spec.shots.length > 0
    ? spec.shots
    : (DEFAULT_EPISODE_SPEC.shots as EpisodeShotSpec[]);

  let shotIndex = 0;
  let shotStartSec = 0;
  let shotEndSec = durationSec;
  const sliceSec = durationSec / shots.length;

  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const start = Number.isFinite(Number(s?.startSec)) ? Number(s.startSec) : i * sliceSec;
    const end = Number.isFinite(Number(s?.endSec)) && Number(s.endSec) > start ? Number(s.endSec) : (i + 1) * sliceSec;
    if (timeSec >= start && (timeSec < end || i === shots.length - 1)) {
      shotIndex = i;
      shotStartSec = start;
      shotEndSec = end;
      break;
    }
  }

  const activeShot = shots[shotIndex] || shots[0];
  const shotSpan = Math.max(1 / fps, shotEndSec - shotStartSec);
  const shotProgress = Math.max(0, Math.min(1, (timeSec - shotStartSec) / shotSpan));
  const sceneType = activeShot?.sceneType || spec.sceneType || 'dialogue';
  const vfxTheme = activeShot?.vfxTheme || spec.vfxTheme || inferVfxTheme(undefined, sceneType, spec.biome || '');

  const lightConfig = resolveStudioPreset(activeShot?.lightingPreset || 'studio');
  const rail = activeShot?.cameraRail;
  const keyframes = Array.isArray(rail?.keyframes) && rail.keyframes.length > 0
    ? rail.keyframes
    : [
        { position: [-1.0, 1.32, 6.2] as [number, number, number], target: [0, 0.92, 0] as [number, number, number], dutchDeg: 0, fov: 42 },
        { position: [1.0, 1.32, 5.8] as [number, number, number], target: [0, 0.92, 0] as [number, number, number], dutchDeg: 0, fov: 40 }
      ];

  const easedU = applyRailEasing(shotProgress, rail?.easing || 'linear');
  const rawCamPos = sampleCatmullPoint(keyframes.map((k) => k.position), easedU, [0, 1.32, 6.2]);
  const camTarget = sampleCatmullPoint(keyframes.map((k) => k.target), easedU, [0, 0.92, 0]);
  const baseDutch = interpolateKeyScalar(
    keyframes.map((k) => (Number.isFinite(Number(k.dutchDeg)) ? Number(k.dutchDeg) : (Number(rail?.dutchDeg) || 0))),
    easedU,
    Number(rail?.dutchDeg) || 0
  );
  const fov = Math.max(20, Math.min(95, interpolateKeyScalar(
    keyframes.map((k) => (Number.isFinite(Number(k.fov)) ? Number(k.fov) : (Number(rail?.fov) || 42))),
    easedU,
    Number(rail?.fov) || 42
  )));

  const { trauma, beatPulse, impactFlash } = resolveBeatAndImpactEnvelope(
    frameIndex,
    fps,
    Array.isArray(spec.beatFrames) ? spec.beatFrames : [],
    Array.isArray(spec.impactFrames) ? spec.impactFrames : [],
    Number(activeShot?.trauma) || 0
  );
  const shakeMag = trauma * trauma;
  const shakeX = shakeMag * Math.sin(timeSec * 37.0 + frameIndex * 0.7) * 0.16;
  const shakeY = shakeMag * Math.cos(timeSec * 43.0 + frameIndex * 1.1) * 0.14;
  const shakeRollDeg = shakeMag * Math.sin(timeSec * 29.0 + frameIndex * 0.5) * 3.4;

  const cameraPosition: [number, number, number] = [
    rawCamPos[0] + shakeX,
    rawCamPos[1] + shakeY,
    rawCamPos[2]
  ];

  const rawActors = Array.isArray(activeShot?.actors) && activeShot.actors.length > 0
    ? activeShot.actors
    : (DEFAULT_EPISODE_SPEC.shots?.[0]?.actors || []);

  const actors: EvaluatedActorFrame[] = rawActors.map((actor, idx) => {
    const profile = getNinjaBySlug(actor.slug);
    const kin = evaluateNinjaKinematics(actor.mode || 'idle', timeSec + (Number(actor.phaseOffset) || idx * 0.45), 0, 0, false);
    const basePos = actor.position || [idx === 0 ? -0.95 : 0.95, 0.08, 0];
    const baseScale = Math.max(0.4, Math.min(2.2, Number(actor.scale) || 1));
    // Enforce strict area-preserving squash-and-stretch invariant: Sx * Sy = 1.0
    const safeSy = Math.max(0.7, Math.min(1.4, kin.scaleY || 1));
    const safeSx = 1 / safeSy;
    const facing = (actor.facing ?? 1) * (kin.facing < 0 ? -1 : 1);

    return {
      id: actor.id || `actor-${idx}`,
      slug: profile.slug,
      poseKey: kin.poseKey,
      phaseLabel: kin.phaseLabel,
      x: basePos[0] + kin.x * 0.72,
      y: basePos[1] + kin.y * 0.75,
      z: basePos[2],
      rotZ: kin.rotZ,
      scaleX: safeSx * baseScale,
      scaleY: safeSy * baseScale,
      facing,
      vfxOpacity: Math.min(1, kin.vfxOpacity + beatPulse * 0.28),
      vfxScale: kin.vfxScale + beatPulse * 0.2,
      vfxRotZ: kin.vfxRotZ
    };
  });

  const defaultBloom = vfxTheme === 'runic' || vfxTheme === 'embers' ? 0.82 : 0.46;
  const baseBloom = Number.isFinite(Number(activeShot?.bloomStrength)) ? Number(activeShot.bloomStrength) : defaultBloom;
  const bloomStrength = Math.max(0.15, Math.min(2.5, baseBloom + beatPulse * (vfxTheme === 'runic' ? 0.7 : 0.25)));
  const bokehFocus = Number.isFinite(Number(activeShot?.bokehFocus)) ? Number(activeShot.bokehFocus) : 5.8;
  const bokehAperture = Number.isFinite(Number(activeShot?.bokehAperture)) ? Number(activeShot.bokehAperture) : 0.00028;

  const skyboxUrl = activeShot?.skyboxUrl ?? spec.skyboxUrl;
  const backdropPlates = activeShot?.backdropPlates && activeShot.backdropPlates.length > 0
    ? activeShot.backdropPlates
    : (spec.backdropPlates && spec.backdropPlates.length > 0 ? spec.backdropPlates : undefined);
  const activeSubtitle = evaluateActiveSubtitle(spec.subtitleCues, timeSec);

  return {
    frameIndex,
    totalFrames,
    fps,
    timeSec,
    progress,
    shotId: activeShot?.id || `shot-${shotIndex}`,
    shotIndex,
    shotProgress,
    sceneType,
    vfxTheme,
    lightingPreset: lightConfig.id,
    lightConfig,
    cameraPosition,
    cameraTarget: camTarget,
    dutchDeg: baseDutch + shakeRollDeg,
    fov,
    trauma,
    shakeOffset: [shakeX, shakeY, shakeRollDeg],
    beatPulse,
    impactFlash,
    bloomStrength,
    bokehFocus,
    bokehAperture,
    skyboxUrl,
    backdropPlates,
    activeSubtitle,
    actors
  };
}
