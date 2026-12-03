'use strict';

import fs = require('fs');
import path = require('path');
import crypto = require('crypto');
import configAccess = require('@konoha/kernel');
import db = require('../db');
import skills = require('./skills');
import buildSpecCommon = require('./build_spec_common');
import framerRea = require('../workflow/chunin-intel/framer_marketplace_rea');
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

export interface ImageMetadata {
  size_bytes: number;
  width?: number;
  height?: number;
  aspect_ratio?: number;
  orientation?: string;
  format?: string;
  filename?: string;
}

export interface SourceFileMeta {
  filename: string;
  size_bytes: number;
  sha256?: string;
  content_excerpt?: string;
  framework_hints?: string[];
  has_exports_or_imports?: boolean;
  signals?: {
    routes: boolean;
    design_tokens: boolean;
    accessibility: boolean;
    reduced_motion: boolean;
    animation_frame: boolean;
    hero_carousel: boolean;
  };
}

export interface BuildSourceOptions {
  agentName?: string | null;
  tasteDials?: unknown;
}

interface SourceDirectivesContext {
  displayFramework: string;
  name: string;
  sourceDir: string;
  detectedImages: ImageMetadata[];
  layoutHints: string[];
  detectedSources: SourceFileMeta[];
  frameworkSpec: ReturnType<typeof buildSpecCommon.validateBuildInput>['frameworkSpec'];
  validatedDials: ReturnType<typeof buildSpecCommon.validateBuildInput>['tasteDials'];
}

function readPngDimensions(buf: Buffer): { w: number; h: number; format: string } {
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), format: 'PNG' };
}

function readGifDimensions(buf: Buffer): { w: number; h: number; format: string } {
  return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8), format: 'GIF' };
}

function readJpegDimensions(buf: Buffer, bytesRead: number): { w: number; h: number; format: string } | null {
  let offset = 2;
  const markers = new Set([0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF]);
  while (offset < bytesRead - 8) {
    if (buf[offset] !== 0xFF) break;
    const marker = buf[offset + 1];
    if (markers.has(marker)) {
      return { w: buf.readUInt16BE(offset + 7), h: buf.readUInt16BE(offset + 5), format: 'JPEG' };
    }
    offset += 2 + buf.readUInt16BE(offset + 2);
  }
  return null;
}

function analyzeImageMetadata(filePath: string): ImageMetadata {
  const meta: ImageMetadata = { size_bytes: 0 };
  try {
    meta.size_bytes = fs.statSync(filePath).size;
  } catch (_) {
    return meta;
  }
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.svg') || lower.endsWith('.html') || lower.endsWith('.htm')) {
    return meta;
  }
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(2048);
    const bytesRead = fs.readSync(fd, buf, 0, 2048, 0);
    fs.closeSync(fd);
    let parsed: { w: number; h: number; format: string } | null = null;
    if (bytesRead > 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      parsed = readPngDimensions(buf);
    } else if (bytesRead > 10 && (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')) {
      parsed = readGifDimensions(buf);
    } else if (bytesRead > 4 && buf[0] === 0xFF && buf[1] === 0xD8) {
      parsed = readJpegDimensions(buf, bytesRead);
    }
    if (parsed) {
      const { w, h, format } = parsed;
      meta.width = w;
      meta.height = h;
      meta.aspect_ratio = h > 0 ? Math.round((w / h) * 100) / 100 : 0;
      meta.orientation = w > h ? 'landscape' : (h > w ? 'portrait' : 'square');
      meta.format = format;
    }
  } catch (_) { /* ignore */ }
  return meta;
}

const SKIP_SOURCE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.svelte-kit', '.angular', '__pycache__', '.venv'
]);

const VALID_SOURCE_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.svg', '.html', '.xml',
  '.tsx', '.jsx', '.ts', '.js', '.css', '.scss', '.svelte',
  '.vue', '.mjs', '.cjs', '.fig', '.json', '.pen'
]);

