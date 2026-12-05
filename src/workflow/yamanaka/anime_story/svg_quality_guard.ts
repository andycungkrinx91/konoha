'use strict';

import {
  ANIMAL_SUBJECT_RE,
  detectPromptAnimalSubject,
  isCharacterSubjectPrompt,
  resolveEffectivePreset
} from './prompt_characters';

export interface SvgQualityContext {
  prompt?: string;
  preset?: string | null;
  strictArtQuality?: boolean;
}

export interface SvgArtQualityReport {
  ok: boolean;
  reasons: string[];
  pathCount: number;
  curvedPathCount: number;
  shapeCount: number;
  hasWrapperBox: boolean;
}

export interface SceneAlignmentInput {
  name?: string;
  caption?: string;
  description?: string;
  actionBeat?: string;
  speakerName?: string;
  svg: string;
}

const CURVED_PATH_RE = /<path\b[^>]*\bd\s*=\s*(?:"[^"]*[CcQqSsTtAa][^"]*"|'[^']*[CcQqSsTtAa][^']*')/gi;
const TRANSLUCENT_OPACITY_RE = /\b(?:fill-opacity|opacity)\s*=\s*["']?(0?\.\d+)["']?/i;
const RGBA_TRANSLUCENT_RE = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*(0?\.\d+)\s*\)/i;
const OUTDOOR_SETTING_RE = /\b(river|stream|brook|pond|lake|waterfall|ocean|sea|beach|meadow|forest|woods|garden|mountain|outdoor|sungai)\b/i;
const INDOOR_KEYWORD_RE = /\b(room|indoor|bedroom|classroom|library|bookshelf|bookcase|office|kitchen|desk|study|cafe|apartment|chalet)\b/i;
const INDOOR_DRIFT_RE = /\b(bookshelf|bookcase|living\s*room|classroom|chalkboard|bedroom|office\s*desk|apartment\s*interior|indoor\s*room)\b/i;
const HUMAN_DRIFT_IN_ANIMAL_RE = /\b(schoolgirl|schoolboy|anime\s+girl|anime\s+boy|shirt\s+collar|necktie|skirt|blouse|sneakers|human\s+hair)\b/i;

