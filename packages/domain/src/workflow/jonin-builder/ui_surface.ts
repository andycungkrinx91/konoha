/**
 * ui_surface.ts — Resolves which UI surface a project is.
 *
 * The 6-gate marketing contract (3-item 3D hero carousel, theme toggle, bottom dock)
 * is a landing-page contract. Dashboards, admin consoles and docs sites legitimately
 * ship none of those, so the audit needs to know the surface before it can decide
 * which gates are blocking.
 */
'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';

export type UiSurfaceKind = 'marketing' | 'application' | 'docs';

export interface ProjectUiAuditOptions {
  /** Force a surface kind instead of inferring it from the project. */
  surface?: UiSurfaceKind | null;
  /** Explicit, recorded opt-out: every gate becomes advisory instead of blocking. */
  optOut?: boolean;
}

const UI_SURFACE_DIRECTIVE_RE = /konoha-ui-surface\s*:\s*(marketing|application|docs)/i;
const UI_OPT_OUT_DIRECTIVE_RE = /konoha-ui-opt-out\s*:/i;
const APPLICATION_PATH_RE = /(?:^|\/)(?:dashboard|admin|console|settings|inbox|workspace)(?:\/|\.|$)/i;
const DOCS_PATH_RE = /(?:^|\/)(?:docs?|documentation|guide|guides|manual)(?:\/|\.|$)/i;
const DOCS_SITE_DEPS = ['@docusaurus/core', 'vitepress', 'nextra', 'mkdocs', 'docsify'];

/**
 * Gates that must block a given surface; everything else is advisory.
 *
 * `theme_toggle` is blocking on `marketing` only. Application UIs inherit the host
 * OS or product theme; a second toggle there duplicates the shell control and is
 * never a first-pass defect, so it is reported as advisory on `application`.
 */
export const SURFACE_BLOCKING_GATES: Record<UiSurfaceKind, readonly string[]> = {
  marketing: ['no_purple', 'grad_tokens', 'glassmorphism', 'framer_motion', 'carousel', 'nav', 'theme_toggle', 'bottom_dock', 'placeholder', 'runtime_hygiene'],
  application: ['no_purple', 'grad_tokens', 'glassmorphism', 'framer_motion', 'nav', 'placeholder', 'runtime_hygiene'],
  docs: ['no_purple', 'nav', 'placeholder']
};

function _readPackageJson(projectDir: string): Record<string, unknown> | null {
  try {
    const pkgPath = path.join(projectDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return null;
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function _isSurfaceKind(value: unknown): value is UiSurfaceKind {
  return value === 'marketing' || value === 'application' || value === 'docs';
}

/**
 * Resolution order: env override, in-source `konoha-ui-surface: <kind>` directive,
 * package.json metadata/deps, route-path heuristics, then `marketing`.
 * Defaulting to marketing keeps the full contract strict unless a project opts out.
 */
export function detectProjectUiSurface(
  projectDir: string,
  combined: string,
  filesScanned: readonly string[] = []
): { surface: UiSurfaceKind; source: string; optOut: boolean } {
  const optOut = UI_OPT_OUT_DIRECTIVE_RE.test(combined);
  const envSurface = String(process.env.KONOHA_UI_SURFACE || '').trim().toLowerCase();
  if (_isSurfaceKind(envSurface)) {
    return { surface: envSurface, source: 'env:KONOHA_UI_SURFACE', optOut };
  }

  const directive = combined.match(UI_SURFACE_DIRECTIVE_RE);
  if (directive) {
    return { surface: directive[1].toLowerCase() as UiSurfaceKind, source: 'source-directive', optOut };
  }

  const pkg = _readPackageJson(projectDir);
  if (pkg) {
    const konohaUi = pkg.konoha && typeof pkg.konoha === 'object' ? (pkg.konoha as Record<string, unknown>).ui : null;
    const declared = konohaUi && typeof konohaUi === 'object' ? (konohaUi as Record<string, unknown>).surface : null;
    if (_isSurfaceKind(declared)) {
      return { surface: declared, source: 'package.json:konoha.ui.surface', optOut };
    }
    const deps = {
      ...(pkg.dependencies as Record<string, string> | undefined),
      ...(pkg.devDependencies as Record<string, string> | undefined)
    };
    if (DOCS_SITE_DEPS.some((dep) => Boolean(deps[dep]))) {
      return { surface: 'docs', source: 'package.json:dependency', optOut };
    }
  }

  const scanned = filesScanned.join('\n');
  if (DOCS_PATH_RE.test(scanned) && !APPLICATION_PATH_RE.test(scanned)) {
    return { surface: 'docs', source: 'path-heuristic', optOut };
  }
  if (APPLICATION_PATH_RE.test(scanned)) {
    return { surface: 'application', source: 'path-heuristic', optOut };
  }
  return { surface: 'marketing', source: 'default', optOut };
}
