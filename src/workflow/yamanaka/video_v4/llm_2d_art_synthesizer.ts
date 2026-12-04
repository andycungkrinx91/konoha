'use strict';

/**
 * Text/LLM-driven 2D SVG scene synthesizer for Yamanaka 2D Studio (/yamanaka).
 * Strictly separated from 3D geometry synthesis: invokes the user's selected
 * bridged Text/LLM model (or Inherited Priority router) to synthesize custom,
 * prompt-faithful multi-scene SVG artwork, sanitizes the SVG for safe 2D
 * canvas/browser rendering, and surfaces clear errors on LLM failure.
 */

import * as modelRouter from '../../../mcp/three_asset/model_router';

const {
  resolveChatTargets,
  sendChatMessage,
  createTargetFailoverState,
  shouldSkipTarget,
  recordTargetFailure
} = modelRouter;

const MAX_2D_SYNTHESIS_ATTEMPTS = 16;

export interface Llm2DShotInput {
  id?: string;
  name?: string;
  sceneType?: string;
  cameraHint?: string;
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
  svg: string;
  layers?: Llm2DSceneLayers;
}

export type Llm2DProgressHandler = NonNullable<Parameters<typeof sendChatMessage>[1]>['onProgress'];

export interface Synthesize2DArtOptions {
  prompt: string;
  preset?: string | null;
  model?: string | null;
  shots?: Llm2DShotInput[];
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
      scenes: Llm2DSceneArtwork[];
      attemptedModels: string[];
    }
  | {
      ok: false;
      error: string;
      attemptedModels: string[];
    };

const MAX_SVG_BYTES = 48_000;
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
export function sanitizeGeneratedSvg(raw: unknown): string | null {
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

  return svg;
}

function build2DSystemPrompt(): string {
  return [
    'You are Yamanaka 2D Art Director, an expert SVG illustrator.',
    'Generate crisp, recognizable, publication-grade 2D vector illustrations that strictly depict the exact subject requested by the user.',
    'RULES:',
    '1. Return ONLY a valid JSON object with no markdown prose outside it: {"scenes":[{"name":"...","caption":"...","svg":"<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 640 360\\">...</svg>"}]}.',
    '2. Every scene MUST faithfully illustrate the exact requested subject with clear, recognizable silhouette, proportions, shading gradients (<linearGradient>/<radialGradient>), highlights, shadows, and details.',
    '   - Example: "2 side windows" MUST draw two distinct framed windows side-by-side with wooden/metal frames, glass panes, mullions, sills, sky/light outside, and interior wall framing.',
    '   - Example: "glass eye" MUST draw a realistic glass eyeball with sclera sphere, layered radial iris fibers, deep pupil, curved corneal specular highlight, and glass refraction.',
    '3. Each scene in "scenes" MUST have a distinct composition, framing, or angle (e.g. establishing wide shot, subject action close-up, atmospheric pan, climax/finale frame) and NEVER duplicate the same SVG across shots.',
    '4. Structure SVG artwork into semantic depth groups so downstream motion compositors can animate parallax layers independently: wrap background in <g id="layer-bg">, midground in <g id="layer-mid">, main subject in <g id="layer-hero">, and foreground particles/framing in <g id="layer-fg">.',
    '5. Use ONLY safe self-contained SVG elements (<defs>, <linearGradient>, <radialGradient>, <g>, <rect>, <circle>, <ellipse>, <path>, <polygon>, <polyline>, <line>, <text>). Never use <script>, <foreignObject>, external URLs, or event handlers.',
    '6. Fill the full 640x360 viewBox with a rich cohesive background, grounded lighting, and layered vector shapes (at least 12 shapes per scene).'
  ].join('\n');
}