function isFullViewportRect(tag: string): boolean {
  const wMatch = tag.match(/\bwidth\s*=\s*["']?([\d.]+)/i);
  const hMatch = tag.match(/\bheight\s*=\s*["']?([\d.]+)/i);
  const w = wMatch ? Number(wMatch[1]) : 0;
  const h = hMatch ? Number(hMatch[1]) : 0;
  return w >= 560 && h >= 280;
}

export function detectTranslucentWrapperRect(svg: string, nonBgShapeCount: number): boolean {
  if (nonBgShapeCount < 2) return false;
  const rectTags = svg.match(/<rect\b[^>]*>/gi) || [];
  for (const tag of rectTags) {
    const wMatch = tag.match(/\bwidth\s*=\s*["']?([\d.]+)/i);
    const hMatch = tag.match(/\bheight\s*=\s*["']?([\d.]+)/i);
    const w = wMatch ? Number(wMatch[1]) : 0;
    const h = hMatch ? Number(hMatch[1]) : 0;
    if (w < 45 || h < 75 || isFullViewportRect(tag)) continue;
    if (/\bfill\s*=\s*["']none["']/i.test(tag) && /\bstroke\s*=/i.test(tag)) return true;
    const opMatch = tag.match(TRANSLUCENT_OPACITY_RE) || tag.match(RGBA_TRANSLUCENT_RE);
    const alpha = opMatch ? Number(opMatch[1]) : 1;
    if (Number.isFinite(alpha) && alpha > 0 && alpha < 0.72) return true;
  }
  return false;
}

function detectWireframeBoxPath(svg: string): boolean {
  const pathTags = svg.match(/<path\b[^>]*>/gi) || [];
  for (const tag of pathTags) {
    if (!/\bfill\s*=\s*["']none["']/i.test(tag)) continue;
    const dMatch = tag.match(/\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const d = (dMatch?.[1] || dMatch?.[2] || '').trim();
    if (!d || /[CcQqSsTtAa]/.test(d)) continue;
    const straightSegments = (d.match(/[LlHhVv]/g) || []).length;
    if (straightSegments >= 3) {
      const nums = (d.match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
      const xs = nums.filter((_, idx) => idx % 2 === 0);
      const ys = nums.filter((_, idx) => idx % 2 === 1);
      if (xs.length >= 3 && ys.length >= 3) {
        const spanW = Math.max(...xs) - Math.min(...xs);
        const spanH = Math.max(...ys) - Math.min(...ys);
        if (spanW >= 55 && spanH >= 65) return true;
      }
    }
  }
  return false;
}

function countCurveCommands(markup: string): number {
  const dMatches = Array.from(markup.matchAll(/\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/gi));
  let total = 0;
  for (const m of dMatches) {
    const cmds = (m[1] || m[2] || '').match(/[CcQqSsTtAa]/g);
    if (cmds) total += cmds.length;
  }
  return total;
}

function extractHeroMarkup(svg: string): string {
  const withoutBg = svg.replace(/<g\b[^>]*id\s*=\s*["']layer-bg["'][^>]*>[\s\S]*?<\/g>/gi, '');
  return withoutBg || svg;
}

function countMediumOrLargeCircles(markup: string): number {
  let count = 0;
  for (const tag of markup.match(/<(?:circle|ellipse)\b[^>]*>/gi) || []) {
    const r = Number(tag.match(/\br\s*=\s*["']?([\d.]+)/i)?.[1] || 0);
    const rx = Number(tag.match(/\brx\s*=\s*["']?([\d.]+)/i)?.[1] || 0);
    const radius = Math.max(r, rx);
    if (radius >= 9 && radius < 90) count += 1;
  }
  return count;
}

/** Validate vector richness and reject box wrappers or stick-figure placeholders. */
export function assessSvgArtQuality(svg: string, ctx: SvgQualityContext = {}): SvgArtQualityReport {
  const paths = svg.match(/<path\b/gi) || [];
  const curvedPaths = svg.match(CURVED_PATH_RE) || [];
  const circlesAndEllipses = svg.match(/<(?:circle|ellipse)\b/gi) || [];
  const rectsAndPolys = svg.match(/<(?:rect|polygon)\b/gi) || [];
  const lines = svg.match(/<line\b/gi) || [];
  const polylines = svg.match(/<polyline\b/gi) || [];

  const pathCount = paths.length;
  const curvedPathCount = curvedPaths.length;
  const shapeCount = pathCount + circlesAndEllipses.length + rectsAndPolys.length + lines.length + polylines.length;
  const hasWrapperBox = detectTranslucentWrapperRect(svg, pathCount + circlesAndEllipses.length) || detectWireframeBoxPath(svg);
  const reasons: string[] = [];

  if (hasWrapperBox) {
    reasons.push('Translucent or wireframe bounding-box wrappers are forbidden');
  }

  const prompt = String(ctx.prompt || '');
  const preset = resolveEffectivePreset(prompt, ctx.preset);
  const requiresCharacterDetail = Boolean(ctx.strictArtQuality) || isCharacterSubjectPrompt(prompt, preset);
  const totalCurveCmds = countCurveCommands(svg);
  const heroMarkup = extractHeroMarkup(svg);
  const heroCurveCmds = countCurveCommands(heroMarkup);
  const heroLines = (heroMarkup.match(/<line\b/gi) || []).length;
  const nonBgRectsOrPolys = rectsAndPolys.filter((t) => !isFullViewportRect(t)).length;
  const mediumCircles = countMediumOrLargeCircles(heroMarkup);

  if (requiresCharacterDetail) {
    if (pathCount < 4) {
      reasons.push(`Subject SVG has only ${pathCount} <path> element(s); require >= 4 layered contours`);
    }
    if (curvedPathCount < 2 || totalCurveCmds < 4) {
      reasons.push(`Subject SVG has insufficient Bezier curves (${curvedPathCount} curved paths, ${totalCurveCmds} curve commands)`);
    }
    if (shapeCount < 8) {
      reasons.push(`Subject SVG has only ${shapeCount} shape primitives; require >= 8 layered vector shapes`);
    }
    if (heroLines >= 3 && heroCurveCmds < 4) {
      reasons.push('Stick-figure <line> anatomy detected; draw filled cel-shaded Bezier contours');
    }
    if (mediumCircles >= 1 && (heroLines >= 2 || nonBgRectsOrPolys >= 1) && heroCurveCmds < 4) {
      reasons.push('Primitive circle-head on box/stick body detected; draw smooth anatomical contours');
    }
  } else if (
    circlesAndEllipses.length >= 2 &&
    rectsAndPolys.length >= 3 &&
    curvedPathCount === 0 &&
    !/\b(window|windows|grid|brick|panel|tile|checker|chart|ui)\b/i.test(prompt)
  ) {
    reasons.push('Multi-figure SVG uses primitive circles + boxes without curved <path> contours');
  }

  return { ok: reasons.length === 0, reasons, pathCount, curvedPathCount, shapeCount, hasWrapperBox };
}

/** Reject indoor/bookshelf drift on outdoor prompts or human names injected on animal prompts. */
export function assessScenePromptAlignment(scene: SceneAlignmentInput, prompt: string): string[] {
  const reasons: string[] = [];
  const promptText = String(prompt || '');
  const textFragments = [
    scene.name || '',
    scene.caption || '',
    scene.description || '',
    scene.actionBeat || '',
    ...Array.from(scene.svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)).map((m) => m[1].replace(/<[^>]+>/g, ''))
  ].join(' ');

  if (OUTDOOR_SETTING_RE.test(promptText) && !INDOOR_KEYWORD_RE.test(promptText)) {
    if (INDOOR_DRIFT_RE.test(textFragments)) {
      reasons.push('Scene drifted into an unrelated indoor/bookshelf setting instead of the prompt environment');
    }
  }

  const animal = detectPromptAnimalSubject(promptText);
  if (animal.isAnimal && HUMAN_DRIFT_IN_ANIMAL_RE.test(textFragments)) {
    reasons.push('Non-human animal prompt drifted into human clothing/schoolgirl anatomy');
  }
  if (animal.isAnimal && scene.speakerName) {
    const cleanSpeaker = scene.speakerName.trim();
    const knownWord = promptText.toLowerCase().includes(cleanSpeaker.toLowerCase())
      || ANIMAL_SUBJECT_RE.test(cleanSpeaker)
      || /\b(mother|father|parent|young|baby|anak|ibu|ayah)\b/i.test(cleanSpeaker);
    if (!knownWord) {
      reasons.push(`Invented off-prompt human name "${cleanSpeaker}" rejected for animal prompt`);
    }
  }
  return reasons;
}