function processSourceEntry(entry: fs.Dirent, dir: string, resolvedRoot: string, allFiles: string[]): void {
  if (entry.name.startsWith('.') || SKIP_SOURCE_DIRS.has(entry.name)) return;
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) {
    walkSourceDir(full, resolvedRoot, allFiles);
    return;
  }
  if (!entry.isFile()) return;
  const ext = path.extname(entry.name).toLowerCase();
  if (VALID_SOURCE_EXTS.has(ext)) {
    allFiles.push(path.relative(resolvedRoot, full).replace(/\\/g, '/'));
  }
}

function walkSourceDir(dir: string, resolvedRoot: string, allFiles: string[]): void {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const entry of entries) {
    if (allFiles.length >= 100) break;
    processSourceEntry(entry, dir, resolvedRoot, allFiles);
  }
}

function inspectSourceContent(fpath: string, filename: string, size: number): SourceFileMeta {
  const meta: SourceFileMeta = { filename, size_bytes: size };
  try {
    const rawContent = fs.readFileSync(fpath);
    meta.sha256 = crypto.createHash('sha256').update(rawContent).digest('hex');
    if (size <= 50000) {
      const content = rawContent.toString('utf8');
      meta.content_excerpt = content.substring(0, 300);
      meta.framework_hints = buildSpecCommon.frameworkSourceSignals(filename, content);
      meta.has_exports_or_imports = /\b(import|export)\b/.test(content);
      meta.signals = {
        routes: /(app\/|src\/routes\/|pages\/|app\.routes|definePageMeta|@angular\/router)/i.test(content),
        design_tokens: /(--[a-z0-9-]+|@theme|tailwindcss)/i.test(content),
        accessibility: /(aria-|role=|tabindex|sr-only)/i.test(content),
        reduced_motion: /(prefers-reduced-motion|reduced.?motion)/i.test(content),
        animation_frame: content.includes('requestAnimationFrame'),
        hero_carousel: /(carousel|swiper|splide|slide)/i.test(content)
      };
    }
  } catch (_) { /* ignore */ }
  return meta;
}

function resolveSourceSkills(displayFramework: string, agentName: string | null): string[] {
  const rawSkills = agentName ? skills.getAgentSkills(agentName) : null;
  const resolved = rawSkills || skills.getAgentSkills('jonin') || ['jonin-skill'];
  const agentSkills = resolved.map((s) => String(s));

  const fwLower = displayFramework.toLowerCase();
  const basePrefix = fwLower.includes('svelte')
    ? 'svelte'
    : (fwLower.includes('next') || fwLower.includes('react')
      ? 'nextjs'
      : (fwLower.includes('nuxt') ? 'nuxt' : (fwLower.includes('angular') ? 'angular' : null)));

  const frameworkSkills = [
    'jonin-skill/tailwind-design-system',
    'jonin-skill/build-directives-manifest',
    'jonin-skill/source-fidelity-directives',
    'jonin-skill/framer-motion-animator',
    'jonin-skill/svg-animation-motion-expert',
    'jonin-skill/web-3d-graphics-expert',
    'jonin-skill/glsl-shader-expert'
  ];
  if (basePrefix) {
    frameworkSkills.push(
      `jonin-skill/${basePrefix}-ui-expert`,
      `jonin-skill/${basePrefix}-code-expert`,
      `jonin-skill/motion-${basePrefix}`
    );
  }
  frameworkSkills.push('jonin-skill/taste-skill-frontend-expert');

  for (const s of frameworkSkills) {
    if (!agentSkills.includes(s)) agentSkills.push(s);
  }
  return agentSkills;
}