function build2DUserPrompt(prompt: string, preset: string, shots: Llm2DShotInput[]): string {
  const count = Math.max(1, Math.min(8, shots.length || 4));
  const shotDescriptions = (shots.length > 0 ? shots.slice(0, count) : [
    { id: 'shot_1', name: 'establishing_wide_view' },
    { id: 'shot_2', name: 'subject_focus_view' },
    { id: 'shot_3', name: 'dynamic_angle_beat' },
    { id: 'shot_4', name: 'climax_finale_frame' }
  ]).map((s, idx) => `Scene ${idx + 1} (${s.name || `scene_${idx + 1}`}${s.cameraHint ? `, ${s.cameraHint}` : ''})`).join('; ');

  return [
    `Subject Prompt: "${prompt}"`,
    `Style Preset: ${preset || 'product_shot'}`,
    `Required Distinct Scenes (${count}): ${shotDescriptions}`,
    `Output strictly valid JSON with exact length ${count} in "scenes": {"scenes":[{"name":"...","caption":"...","svg":"<svg ...><g id=\\"layer-bg\\">...</g><g id=\\"layer-mid\\">...</g><g id=\\"layer-hero\\">...</g><g id=\\"layer-fg\\">...</g></svg>"}]}`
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

function parseJsonScenes(trimmed: string, shots: Llm2DShotInput[]): Llm2DSceneArtwork[] | null {
  try {
    const cleanJson = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const match = cleanJson.match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]) as { scenes?: Array<{ name?: unknown; caption?: unknown; svg?: unknown; layers?: unknown }> };
    if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) return null;
    const scenes: Llm2DSceneArtwork[] = [];
    const seenSvgs = new Set<string>();
    const maxScenes = Math.max(8, shots.length || 4);
    for (let i = 0; i < parsed.scenes.length && scenes.length < maxScenes; i += 1) {
      const item = parsed.scenes[i];
      const safeSvg = sanitizeGeneratedSvg(item?.svg);
      if (!safeSvg) continue;
      const fingerprint = safeSvg.replace(/\s+/g, ' ').trim();
      if (seenSvgs.has(fingerprint)) continue;
      seenSvgs.add(fingerprint);
      const fallbackShot = shots[scenes.length] || shots[0];
      const layers = sanitizeOptionalLayers(item?.layers);
      scenes.push({
        shotId: String(fallbackShot?.id || `shot_${scenes.length + 1}`),
        name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : String(fallbackShot?.name || `scene_${scenes.length + 1}`),
        caption: typeof item?.caption === 'string' ? item.caption.trim().slice(0, 180) : '',
        svg: safeSvg,
        ...(layers ? { layers } : {})
      });
    }
    return scenes.length > 0 ? scenes : null;
  } catch {
    return null;
  }
}

function parse2DArtworkResponse(text: string, shots: Llm2DShotInput[]): Llm2DSceneArtwork[] | null {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();

  // Parse structured JSON scene payload when present
  const fromJson = parseJsonScenes(trimmed, shots);
  if (fromJson) return fromJson;

  // Extract raw <svg>...</svg> blocks when the model emits bare SVG markup
  const svgMatches = trimmed.match(/<svg\b[\s\S]*?<\/svg>/gi);
  if (!svgMatches || svgMatches.length === 0) return null;
  const scenes: Llm2DSceneArtwork[] = [];
  const seenSvgs = new Set<string>();
  const maxScenes = Math.max(8, shots.length || 4);
  for (let i = 0; i < svgMatches.length && scenes.length < maxScenes; i += 1) {
    const safeSvg = sanitizeGeneratedSvg(svgMatches[i]);
    if (!safeSvg) continue;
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
  return scenes.length > 0 ? scenes : null;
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
    ? options.shots!
    : [{ id: 'shot_1', name: 'hero_view' }, { id: 'shot_2', name: 'detail_closeup' }];
  const requiredDistinctCount = explicitShots ? Math.min(8, shots.length) : 1;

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

  const system = build2DSystemPrompt();
  const userText = build2DUserPrompt(prompt, String(options.preset || 'product_shot'), shots);
  const attemptedModels: string[] = [];
  const failoverState = createTargetFailoverState();
  let lastError = 'LLM returned empty or invalid 2D SVG output';

  for (const target of targets) {
    if (shouldSkipTarget(target, failoverState)) continue;
    const targetModel = String(target.model || options.model || 'default');
    attemptedModels.push(targetModel);
    try {
      const response = await sendChat(target, {
        system,
        userText,
        model: target.model || options.model || undefined,
        temperature: 0.35,
        max_tokens: 8192,
        timeoutMs: options.timeoutMs || 45000,
        stream: options.stream !== false,
        ...(options.onProgress ? { onProgress: options.onProgress } : {})
      });
      const scenes = parse2DArtworkResponse(response.text || response.content || '', shots);
      if (scenes && scenes.length >= requiredDistinctCount) {
        return {
          ok: true,
          mode: 'llm_svg',
          modelUsed: response.model_used || targetModel,
          scenes,
          attemptedModels
        };
      }
      lastError = scenes && scenes.length > 0
        ? `Model "${targetModel}" returned ${scenes.length} distinct 2D scene(s) for ${requiredDistinctCount} shots`
        : `Model "${targetModel}" returned unparseable 2D SVG output`;
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
      recordTargetFailure(target, err, failoverState);
      lastError = `Model "${targetModel}" failed: ${msg}`;
    }
    if (attemptedModels.length >= MAX_2D_SYNTHESIS_ATTEMPTS) break;
  }

  return {
    ok: false,
    error: `2D LLM art synthesis failed (${lastError}). Tried: ${attemptedModels.join(', ')}.`,
    attemptedModels
  };
}
