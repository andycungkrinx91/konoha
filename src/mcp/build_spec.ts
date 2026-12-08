'use strict';

import db = require('../db');
import configAccess = require('@konoha/kernel');
import skills = require('./skills');
import * as buildSpecCommon from './build_spec_common';
import * as framerRea from '../workflow/chunin-intel/framer_marketplace_rea';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

export interface BuildTextOptions {
  agentName?: string | null;
  tasteDials?: unknown;
}

interface TextDirectivesOptions {
  displayFramework: string;
  name: string;
  description: string;
  frameworkSpec: ReturnType<typeof buildSpecCommon.validateBuildInput>['frameworkSpec'];
  validatedDials: ReturnType<typeof buildSpecCommon.validateBuildInput>['tasteDials'];
}

function resolveTextSkills(displayFramework: string, description: string): string[] {
  return buildSpecCommon.resolveScopedJoninSkills(displayFramework, 'build_from_text', description).required;
}

function assembleTextDirectives(options: TextDirectivesOptions): string[] {
  const { displayFramework, name, description, frameworkSpec, validatedDials } = options;
  const directives = [
    `Build ${displayFramework} '${name}': '${description}'.`,
    `Scaffold: '${frameworkSpec.scaffold_command || ''}'. Routing: ${frameworkSpec.routing}`,
    `Brief & Taste-Skill: author 9 design_brief fields first; DESIGN_VARIANCE=${validatedDials.design_variance}/10, MOTION_INTENSITY=${validatedDials.motion_intensity}/10, VISUAL_DENSITY=${validatedDials.visual_density}/10; Anti-Template Gate (zero unrequested commerce/SaaS/cart/pricing/testimonials, fresh layout, 375/768/1440, 0 em/en-dash, reduced-motion, framework-native).`,
    `Tooling: konoha.web_search + @chunin REA; konoha dev / konoha run dev; independent package.json (rtk pnpm add --silent); scripts 'pnpm dev', 'pnpm lint', 'pnpm build', 'pnpm start'${displayFramework === 'SvelteKit' ? ", 'pnpm check'" : ''} (0 errors/warnings).`,
    ...buildSpecCommon.humanBuiltFingerprintDirectives('build_from_text'),
    ...buildSpecCommon.frameworkStylingDirectives(displayFramework),
    ...buildSpecCommon.unifiedModernUiUxDirectives(displayFramework, 'build_from_text', name, validatedDials.design_variance)
  ];
  return Array.from(new Set(directives));
}

function safeCloseDb(conn: Database | null): void {
  if (!conn) return;
  try { conn.close(); } catch (_) { /* intentional fallback */ }
}

function loadEmbeddedTextSkills(displayFramework: string): ReturnType<typeof buildSpecCommon.loadSkillContentForBuild> {
  let skillBlocks: ReturnType<typeof buildSpecCommon.loadSkillContentForBuild> = [];
  const criticalSkills = buildSpecCommon.resolveScopedJoninSkills(displayFramework, 'build_from_text').embedded;
  let textConn: Database | null = null;
  try {
    textConn = db.getDb();
    skillBlocks = buildSpecCommon.loadSkillContentForBuild(criticalSkills, textConn);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(`[mcp konoha] Error loading skill content for build_from_text: ${msg}\n`);
  } finally {
    safeCloseDb(textConn);
  }
  return skillBlocks;
}