function assembleSourceDirectives(context: SourceDirectivesContext): string[] {
  const { displayFramework, name, sourceDir, detectedImages, layoutHints, detectedSources, frameworkSpec, validatedDials } = context;
  const directives = [
    `Build a clean ${displayFramework} website named '${name}' based on the source design directory '${sourceDir}'.`
  ];
  if (detectedImages.length > 0) {
    directives.push(`Detected design mockups: ${detectedImages.map((m) => m.filename).join(', ')}. Translate these layouts directly into component structure with high visual fidelity, analyzing composition, spatial depth, lighting, material, layering, and implied interaction.`);
  }
  if (layoutHints.length > 0) {
    directives.push(`Image layout analysis: ${layoutHints.join('; ')}. Use these dimensions to guide responsive breakpoints and aspect ratios.`);
  }
  if (detectedSources.length > 0) {
    directives.push(`Detected source code reference files: ${detectedSources.map((s) => s.filename).join(', ')}. Inspect all routes, interactions, layout hierarchy, and state transitions before reconstructing or migrating component structure.`);
  }

  directives.push('You MUST follow the package.json template, CSS variables, design-token manifest, and routing rules from the embedded skill content below.');
  directives.push(`Use framework-native routing: ${frameworkSpec.routing}`);
  directives.push(`Provide the framework validation scripts: ${frameworkSpec.validation.join(', ')}. All validation must finish with zero errors and zero warnings.`);
  directives.push("Mandatory package.json Scripts Invariant: EVERY build across all frameworks (Next.js, SvelteKit, Nuxt, Angular) MUST strictly provide working package.json scripts for 'pnpm dev', 'pnpm lint', 'pnpm build', and 'pnpm start' (plus 'pnpm check' for SvelteKit).");
  directives.push('Real-Time Live Browser Monitoring: Preview the modernized UI continuously via `konoha dev` (or `konoha run dev` / `pnpm dev`) so changes are verified live before completion.');
  directives.push(`Apply Taste-Skill dials: DESIGN_VARIANCE=${validatedDials.design_variance}/10, MOTION_INTENSITY=${validatedDials.motion_intensity}/10, VISUAL_DENSITY=${validatedDials.visual_density}/10.`);
  directives.push('Anti-Template Mandate: Before implementation run the Anti-Template Gate — (1) brief authored for this domain, (2) every section maps to a brief objective, (3) zero unrequested commerce/SaaS/catalog/pricing/cart/checkout/testimonials, (4) layout not recycled from any prior project, (5) motion and 3D justified by the brief, (6) responsive behavior described for 375/768/1440. Failing any check means redesign, not restyle. In source mode the gate is satisfied by fidelity: unrequested commerce/SaaS elements must be absent because the source has none, not because the gate was skipped.');
  directives.push("SDLC & Anti-Slop Delivery Gate: Verify Definition-of-Readiness compliance and run 'rtk aislop scan --changes' to ensure ai_slop_findings: 0 and ai_slop_clean: true before delivery.");
  directives.push("Token-Safe Dependencies: Install packages with 'rtk pnpm add <packages> --silent' to suppress verbose terminal output and protect token budget.");
  directives.push(...buildSpecCommon.humanBuiltFingerprintDirectives('build_from_source'));
  directives.push(...buildSpecCommon.frameworkStylingDirectives(displayFramework));
  directives.push(...buildSpecCommon.unifiedModernUiUxDirectives(displayFramework, 'build_from_source'));
  return Array.from(new Set(directives));
}

function getCriticalSkills(fwBase: string | null): string[] {
  const list: Array<string | null> = [
    fwBase ? `jonin-skill/${fwBase}-ui-expert` : null,
    fwBase ? `jonin-skill/${fwBase}-code-expert` : null,
    fwBase ? `jonin-skill/motion-${fwBase}` : null,
    'jonin-skill/framer-motion-animator',
    'jonin-skill/web-3d-graphics-expert',
    'jonin-skill/glsl-shader-expert',
    'jonin-skill/source-fidelity-directives',
    'jonin-skill/taste-skill-frontend-expert'
  ];
  return list.filter((s): s is string => Boolean(s));
}

function safeCloseDb(conn: Database | null): void {
  if (!conn) return;
  try { conn.close(); } catch (_) { /* intentional fallback */ }
}

