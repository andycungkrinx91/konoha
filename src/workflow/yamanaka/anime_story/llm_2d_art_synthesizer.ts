'use strict';

/**
 * Text/LLM-driven 2D SVG scene synthesizer for Yamanaka 2D Studio (/yamanaka).
 * Strictly separated from 3D geometry synthesis: invokes the user's selected
 * bridged Text/LLM model (or Inherited Priority router) to synthesize custom,
 * prompt-faithful multi-scene SVG artwork, sanitizes the SVG for safe 2D
 * canvas/browser rendering, and surfaces clear errors on LLM failure.
 */

import * as modelRouter from '../../../mcp/three_asset/model_router';
import { detectPromptAnimalSubject, isCharacterSubjectPrompt, resolveEffectivePreset } from './prompt_characters';
import {
  assessScenePromptAlignment,
  assessSvgArtQuality,
  type SvgArtQualityReport,
  type SvgQualityContext
} from './svg_quality_guard';

const {
  resolveChatTargets,
  sendChatMessage,
  createTargetFailoverState,
  shouldSkipTarget,
  recordTargetFailure
} = modelRouter;

import { recoverPartialJsonScenes } from './llm_2d_json_recovery';

const MAX_2D_SYNTHESIS_ATTEMPTS = 24;
const MAX_2D_TOTAL_SCENES = 40;
const MAX_2D_BATCH_SCENES = 8;
const MAX_2D_ADAPTIVE_BATCH_SCENES = 3;
const MAX_2D_BATCH_TOKENS = 16384;

export interface Llm2DCharacterSpec {
  id: string;
  name: string;
  role?: string;
  species?: string;
  hairColor?: string;
  outfitColor?: string;
  accentColor?: string;
  heightScale?: number;
  pose?: string;
}

export interface Llm2DShotInput {
  id?: string;
  name?: string;
  sceneType?: string;
  lightingPreset?: string;
  cameraHint?: string;
  visualAction?: string;
  narration?: string;
}

export interface Llm2DSceneLayers {
  bg?: string;
  mid?: string;
  hero?: string;
  fg?: string;
}

export interface Llm2DSceneArtwork {
  shotId: string;
  name: string;
  caption: string;
  description?: string;
  cameraAngle?: string;
  actionBeat?: string;
  speaker?: string;
  speakerName?: string;
  dialogue?: string;
  svg: string;
  layers?: Llm2DSceneLayers;
}

export { assessSvgArtQuality, type SvgArtQualityReport, type SvgQualityContext };

export type Llm2DProgressHandler = NonNullable<Parameters<typeof sendChatMessage>[1]>['onProgress'];

export interface Synthesize2DArtOptions {
  prompt: string;
  preset?: string | null;
  model?: string | null;
  shots?: Llm2DShotInput[];
  characters?: readonly Llm2DCharacterSpec[];
  strictArtQuality?: boolean;
  timeoutMs?: number;
  stream?: boolean;
  onProgress?: Llm2DProgressHandler;
  homeDir?: string;
  pathEnv?: string;
  preferAcp?: boolean;
  clientAgentRunner?: modelRouter.RouterOptions['clientAgentRunner'];
  targetResolver?: (opts: modelRouter.RouterOptions) => modelRouter.ChatTarget[];
  chatSender?: typeof sendChatMessage;
}

export type Synthesize2DArtResult =
  | {
      ok: true;
      mode: 'llm_svg';
      modelUsed: string;
      title?: string;
      artStyle?: string;
      characters?: Llm2DCharacterSpec[];
      scenes: Llm2DSceneArtwork[];
      attemptedModels: string[];
    }
  | {
      ok: false;
      error: string;
      attemptedModels: string[];
    };