function buildFromText(
  name: string,
  description: string,
  framework: string,
  options: BuildTextOptions | string | null = {},
  legacyTasteDials?: unknown
): string {
  const agentName = (options && typeof options === 'object') ? (options.agentName ?? null) : (typeof options === 'string' ? options : null);
  const tasteDials = (options && typeof options === 'object' && !Array.isArray(options) && options.tasteDials !== undefined)
    ? options.tasteDials
    : legacyTasteDials;

  let frameworkSpec: ReturnType<typeof buildSpecCommon.validateBuildInput>['frameworkSpec'];
  let validatedDials: ReturnType<typeof buildSpecCommon.validateBuildInput>['tasteDials'];
  try {
    const validated = buildSpecCommon.validateBuildInput(name, description, framework, tasteDials);
    frameworkSpec = validated.frameworkSpec;
    validatedDials = validated.tasteDials;
  } catch (exc) {
    const msg = exc instanceof Error ? exc.message : String(exc);
    const res = JSON.stringify({ error: msg });
    skills.logToolCall('build_from_text', `name=${name}, framework=${framework}`, res, agentName);
    return res;
  }

  const displayFramework = frameworkSpec.display;
  const agentSkills = resolveTextSkills(displayFramework, description);
  const motion3dBlueprint = framerRea.getFrameworkMotion3dBlueprint(frameworkSpec.canonical);
  const directives = assembleTextDirectives({
    displayFramework, name, description, frameworkSpec, validatedDials
  });

  const spec = {
    status: 'success',
    project_name: name,
    framework: frameworkSpec.canonical,
    framework_display: displayFramework,
    mode: 'build_from_text',
    creation_mode: 'build_from_text',
    creation_modes_supported: ['build_from_image', 'build_from_text', 'build_from_source'],
    online_reference_research_required: true,
    chunin_pkg_check_required: true,
    yamanaka_3d_handoff_required: true,
    collaboration_contract: buildSpecCommon.UNIFIED_MODERN_UI_TOKENS.collaboration_contract,
    component_discovery_source: configAccess.getConfigValue('framer_marketplace_url'),
    chunin_playwright_rea_required: true,
    chunin_rea_findings: {
      target_framework: motion3dBlueprint.framework,
      motion_library: motion3dBlueprint.motion_architecture.primary_library,
      three_d_stack: motion3dBlueprint.three_d_rendering_approach.primary_stack
    },
    framer_licensing_boundaries: {
      evaluate_free_and_paid: true,
      no_protected_source_extraction: true,
      no_iframe_injection: true,
      native_framework_recreation: true
    },
    description,
    design_brief: buildSpecCommon.buildDesignBrief(name, description),
    taste_skill_source: process.env.KONOHA_TASTE_SKILL_DOCS || configAccess.getConfigValue('taste_skill_docs_url'),
    taste_skill_audits: ['em_dash', 'pre_flight', 'section_layout_repetition', 'hero_discipline', 'preservation', 'brand_fidelity', 'zero_ai_slop', 'sdlc_readiness'],
    theme_contract: buildSpecCommon.buildThemeContract(displayFramework),
    design_tokens: {
      ...buildSpecCommon.buildReferenceDesignTokens(name, frameworkSpec.canonical, validatedDials.design_variance),
      generator_meta: '<meta name="generator" content="Build by konoha">',
      footer_signature: 'Build by konoha',
      zero_emoji_policy: true
    },
    directives,
    required_skills: agentSkills,
    taste_dials: validatedDials,
    scaffold_command: frameworkSpec.scaffold_command || '',
    validation_commands: frameworkSpec.validation,
    embedded_skill_content: loadEmbeddedTextSkills(displayFramework)
  };

  const res = JSON.stringify(spec);
  skills.logToolCall('build_from_text', `name=${name}, description=${description}, framework=${framework}`, res, agentName);
  return res;
}

export {
  BUILD_FRAMEWORKS,
  CURATED_FONT_POOL,
  DESKTOP_NAV_PATTERNS,
  HERO_LAYOUT_PATTERNS,
  CARD_MOTION_TYPES,
  FRAMEWORK_CARD_MOTION_SPECS,
  validateBuildInput,
  resolveBuildSourceDir,
  normalizeFrameworkName,
  loadSkillContentForBuild,
  DESIGN_BRIEF_FIELDS,
  buildDesignBrief,
  frameworkSourceSignals
} from './build_spec_common';
export {
  analyzeImageMetadata,
  buildFromSource
} from './build_spec_source';
export { buildFromText };