function loadEmbeddedSourceSkills(displayFramework: string): ReturnType<typeof buildSpecCommon.loadSkillContentForBuild> {
  let skillBlocks: ReturnType<typeof buildSpecCommon.loadSkillContentForBuild> = [];
  const fwLower = displayFramework.toLowerCase();
  const fwBase = fwLower.includes('svelte')
    ? 'svelte'
    : (fwLower.includes('next') || fwLower.includes('react')
      ? 'nextjs'
      : (fwLower.includes('nuxt') ? 'nuxt' : (fwLower.includes('angular') ? 'angular' : null)));
  const criticalSkills = getCriticalSkills(fwBase);
  let specConn: Database | null = null;
  try {
    specConn = db.getDb();
    skillBlocks = buildSpecCommon.loadSkillContentForBuild(criticalSkills, specConn);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(`[mcp konoha] Error loading skill content for build_from_source: ${msg}\n`);
  } finally {
    safeCloseDb(specConn);
  }
  return skillBlocks;
}

function readSourceFileMeta(resolvedSourceDir: string, s: string): SourceFileMeta | null {
  const fpath = path.join(resolvedSourceDir, s);
  try {
    const st = fs.statSync(fpath);
    return inspectSourceContent(fpath, s, st.size);
  } catch (_) {
    return null;
  }
}

function collectDetectedImages(allFiles: readonly string[], resolvedSourceDir: string): ImageMetadata[] {
  const imageExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg']);
  const detected: ImageMetadata[] = [];
  for (const m of allFiles) {
    const ext = path.extname(m).toLowerCase();
    if (!imageExts.has(ext)) continue;
    const meta = analyzeImageMetadata(path.join(resolvedSourceDir, m));
    if (meta.size_bytes > 0) {
      meta.filename = m;
      detected.push(meta);
    }
  }
  return detected;
}

