'use strict';

/**
 * Text/LLM-driven 2D SVG scene synthesizer for Yamanaka 2D Studio (/yamanaka).
 * Strictly separated from 3D geometry synthesis: invokes the user's selected
 * bridged Text/LLM model (or Inherited Priority router) to synthesize custom,
 * prompt-faithful multi-scene SVG artwork, sanitizes the SVG for safe 2D
 * canvas/browser rendering, and surfaces clear errors on LLM failure.
 */

import * as modelRouter from '../../../mcp/three_asset/model_router';

const { resolveChatTargets, sendChatMessage } = modelRouter;

export interface Llm2DShotInput {
  id?: string;
  name?: string;
  sceneType?: string;
  cameraHint?: string;
}

export interface Llm2DSceneArtwork {
  shotId: string;
  name: string;
  caption: string;
  svg: string;
}

export interface Synthesize2DArtOptions {
  prompt: string;
  preset?: string | null;
  model?: string | null;
  shots?: Llm2DShotInput[];
  timeoutMs?: number;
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
    '3. Each scene in "scenes" MUST have a distinct framing or angle (e.g. wide hero view vs macro detail close-up).',
    '4. Use ONLY safe self-contained SVG elements (<defs>, <linearGradient>, <radialGradient>, <g>, <rect>, <circle>, <ellipse>, <path>, <polygon>, <polyline>, <line>, <text>). Never use <script>, <foreignObject>, external URLs, or event handlers.',
    '5. Fill the full 640x360 viewBox with a rich cohesive background, grounded lighting, and layered vector shapes (at least 12 shapes per scene).'
  ].join('\n');
}

function build2DUserPrompt(prompt: string, preset: string, shots: Llm2DShotInput[]): string {
  const count = Math.max(1, Math.min(4, shots.length || 2));
  const shotDescriptions = (shots.length > 0 ? shots.slice(0, count) : [
    { id: 'shot_1', name: 'hero_wide_view' },
    { id: 'shot_2', name: 'detail_closeup' }
  ]).map((s, idx) => `Scene ${idx + 1} (${s.name || `scene_${idx + 1}`}${s.cameraHint ? `, ${s.cameraHint}` : ''})`).join('; ');

  return [
    `Subject Prompt: "${prompt}"`,
    `Style Preset: ${preset || 'product_shot'}`,
    `Required Scenes (${count}): ${shotDescriptions}`,
    'Output strictly valid JSON: {"scenes":[{"name":"...","caption":"...","svg":"<svg ...>...</svg>"}]}'
  ].join('\n');
}

function parseJsonScenes(trimmed: string, shots: Llm2DShotInput[]): Llm2DSceneArtwork[] | null {
  try {
    const cleanJson = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const match = cleanJson.match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]) as { scenes?: Array<{ name?: unknown; caption?: unknown; svg?: unknown }> };
    if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) return null;
    const scenes: Llm2DSceneArtwork[] = [];
    for (let i = 0; i < parsed.scenes.length; i += 1) {
      const item = parsed.scenes[i];
      const safeSvg = sanitizeGeneratedSvg(item?.svg);
      if (!safeSvg) continue;
      const fallbackShot = shots[i] || shots[0];
      scenes.push({
        shotId: String(fallbackShot?.id || `shot_${i + 1}`),
        name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : String(fallbackShot?.name || `scene_${i + 1}`),
        caption: typeof item?.caption === 'string' ? item.caption.trim().slice(0, 180) : '',
        svg: safeSvg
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
  for (let i = 0; i < svgMatches.length && i < 4; i += 1) {
    const safeSvg = sanitizeGeneratedSvg(svgMatches[i]);
    if (!safeSvg) continue;
    const fallbackShot = shots[i] || shots[0];
    scenes.push({
      shotId: String(fallbackShot?.id || `shot_${i + 1}`),
      name: String(fallbackShot?.name || `scene_${i + 1}`),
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
  const shots = Array.isArray(options.shots) && options.shots.length > 0
    ? options.shots
    : [{ id: 'shot_1', name: 'hero_view' }, { id: 'shot_2', name: 'detail_closeup' }];

  const targets = resolveTargets({ model: options.model || null });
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
  const deadBaseUrls = new Set<string>();
  let lastError = 'LLM returned empty or invalid 2D SVG output';

  for (const target of targets) {
    const base = target.target_url || target.baseUrl;
    if (deadBaseUrls.has(base)) continue;
    const targetModel = String(target.model || options.model || 'default');
    attemptedModels.push(targetModel);
    try {
      const response = await sendChat(target, {
        system,
        userText,
        model: target.model || options.model || undefined,
        temperature: 0.35,
        max_tokens: 8192,
        timeoutMs: options.timeoutMs || 45000
      });
      const scenes = parse2DArtworkResponse(response.text || response.content || '', shots);
      if (scenes && scenes.length > 0) {
        return {
          ok: true,
          mode: 'llm_svg',
          modelUsed: response.model_used || targetModel,
          scenes,
          attemptedModels
        };
      }
      lastError = `Model "${targetModel}" returned unparseable 2D SVG output`;
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
      const netErr = err as { networkFailure?: boolean };
      if (netErr?.networkFailure || /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|unreachable/i.test(msg)) {
        deadBaseUrls.add(base);
      }
      lastError = `Model "${targetModel}" failed: ${msg}`;
    }
    if (attemptedModels.length >= 4) break;
  }

  return {
    ok: false,
    error: `2D LLM art synthesis failed (${lastError}). Tried: ${attemptedModels.join(', ')}.`,
    attemptedModels
  };
}