const MAX_SVG_BYTES = 256_000;
const DANGEROUS_TAG_RE = /<(script|iframe|object|embed|foreignObject|audio|video|applet|meta|link|base)\b[^>]*>[\s\S]*?<\/\1>|<(script|iframe|object|embed|foreignObject|audio|video|applet|meta|link|base)\b[^>]*\/?>/gi;
const EVENT_HANDLER_ATTR_RE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const EXTERNAL_URI_ATTR_RE = /\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:https?:|javascript:|vbscript:|data:(?!image\/(?:png|jpeg|webp);base64,))[^"]*"|'\s*(?:https?:|javascript:|vbscript:|data:(?!image\/(?:png|jpeg|webp);base64,))[^']*')/gi;
const CSS_URL_EXTERNAL_RE = /url\(\s*['"]?\s*(?:https?:|javascript:|data:)[^)]*\)/gi;
const STYLE_IMPORT_RE = /@import\b[^;]*;?/gi;
const SVG_SHAPE_RE = /<(path|rect|circle|ellipse|polygon|polyline|line|g|text|defs)\b/i;

function sanitizeErrorMessage(msg: unknown): string {
  return String(msg || 'Unknown LLM error')
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/(?:key|token|auth|bearer|credential)[:\s=]+[^\s,;"']+/gi, '$1: [REDACTED]')
    .slice(0, 260);
}



/**
 * Sanitizes an LLM-produced SVG fragment into a self-contained, XSS-safe
 * 640x360 SVG document suitable for data-URI <img> and HTML5 2D <canvas>.
 */
export function sanitizeGeneratedSvg(raw: unknown, qualityCtx?: SvgQualityContext): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/<svg\b[\s\S]*?<\/svg>/i);
  if (!match) return null;

  let svg = match[0]
    .replace(DANGEROUS_TAG_RE, '')
    .replace(EVENT_HANDLER_ATTR_RE, '')
    .replace(EXTERNAL_URI_ATTR_RE, '')
    .replace(CSS_URL_EXTERNAL_RE, 'none')
    .replace(STYLE_IMPORT_RE, '')
    .replace(/\bjavascript:/gi, '')
    .trim();

  if (svg.length > MAX_SVG_BYTES || !SVG_SHAPE_RE.test(svg)) {
    return null;
  }

  // Ensure xmlns and viewBox are present on the opening <svg> tag
  svg = svg.replace(/^<svg\b([^>]*)>/i, (_full, attrs: string) => {
    let nextAttrs = attrs;
    if (!/\bxmlns\s*=/i.test(nextAttrs)) {
      nextAttrs += ' xmlns="http://www.w3.org/2000/svg"';
    }
    if (!/\bviewBox\s*=/i.test(nextAttrs)) {
      nextAttrs += ' viewBox="0 0 640 360"';
    }
    if (!/\bwidth\s*=/i.test(nextAttrs)) {
      nextAttrs += ' width="640"';
    }
    if (!/\bheight\s*=/i.test(nextAttrs)) {
      nextAttrs += ' height="360"';
    }
    return `<svg${nextAttrs}>`;
  });

  if (qualityCtx && (qualityCtx.strictArtQuality || qualityCtx.prompt)) {
    const quality = assessSvgArtQuality(svg, qualityCtx);
    if (!quality.ok) return null;
  }

  return svg;
}

export function build2DSystemPrompt(prompt = '', preset = ''): string {
  const animalInfo = detectPromptAnimalSubject(prompt);
  const subjectAnatomyRule = animalInfo.isAnimal
    ? (animalInfo.isDuck || animalInfo.isAvian
        ? '- NON-HUMAN ANIMAL SUBJECTS ONLY: Every subject MUST be drawn as an expressive illustrated bird/duck, NEVER a human child or person. Draw authentic avian anatomy with curved Bezier <path d="M... C... Q..."> contours: feathered body and tail plume, graceful neck, rounded crown/cheek, curved orange beak/bill, layered wings with feather curves, webbed feet (or water ripples while swimming), and glossy eyes with white catchlights. NEVER draw human faces, noses, human hair, shirt collars, skirts, trousers, shoes, or human stick-figure lines.'
        : '- NON-HUMAN ANIMAL SUBJECTS ONLY: Every subject MUST be drawn as an expressive non-human animal/creature matching the prompt, NEVER a human. Draw authentic animal anatomy with curved Bezier <path d="M... C... Q..."> contours: snout/muzzle/ears, fur or feather silhouettes, tail, limbs/paws, and glossy animal eyes with catchlights. NEVER draw human clothing, shoes, school uniforms, or human stick-figure lines.')
    : '- When illustrating people or humanoid characters, draw anatomical multi-part curved Bezier <path d="M... C... Q..."> geometry: contoured jawline/face, nose shadow, expressive mouth and eyes (sclera, iris, pupil, white specular catchlight), layered hair silhouettes, neck, collars, torso/clothing folds, articulated arms/hands, and legs/shoes. For environments, props, vehicles, or creatures, draw rich multi-plane Bezier silhouettes with cel shading.';

  return [
    'You are Yamanaka Universal 2D Art & Animation Director, an expert storybook, anime, sci-fi, fantasy, and editorial vector illustrator.',
    'Generate publication-grade 2D cel-shaded illustrations AND a real, prompt-specific multi-shot storyboard in JSON.',
    'STRICT VISUAL & VECTOR ILLUSTRATION RULES:',
    '- Return ONLY valid JSON (no markdown fences or outside text): {"title":"...","artStyle":"...","characters":[{"id":"...","name":"...","species":"...","role":"...","outfitColor":"#...","accentColor":"#...","heightScale":1.0,"pose":"walk"}],"scenes":[{"name":"...","description":"...","cameraAngle":"...","actionBeat":"...","speaker":"...","speakerName":"...","dialogue":"...","caption":"...","svg":"<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 640 360\\">...</svg>"}]}.',
    '- Adapt visual style, color palette, mood, framing, lighting, and atmosphere creatively and faithfully to the user prompt (nature fable, storybook animal tale, slice-of-life drama, sci-fi, fantasy, educational story, product art, or action). NEVER force indoor rooms, bookshelves, fighting/combat poses, ninja tropes, or unrelated human casts onto outdoor or non-combat prompts.',
    '- Characters/subjects MUST use crisp 2D cel-shaded lineart (stroke="#1a1a2e" or "#0f172a", stroke-width="1.5" to "2.5", stroke-linejoin="round"), 2-tone cel shading using <defs> <linearGradient>/<radialGradient> plus shadow cutaway <path> shapes and crisp rim highlights.',
    subjectAnatomyRule,
    '- NEVER wrap subjects inside translucent or wireframe <rect>/<path> boxes, cards, or bounding frames. NEVER draw bare <circle> heads on <rect>/trapezoid/stick-figure <line> bodies.',
    `- Structure depth layers with <g id="layer-bg"> (painted sky/backdrop gradients matching the prompt environment), <g id="layer-mid"> (ground, riverbanks, ripples, architecture, or foliage), <g id="layer-hero"> (cel-shaded subjects with ink lineart), and <g id="layer-fg"> (sunbeams, water glints, leaves, mist, or particles)${preset ? ` styled cleanly for ${preset}` : ''}. Keep the prompt setting continuous across EVERY scene.`,
    '- Make every scene visually distinct in framing, pose, expression, lighting, and camera angle; NEVER duplicate SVG scenes.',
    '- Keep cast identity locked to prompt characters and preserve any provided narration verbatim; NEVER invent unrelated human names (e.g. Mio/Sora) when the prompt specifies other subjects, or stock filler.',
    '- Use ONLY safe self-contained SVG elements (<defs>, <linearGradient>, <radialGradient>, <stop>, <g>, <path>, <ellipse>, <circle>, <rect>, <polygon>, <polyline>, <line>, <text>). Never use <script>, <foreignObject>, external URLs, or event handlers.'
  ].join('\n');
}

export function build2DUserPrompt(
  prompt: string,
  preset: string,
  shots: Llm2DShotInput[],
  characters?: readonly Llm2DCharacterSpec[],
  batchLabel?: string
): string {
  const resolvedPreset = resolveEffectivePreset(prompt, preset);
  const animalInfo = detectPromptAnimalSubject(prompt);
  const effectiveShots = shots.length > 0 ? shots.slice(0, MAX_2D_BATCH_SCENES) : [
    { id: 'shot_1', name: 'establishing_wide_view' },
    { id: 'shot_2', name: 'subject_interaction' },
    { id: 'shot_3', name: 'expressive_closeup_beat' },
    { id: 'shot_4', name: 'closing_horizon_finale' }
  ];
  const count = effectiveShots.length;
  const shotDescriptions = effectiveShots.map((s, idx) => {
    const hints = [
      s.sceneType ? `mood=${s.sceneType}` : '',
      s.lightingPreset ? `light=${s.lightingPreset}` : '',
      s.cameraHint ? `camera=${s.cameraHint}` : '',
      s.visualAction ? `visual=${s.visualAction.slice(0, 90)}` : '',
      s.narration ? `narration="${s.narration.slice(0, 90)}"` : ''
    ].filter(Boolean).join(', ');
    return `Scene ${idx + 1} (${s.name || `scene_${idx + 1}`}${hints ? `; ${hints}` : ''})`;
  }).join('; ');

  const charHint = Array.isArray(characters) && characters.length > 0
    ? `Characters (LOCKED — keep exact species/names): ${characters.map((c) => `${c.name} (id="${c.id}"${c.species ? `, species=${c.species}` : ''}${c.role ? `, role=${c.role}` : ''}${c.heightScale ? `, heightScale=${c.heightScale}` : ''})`).join('; ')}`
    : 'Characters: infer ONLY prompt-authentic characters and species cleanly.';

  const styleGuide = animalInfo.isAnimal
    ? 'Art Requirement: expressive 2D cel-shaded non-human animal illustration (dark #1a1a2e ink outlines, curved Bezier feathers/beak/wings/webbed-feet contours, glossy animal eyes, setting continuity in every scene, ZERO humans, ZERO sticks/circles-on-boxes, ZERO wireframe box frames).'
    : isCharacterSubjectPrompt(prompt, resolvedPreset)
      ? 'Art Requirement: 2D anime cel-shaded character illustration (ink outlines #1a1a2e, layered Bezier hair & clothing folds or detailed creature contours, expressive eyes, natural proportions, zero wireframe/translucent bounding-box rects or circle-on-trapezoid schematics).'
      : `Art Requirement: detailed multi-layer cel/editorial vector illustration matching ${resolvedPreset} and the prompt mood.`;

  const settingLock = /\b(river|stream|pond|lake|ocean|sea|beach|meadow|forest|woods|garden|mountain|afternoon|sunset|sunrise|dawn|dusk|night|space|cosmos)\b/i.test(prompt)
    ? 'Setting Lock: preserve the prompt outdoor environment and time-of-day across ALL scenes; forbid unrelated indoor rooms or bookshelves.'
    : '';

  return [
    `Subject Prompt: "${prompt}"`,
    `Style Preset: ${resolvedPreset}`,
    charHint,
    styleGuide,
    ...(settingLock ? [settingLock] : []),
    `Required Distinct Scenes (${count}${batchLabel ? `, ${batchLabel}` : ''}): ${shotDescriptions}`,
    `Output strictly valid JSON with "title", "artStyle", "characters", and exact length ${count} in "scenes": {"title":"...","artStyle":"...","characters":[...],"scenes":[{"name":"...","description":"...","cameraAngle":"...","actionBeat":"...","speaker":"...","speakerName":"...","dialogue":"...","caption":"...","svg":"<svg ...><defs>...</defs><g id=\\"layer-bg\\">...</g><g id=\\"layer-mid\\">...</g><g id=\\"layer-hero\\">...</g><g id=\\"layer-fg\\">...</g></svg>"}]}`
  ].join('\n');
}

function sanitizeOptionalLayers(rawLayers: unknown): Llm2DSceneLayers | undefined {
  if (!rawLayers || typeof rawLayers !== 'object') return undefined;
  const src = rawLayers as Record<string, unknown>;
  const out: Llm2DSceneLayers = {};
  for (const key of ['bg', 'mid', 'hero', 'fg'] as const) {
    const safe = sanitizeGeneratedSvg(src[key]);
    if (safe) out[key] = safe;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

interface ParsedArtworkBundle {
  scenes: Llm2DSceneArtwork[];
  title?: string;
  artStyle?: string;
  characters?: Llm2DCharacterSpec[];
  qualityFailures: string[];
}

function sanitizeOptionalCharacters(rawChars: unknown): Llm2DCharacterSpec[] | undefined {
  if (!Array.isArray(rawChars) || rawChars.length === 0) return undefined;
  const out: Llm2DCharacterSpec[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rawChars.length && out.length < 8; i += 1) {
    const raw = rawChars[i] as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') continue;
    const rawName = typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : '';
    const rawId = typeof raw.id === 'string'
      ? raw.id.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32)
      : '';
    const id = rawId && !seenIds.has(rawId) ? rawId : `char_${out.length + 1}`;
    const name = rawName || id.replace(/_/g, ' ');
    seenIds.add(id);
    const scaleNum = typeof raw.heightScale === 'number' && Number.isFinite(raw.heightScale) && raw.heightScale > 0
      ? Number(Math.max(0.5, Math.min(1.4, raw.heightScale)).toFixed(2))
      : undefined;
    out.push({
      id,
      name,
      ...(typeof raw.role === 'string' && raw.role.trim() ? { role: raw.role.trim().slice(0, 40) } : {}),
      ...(typeof raw.species === 'string' && raw.species.trim() ? { species: raw.species.trim().slice(0, 40) } : {}),
      ...(typeof raw.hairColor === 'string' && /^#[0-9a-f]{3,8}$/i.test(raw.hairColor.trim()) ? { hairColor: raw.hairColor.trim() } : {}),
      ...(typeof raw.outfitColor === 'string' && /^#[0-9a-f]{3,8}$/i.test(raw.outfitColor.trim()) ? { outfitColor: raw.outfitColor.trim() } : {}),
      ...(typeof raw.accentColor === 'string' && /^#[0-9a-f]{3,8}$/i.test(raw.accentColor.trim()) ? { accentColor: raw.accentColor.trim() } : {}),
      ...(scaleNum !== undefined ? { heightScale: scaleNum } : {}),
      ...(typeof raw.pose === 'string' && raw.pose.trim() ? { pose: raw.pose.trim().slice(0, 32) } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

interface RawJsonSceneItem {
  name?: unknown;
  caption?: unknown;
  description?: unknown;
  cameraAngle?: unknown;
  actionBeat?: unknown;
  speaker?: unknown;
  speakerName?: unknown;
  dialogue?: unknown;
  svg?: unknown;
  layers?: unknown;
}

function parseJsonSceneItem(
  item: RawJsonSceneItem | null | undefined,
  fallbackShot: Llm2DShotInput | undefined,
  sceneIndex: number,
  qualityCtx: SvgQualityContext | undefined,
  seenSvgs: Set<string>,
  qualityFailures: string[]
): Llm2DSceneArtwork | null {
  const safeRaw = sanitizeGeneratedSvg(item?.svg);
  if (!safeRaw) return null;
  const description = typeof item?.description === 'string' ? item.description.trim().slice(0, 260) : '';
  const cameraAngle = typeof item?.cameraAngle === 'string' ? item.cameraAngle.trim().slice(0, 80) : '';
  const actionBeat = typeof item?.actionBeat === 'string' ? item.actionBeat.trim().slice(0, 180) : '';
  const speaker = typeof item?.speaker === 'string' ? item.speaker.trim().slice(0, 48) : '';
  const speakerName = typeof item?.speakerName === 'string' ? item.speakerName.trim().slice(0, 60) : '';
  const dialogue = typeof item?.dialogue === 'string' ? item.dialogue.trim().slice(0, 220) : '';
  const sceneName = typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : String(fallbackShot?.name || `scene_${sceneIndex + 1}`);
  const caption = typeof item?.caption === 'string' ? item.caption.trim().slice(0, 180) : (description.slice(0, 180) || '');

  if (qualityCtx) {
    const report = assessSvgArtQuality(safeRaw, qualityCtx);
    const alignmentReasons = qualityCtx.prompt
      ? assessScenePromptAlignment({ name: sceneName, caption, description, actionBeat, speakerName, svg: safeRaw }, qualityCtx.prompt)
      : [];
    if (!report.ok || alignmentReasons.length > 0) {
      qualityFailures.push(...report.reasons, ...alignmentReasons);
      return null;
    }
  }
  const fingerprint = safeRaw.replace(/\s+/g, ' ').trim();
  if (seenSvgs.has(fingerprint)) return null;
  seenSvgs.add(fingerprint);

  const layers = sanitizeOptionalLayers(item?.layers);
  return {
    shotId: String(fallbackShot?.id || `shot_${sceneIndex + 1}`),
    name: sceneName,
    caption,
    ...(description ? { description } : {}),
    ...(cameraAngle ? { cameraAngle } : {}),
    ...(actionBeat ? { actionBeat } : {}),
    ...(speaker ? { speaker } : {}),
    ...(speakerName ? { speakerName } : {}),
    ...(dialogue ? { dialogue } : {}),
    svg: safeRaw,
    ...(layers ? { layers } : {})
  };
}

function recordAttemptedModel(attemptedModels: string[], targetModel: string): void {
  const clean = String(targetModel || '').trim();
  if (clean && !attemptedModels.includes(clean)) attemptedModels.push(clean);
}

function recoverPartialJsonBundle(cleanJson: string, shots: Llm2DShotInput[], qualityCtx?: SvgQualityContext): ParsedArtworkBundle | null {
  const maxScenes = Math.max(MAX_2D_TOTAL_SCENES, shots.length || 4);
  const recovered = recoverPartialJsonScenes(cleanJson, maxScenes);
  if (!recovered) return null;
  const scenes: Llm2DSceneArtwork[] = [];
  const seenSvgs = new Set<string>();
  const qualityFailures: string[] = [];
  for (const rawItem of recovered.rawScenes) {
    const entry = parseJsonSceneItem(rawItem as RawJsonSceneItem, shots[scenes.length] || shots[0], scenes.length, qualityCtx, seenSvgs, qualityFailures);
    if (entry) scenes.push(entry);
  }
  if (scenes.length === 0 && qualityFailures.length === 0) return null;
  const characters = sanitizeOptionalCharacters(recovered.rawCharacters);
  return {
    scenes,
    qualityFailures,
    ...(recovered.title ? { title: recovered.title } : {}),
    ...(recovered.artStyle ? { artStyle: recovered.artStyle } : {}),
    ...(characters ? { characters } : {})
  };
}

function parseJsonScenes(trimmed: string, shots: Llm2DShotInput[], qualityCtx?: SvgQualityContext): ParsedArtworkBundle | null {
  const cleanJson = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    const match = cleanJson.match(/\{[\s\S]*\}/);
    if (!match) return recoverPartialJsonBundle(cleanJson, shots, qualityCtx);
    const parsed = JSON.parse(match[0]) as { title?: unknown; artStyle?: unknown; characters?: unknown; scenes?: RawJsonSceneItem[] };
    if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) return null;
    const scenes: Llm2DSceneArtwork[] = [];
    const seenSvgs = new Set<string>();
    const qualityFailures: string[] = [];
    const maxScenes = Math.max(MAX_2D_TOTAL_SCENES, shots.length || 4);
    for (let i = 0; i < parsed.scenes.length && scenes.length < maxScenes; i += 1) {
      const entry = parseJsonSceneItem(parsed.scenes[i], shots[scenes.length] || shots[0], scenes.length, qualityCtx, seenSvgs, qualityFailures);
      if (entry) scenes.push(entry);
    }
    const characters = sanitizeOptionalCharacters(parsed.characters);
    const title = typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim().slice(0, 90) : undefined;
    const artStyle = typeof parsed.artStyle === 'string' && parsed.artStyle.trim() ? parsed.artStyle.trim().slice(0, 48) : undefined;
    if (scenes.length === 0 && qualityFailures.length === 0) return null;
    return { scenes, qualityFailures, ...(title ? { title } : {}), ...(artStyle ? { artStyle } : {}), ...(characters ? { characters } : {}) };
  } catch { return recoverPartialJsonBundle(cleanJson, shots, qualityCtx); }
}

function parse2DArtworkResponse(text: string, shots: Llm2DShotInput[], qualityCtx?: SvgQualityContext): ParsedArtworkBundle | null {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();

  // Parse structured JSON scene payload when present
  const fromJson = parseJsonScenes(trimmed, shots, qualityCtx);
  if (fromJson) return fromJson;

  // Extract raw <svg>...</svg> blocks when the model emits bare SVG markup
  const svgMatches = trimmed.match(/<svg\b[\s\S]*?<\/svg>/gi);
  if (!svgMatches || svgMatches.length === 0) return null;
  const scenes: Llm2DSceneArtwork[] = [];
  const seenSvgs = new Set<string>();
  const qualityFailures: string[] = [];
  const maxScenes = Math.max(MAX_2D_TOTAL_SCENES, shots.length || 4);
  for (let i = 0; i < svgMatches.length && scenes.length < maxScenes; i += 1) {
    const safeSvg = sanitizeGeneratedSvg(svgMatches[i]);
    if (!safeSvg) continue;
    if (qualityCtx) {
      const report = assessSvgArtQuality(safeSvg, qualityCtx);
      if (!report.ok) {
        qualityFailures.push(...report.reasons);
        continue;
      }
    }
    const fingerprint = safeSvg.replace(/\s+/g, ' ').trim();
    if (seenSvgs.has(fingerprint)) continue;
    seenSvgs.add(fingerprint);
    const fallbackShot = shots[scenes.length] || shots[0];
    scenes.push({
      shotId: String(fallbackShot?.id || `shot_${scenes.length + 1}`),
      name: String(fallbackShot?.name || `scene_${scenes.length + 1}`),
      caption: '',
      svg: safeSvg
    });
  }
  return scenes.length > 0 || qualityFailures.length > 0 ? { scenes, qualityFailures } : null;
}

function appendUniqueBundleScenes(
  bundle: { scenes: Llm2DSceneArtwork[] },
  shots: readonly Llm2DShotInput[],
  seenSvgs: Set<string>,
  mergedScenes: Llm2DSceneArtwork[]
): void {
  for (const sc of bundle.scenes) {
    const fp = sc.svg.replace(/\s+/g, ' ').trim();
    if (seenSvgs.has(fp)) continue;
    seenSvgs.add(fp);
    const assignedShot = shots[mergedScenes.length];
    mergedScenes.push({
      ...sc,
      shotId: assignedShot?.id ? String(assignedShot.id) : sc.shotId,
    });
  }
}

async function synthesizeBatchesForTarget(params: {
  target: ReturnType<typeof resolveChatTargets>[number];
  targetModel: string;
  options: Synthesize2DArtOptions;
  prompt: string;
  effectivePreset: string;
  system: string;
  qualityCtx: SvgQualityContext;
  shots: Llm2DShotInput[];
  batches: Llm2DShotInput[][];
  requiredDistinctCount: number;
  sendChat: typeof sendChatMessage;
  attemptedModels: string[];
}): Promise<{ ok: true; result: Synthesize2DArtResult } | { ok: false; error: string }> {
  const { target, targetModel, options, prompt, effectivePreset, system, qualityCtx, shots, batches, requiredDistinctCount, sendChat, attemptedModels } = params;
  const mergedScenes: Llm2DSceneArtwork[] = [];
  const seenSvgs = new Set<string>();
  let mergedTitle: string | undefined;
  let mergedArtStyle: string | undefined;
  let mergedCharacters: Llm2DCharacterSpec[] | undefined;
  let modelUsed = targetModel;
  const batchFailures: string[] = [];

  let cursor = 0;
  let currentBatchSize = Math.max(1, Math.min(MAX_2D_BATCH_SCENES, batches[0]?.length || MAX_2D_BATCH_SCENES));
  let callCount = 0;
  const maxTargetCalls = Math.max(10, Math.ceil(shots.length / 2) + 4);
  while (mergedScenes.length < requiredDistinctCount && cursor < shots.length && callCount < maxTargetCalls) {
    const batchShots = shots.slice(cursor, cursor + currentBatchSize);
    const batchLabel = shots.length > batchShots.length ? `shots ${cursor + 1}-${cursor + batchShots.length}/${shots.length}` : undefined;
    const basePrompt = build2DUserPrompt(prompt, effectivePreset, batchShots, options.characters, batchLabel);
    const userText = `${basePrompt}\nCOMPACT SVG BUDGET: Keep each scene <svg> crisp (< 3KB, <= 12 clean cel-shaded paths + <defs>) so the complete JSON batch finishes without truncation.`;
    const batchTimeout = options.timeoutMs || (shots.length > MAX_2D_BATCH_SCENES ? 90000 : 45000);
    const parseTargetShots = mergedScenes.length === 0 && shots.length > batchShots.length ? shots : shots.slice(cursor);

    callCount += 1;
    recordAttemptedModel(attemptedModels, targetModel);
    const response = await sendChat(target, {
      system,
      userText,
      model: target.model || options.model || undefined,
      temperature: 0.35,
      max_tokens: MAX_2D_BATCH_TOKENS,
      timeoutMs: batchTimeout,
      stream: options.stream !== false,
      ...(options.onProgress ? { onProgress: options.onProgress } : {})
    });
    const rawText = String(response.text || response.content || '');
    let bundle = parse2DArtworkResponse(rawText, parseTargetShots, qualityCtx);
    modelUsed = response.model_used || modelUsed;

    if (bundle && bundle.scenes.length === 0 && bundle.qualityFailures.length > 0 && callCount < maxTargetCalls) {
      const critique = [...new Set(bundle.qualityFailures)].slice(0, 3).join('; ');
      const animalRetry = detectPromptAnimalSubject(prompt);
      const anatomyHint = animalRetry.isAnimal
        ? 'Draw expressive non-human animal anatomy with >= 4 curved Bezier <path> contours (feathers/fur, curved beak or muzzle, wings/paws, glossy eyes), NEVER human hair/clothing/shoes or invented human names, and keep the prompt setting across every scene'
        : 'Draw rich cel-shaded Bezier <path> contours (>= 4 curved contours, detailed subjects/environments), matching the prompt mood and setting';
      const refinePrompt = `${userText}\nQUALITY REJECTION CORRECTION: Your previous SVG was rejected (${critique}). Redraw EVERY scene cleanly: ${anatomyHint}, dark #1a1a2e ink outlines, <defs> cel gradients, and ZERO wireframe/translucent bounding-box wrappers or circle-on-box stick figures.`;
      callCount += 1;
      recordAttemptedModel(attemptedModels, targetModel);
      const retryResponse = await sendChat(target, {
        system,
        userText: refinePrompt,
        model: target.model || options.model || undefined,
        temperature: 0.3,
        max_tokens: MAX_2D_BATCH_TOKENS,
        timeoutMs: batchTimeout,
        stream: options.stream !== false,
        ...(options.onProgress ? { onProgress: options.onProgress } : {})
      });
      bundle = parse2DArtworkResponse(retryResponse.text || retryResponse.content || '', parseTargetShots, qualityCtx);
      modelUsed = retryResponse.model_used || modelUsed;
    }

    const beforeCount = mergedScenes.length;
    if (bundle) {
      if (!mergedTitle && bundle.title) mergedTitle = bundle.title;
      if (!mergedArtStyle && bundle.artStyle) mergedArtStyle = bundle.artStyle;
      if (!mergedCharacters && bundle.characters) mergedCharacters = bundle.characters;
      batchFailures.push(...bundle.qualityFailures);
      appendUniqueBundleScenes(bundle, shots, seenSvgs, mergedScenes);
    }
    const added = mergedScenes.length - beforeCount;
    if (added === 0) {
      // Retry once with compact sub-batch size (2) if a large batch truncated with zero intact scenes.
      if (currentBatchSize > 2 && mergedScenes.length === 0 && (!bundle || bundle.qualityFailures.length === 0) && rawText.length > 800 && callCount < maxTargetCalls) {
        currentBatchSize = 2;
        continue;
      }
      break;
    }
    cursor = mergedScenes.length;
    if (added < batchShots.length) {
      currentBatchSize = Math.max(2, Math.min(MAX_2D_ADAPTIVE_BATCH_SCENES, added));
    }
  }

  if (mergedScenes.length >= requiredDistinctCount) {
    return {
      ok: true,
      result: {
        ok: true,
        mode: 'llm_svg',
        modelUsed,
        ...(mergedTitle ? { title: mergedTitle } : {}),
        ...(mergedArtStyle ? { artStyle: mergedArtStyle } : {}),
        ...(mergedCharacters ? { characters: mergedCharacters } : {}),
        scenes: options.shots?.length ? mergedScenes.slice(0, requiredDistinctCount) : mergedScenes,
        attemptedModels
      }
    };
  }
  if (batchFailures.length > 0) {
    const reasons = [...new Set(batchFailures)].slice(0, 3).join('; ');
    return { ok: false, error: `Model "${targetModel}" produced low-quality geometric/primitive SVG (${reasons})` };
  }
  return {
    ok: false,
    error: mergedScenes.length > 0
      ? `Model "${targetModel}" returned ${mergedScenes.length} distinct 2D scene(s) for ${requiredDistinctCount} shots`
      : `Model "${targetModel}" returned unparseable 2D SVG output`
  };
}

export async function synthesize2DScenesWithLlm(options: Synthesize2DArtOptions): Promise<Synthesize2DArtResult> {
  const prompt = String(options.prompt || '').trim();
  if (!prompt) {
    return { ok: false, error: 'Prompt is required for 2D LLM synthesis.', attemptedModels: [] };
  }

  const resolveTargets = options.targetResolver || resolveChatTargets;
  const sendChat = options.chatSender || sendChatMessage;
  const explicitShots = Array.isArray(options.shots) && options.shots.length > 0;
  const shots = explicitShots
    ? options.shots!.slice(0, MAX_2D_TOTAL_SCENES)
    : [{ id: 'shot_1', name: 'hero_view' }, { id: 'shot_2', name: 'detail_closeup' }];
  const requiredDistinctCount = explicitShots ? Math.min(MAX_2D_TOTAL_SCENES, shots.length) : 1;

  const targets = resolveTargets({
    model: options.model || null,
    ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    ...(options.pathEnv !== undefined ? { pathEnv: options.pathEnv } : {}),
    ...(options.preferAcp !== undefined ? { preferAcp: options.preferAcp } : {}),
    ...(options.clientAgentRunner ? { clientAgentRunner: options.clientAgentRunner } : {})
  });
  if (!targets || targets.length === 0) {
    const modelHint = options.model ? ` (${options.model})` : '';
    return {
      ok: false,
      error: `No active Text/LLM model endpoint configured${modelHint}. Configure 9router or an LLM bridge in Settings to generate prompt-accurate 2D art.`,
      attemptedModels: []
    };
  }

  const effectivePreset = resolveEffectivePreset(prompt, options.preset);
  const system = build2DSystemPrompt(prompt, effectivePreset);
  const qualityCtx: SvgQualityContext = { prompt, preset: effectivePreset, strictArtQuality: options.strictArtQuality };
  const batches: Llm2DShotInput[][] = [];
  for (let i = 0; i < shots.length; i += MAX_2D_BATCH_SCENES) {
    batches.push(shots.slice(i, i + MAX_2D_BATCH_SCENES));
  }

  const normalizeRequested = (raw: unknown): string =>
    String(raw || '').trim().replace(/^(?:9router[/-])+/i, '').replace(/:(?:none|low|medium|high|max|auto|xhigh|thinking)$/i, '').trim().toLowerCase();
  const explicitRaw = typeof options.model === 'string' && options.model !== '__custom__' ? options.model.trim() : '';
  const isExplicitCliPrefix = /^(?:claude|claudecode|codex|opencode|command-?code|omp|pi(?:\.dev)?|cursor|agy|antigravity|client:)(?:\/|$)/i.test(explicitRaw);
  const normRequested = normalizeRequested(explicitRaw);
  const attemptedModels: string[] = [];
  const failoverState = createTargetFailoverState();
  let lastError = 'LLM returned empty or invalid 2D SVG output';
  let primaryRequestedError: string | null = null;
  let firstNonAuthError: string | null = null;

  for (const target of targets) {
    if (shouldSkipTarget(target, failoverState)) continue;
    const targetModel = String(target.model || options.model || 'default');
    const normTarget = normalizeRequested(targetModel);
    if (normRequested && !isExplicitCliPrefix && target.kind === 'client_agent' && normTarget !== normRequested && target.client !== 'antigravity') continue;
    const isRequestedTarget = Boolean(normRequested && normTarget === normRequested);
    try {
      const attempt = await synthesizeBatchesForTarget({
        target, targetModel, options, prompt, effectivePreset, system, qualityCtx, shots, batches, requiredDistinctCount, sendChat, attemptedModels
      });
      if (attempt.ok) return attempt.result;
      if (isRequestedTarget && !primaryRequestedError) primaryRequestedError = attempt.error;
      else if (!firstNonAuthError) firstNonAuthError = attempt.error;
      lastError = attempt.error;
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
      const errMeta = err as { authRequired?: boolean; status?: number } | null;
      const isAuthErr = Boolean(errMeta?.authRequired || errMeta?.status === 401 || /Authentication failed|cmd login|Please sign in/i.test(msg));
      recordTargetFailure(target, err, failoverState);
      const errText = `Model "${targetModel}" failed: ${msg}`;
      if (isRequestedTarget && !primaryRequestedError) primaryRequestedError = errText;
      else if (!isAuthErr && !firstNonAuthError) firstNonAuthError = errText;
      if (!isAuthErr || (!primaryRequestedError && !firstNonAuthError)) lastError = errText;
    }
    if (attemptedModels.length >= MAX_2D_SYNTHESIS_ATTEMPTS) break;
  }

  const headlineError = primaryRequestedError || firstNonAuthError || lastError;
  return {
    ok: false,
    error: `2D LLM art synthesis failed (${headlineError}). Tried: ${attemptedModels.join(', ')}.`,
    attemptedModels
  };
}