function collectDetectedSources(allFiles: readonly string[], resolvedSourceDir: string): SourceFileMeta[] {
  const codeExts = new Set(['.html', '.css', '.scss', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.svelte', '.vue', '.xml', '.fig', '.json', '.pen']);
  const detected: SourceFileMeta[] = [];
  for (const s of allFiles) {
    if (detected.length >= 15) break;
    const ext = path.extname(s).toLowerCase();
    if (!codeExts.has(ext)) continue;
    const meta = readSourceFileMeta(resolvedSourceDir, s);
    if (meta) detected.push(meta);
  }
  return detected;
}

function collectLayoutHints(detectedImages: readonly ImageMetadata[]): string[] {
  const hints: string[] = [];
  for (const m of detectedImages) {
    if (m.width && m.height) {
      hints.push(`${m.filename} (${m.width}x${m.height}, ${m.orientation || 'unknown'})`);
    }
  }
  return hints;
}

function buildFromSource(
  name: string,
  sourceDir: string,
  framework: string,
  options: BuildSourceOptions | string | null = {},
  legacyTasteDials?: unknown
): string {
  const agentName = (options && typeof options === 'object') ? (options.agentName ?? null) : (typeof options === 'string' ? options : null);
  const tasteDials = (options && typeof options === 'object' && !Array.isArray(options) && options.tasteDials !== undefined)
    ? options.tasteDials
    : legacyTasteDials;

  let frameworkSpec: ReturnType<typeof buildSpecCommon.validateBuildInput>['frameworkSpec'];
  let validatedDials: ReturnType<typeof buildSpecCommon.validateBuildInput>['tasteDials'];
  let resolvedSourceDir: string;
  try {
    const validated = buildSpecCommon.validateBuildInput(name, null, framework, tasteDials);
    frameworkSpec = validated.frameworkSpec;
    validatedDials = validated.tasteDials;
    resolvedSourceDir = buildSpecCommon.resolveBuildSourceDir(sourceDir);
  } catch (exc) {
    const msg = exc instanceof Error ? exc.message : String(exc);
    const res = JSON.stringify({ error: msg });
    skills.logToolCall('build_from_source', `name=${name}, source_dir=${sourceDir}`, res, agentName);
    return res;
  }

  const allFiles: string[] = [];
  walkSourceDir(resolvedSourceDir, resolvedSourceDir, allFiles);
  if (allFiles.length === 0) {
    const res = JSON.stringify({ error: `No supported design images or source files found in ${sourceDir}.` });
    skills.logToolCall('build_from_source', `name=${name}, source_dir=${sourceDir}`, res, agentName);
    return res;
  }

  const detectedImages = collectDetectedImages(allFiles, resolvedSourceDir);
  const detectedSources = collectDetectedSources(allFiles, resolvedSourceDir);
  const layoutHints = collectLayoutHints(detectedImages);
  const displayFramework = frameworkSpec.display;
  const agentSkills = resolveSourceSkills(displayFramework, agentName);
  const directives = assembleSourceDirectives({
    displayFramework, name, sourceDir, detectedImages, layoutHints, detectedSources, frameworkSpec, validatedDials
  });
  const blueprint = framerRea.getFrameworkMotion3dBlueprint(frameworkSpec.canonical);

  const spec = {
    status: 'success',
    project_name: name,
    framework: frameworkSpec.canonical,
    framework_display: displayFramework,
    mode: 'build_from_source',
    creation_mode: (detectedImages.length > 0 && detectedSources.length === 0) ? 'build_from_image' : 'build_from_source',
    creation_modes_supported: ['build_from_image', 'build_from_text', 'build_from_source'],
    component_discovery_source: configAccess.getConfigValue('framer_marketplace_url'),
    chunin_playwright_rea_required: true,
    chunin_rea_findings: {
      target_framework: frameworkSpec.canonical,
      motion_library: blueprint.motion_architecture.primary_library,
      three_d_stack: blueprint.three_d_rendering_approach.primary_stack
    },
    framer_licensing_boundaries: {
      evaluate_free_and_paid: true,
      no_protected_source_extraction: true,
      no_iframe_injection: true,
      native_framework_recreation: true
    },
    source_directory: resolvedSourceDir,
    source_fidelity: true,
    premium_effects_policy: 'Only preserve or enhance effects explicitly present in source; do not inject generic themes, catalogs, carousels, dialogs, or sections.',
    design_tokens: {
      perspective: '1200px',
      tilt_max: '12deg',
      transition: '300ms',
      entrance: '500ms',
      hero_content_entrance: '600ms',
      ...buildSpecCommon.UNIFIED_MODERN_UI_TOKENS
    },
    taste_skill_source: process.env.KONOHA_TASTE_SKILL_DOCS || configAccess.getConfigValue('taste_skill_docs_url'),
    taste_skill_audits: ['em_dash', 'pre_flight', 'section_layout_repetition', 'hero_discipline', 'preservation', 'brand_fidelity', 'zero_ai_slop', 'sdlc_readiness'],
    detected_images: detectedImages,
    detected_sources: detectedSources,
    directives,
    image_to_code_required: detectedImages.length > 0,
    required_skills: agentSkills,
    skill_load_sequence: agentSkills,
    delegate_constraints: directives,
    absolute_image_paths: detectedImages.map((m) => path.resolve(path.join(resolvedSourceDir, m.filename || ''))),
    forbid_build_from_text: detectedImages.length > 0,
    taste_dials: validatedDials,
    scaffold_command: frameworkSpec.scaffold_command || '',
    validation_commands: frameworkSpec.validation,
    embedded_skill_content: loadEmbeddedSourceSkills(displayFramework)
  };

  const res = JSON.stringify(spec);
  skills.logToolCall('build_from_source', `name=${name}, source_dir=${sourceDir}, framework=${framework}`, res, agentName);
  return res;
}

export {
  analyzeImageMetadata,
  buildFromSource
};
