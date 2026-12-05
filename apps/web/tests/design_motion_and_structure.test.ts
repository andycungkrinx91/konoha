#!/usr/bin/env node
/**
 * Unit & architectural contract tests for Konoha Web Console v2.2.26 redesign:
 *  - Feature-first & monorepo-ready directory layout (`routes/`, `lib/features/`, `lib/shared/{ui,motion,api}`, `lib/design/`)
 *  - Strict <=700-line ceiling on every source file under `apps/web/src/`
 *  - Pure TypeScript invariant (0 `.js`/`.mjs`/`.cjs` source files across `apps/web/`)
 *  - Right-side desktop navigation + mobile BottomDock + 4-color gradient system across buttons, cards, forms, selects, alerts
 *  - All 9 ninja models (`front` + `q34` WebP sprites), route roster mapping, random NinjaLoader, and 9-ninja custom 404 stage
 *  - Decoupled NestJS-ready typed API contracts & error normalization (including negative/error branches)
 *  - Zero new runtime npm dependencies
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  contrastRatio,
  computeGlassTokens,
  type ThemeDefinition,
  type ThemeSurfaceTokens
} from '../src/lib/state/themeTokens.ts';
import {
  NINJA_ROSTER,
  getNinjaById,
  getNinjasForRoute,
  pickRandomNinja
} from '../src/lib/shared/ui/ninjaRoster.ts';
import {
  classifyEmberPalette,
  spawnEmberParticle,
  stepEmberParticle
} from '../src/lib/shared/ui/EmberFieldCanvas.ts';
import { getNavSections, isNavItemActive } from '../src/lib/shared/ui/navConfig.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');
const STATIC_NINJAS = path.join(WEB_ROOT, 'static', 'ninjas');

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.(svelte|js|ts|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function walkNonIgnoredJsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (
        entry.name === 'build' ||
        entry.name === '.svelte-kit' ||
        entry.name === 'node_modules' ||
        entry.name === 'dist'
      ) {
        continue;
      }
      walkNonIgnoredJsFiles(path.join(dir, entry.name), out);
    } else if (/\.(?:js|mjs|cjs)$/.test(entry.name)) {
      out.push(path.relative(WEB_ROOT, path.join(dir, entry.name)));
    }
  }
  return out;
}

function appCssExists(root: string): boolean {
  return fs.existsSync(path.join(root, 'app.css'));
}

// Strict <=700-line ceiling on every source file under apps/web/src/
const allSrcFiles = walkFiles(SRC_ROOT);
assert.ok(allSrcFiles.length > 45, `Expected >45 source files, got ${allSrcFiles.length}`);
const oversized: string[] = [];
for (const file of allSrcFiles) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').length;
  if (lines > 700) oversized.push(`${path.relative(WEB_ROOT, file)}: ${lines} lines`);
}
assert.deepEqual(oversized, [], `Files exceeding 700-line ceiling:\n${oversized.join('\n')}`);

// Feature-first & monorepo-ready layout + thin routes
for (const dir of [
  'lib/design',
  'lib/shared/ui',
  'lib/shared/motion',
  'lib/shared/api',
  'lib/features/dashboard',
  'lib/features/activity',
  'lib/features/docs',
  'lib/features/settings'
]) {
  assert.ok(fs.existsSync(path.join(SRC_ROOT, dir)), `Missing required architecture directory: ${dir}`);
}

const routePages = walkFiles(path.join(SRC_ROOT, 'routes')).filter((f) => f.endsWith('+page.svelte'));
for (const routeFile of routePages) {
  const lineCount = fs.readFileSync(routeFile, 'utf8').split('\n').length;
  assert.ok(lineCount <= 20, `Route ${path.relative(WEB_ROOT, routeFile)} must stay thin (<=20 lines, got ${lineCount})`);
}

// All 9 ninja models + 18 WebP sprites (`front` and `q34`) exist & route mapping covers all 9
assert.equal(NINJA_ROSTER.length, 9, 'Must expose all 9 ninja character models');
for (const ninja of NINJA_ROSTER) {
  const frontPath = path.join(STATIC_NINJAS, `${ninja.id}_front.webp`);
  const actionPath = path.join(STATIC_NINJAS, `${ninja.id}_q34.webp`);
  assert.ok(fs.existsSync(frontPath), `Missing front sprite: ${frontPath}`);
  assert.ok(fs.existsSync(actionPath), `Missing action sprite: ${actionPath}`);
  assert.ok(fs.statSync(frontPath).size > 2000, `Front sprite too small: ${frontPath}`);
}

// Negative / fallback branches on ninjaRoster & canonical Yamanaka naming regression
assert.equal(getNinjaById('04_yamanaka').name, 'Yamanaka', '04_yamanaka must display canonical name Yamanaka');
assert.equal(getNinjaById('04_yamanaka').slug, 'yamanaka', '04_yamanaka must use canonical slug yamanaka');
assert.equal(getNinjaById('nonexistent_ninja').id, '01_sannin', 'Unknown ninja ID must fall back safely');
assert.ok(getNinjasForRoute(null).length >= 1, 'Null route must resolve safely');
assert.ok(getNinjasForRoute('/unknown/custom/path').length === 2, 'Unknown route must deterministically map to 2 ninjas');
const picked = pickRandomNinja('01_sannin');
assert.notEqual(picked.id, '01_sannin', 'pickRandomNinja(excludeId) must exclude the requested ID');

// Layout, right-side desktop menu, mobile BottomDock, NinjaLoader, custom 404 all-9 stage, Login interactive motion
const tokensCss = fs.readFileSync(path.join(SRC_ROOT, 'lib/design/tokens.css'), 'utf8');
const surfacesCss = fs.readFileSync(path.join(SRC_ROOT, 'lib/design/surfaces.css'), 'utf8');
const motionCss = fs.readFileSync(path.join(SRC_ROOT, 'lib/design/motion.css'), 'utf8');
const layoutSrc = fs.readFileSync(path.join(SRC_ROOT, 'routes/+layout.svelte'), 'utf8');
const errorSrc = fs.readFileSync(path.join(SRC_ROOT, 'routes/+error.svelte'), 'utf8');
const loginSrc = fs.readFileSync(path.join(SRC_ROOT, 'components/Login.svelte'), 'utf8');
const dockSrc = fs.readFileSync(path.join(SRC_ROOT, 'components/BottomDock.svelte'), 'utf8');
const dashSrc = fs.readFileSync(path.join(SRC_ROOT, 'components/Dashboard.svelte'), 'utf8');
const heroSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/shared/ui/PageHero.svelte'), 'utf8');
const contractsTs = fs.readFileSync(path.join(SRC_ROOT, 'lib/shared/api/contracts.ts'), 'utf8');
const adaptersTs = fs.readFileSync(path.join(SRC_ROOT, 'lib/shared/api/adapters.ts'), 'utf8');

assert.ok(tokensCss.includes('--glass-overlay-bg') && tokensCss.includes('--glass-dock-bg'));
assert.ok(tokensCss.includes('--am-canvas') && tokensCss.includes('--am-raise') && tokensCss.includes('Gabarito') && tokensCss.includes('Onest'), 'Design tokens must implement Atmosphere soft-clay material system & Gabarito/Onest typography');
assert.ok(tokensCss.includes('--am-page-gap: 1.5rem') && tokensCss.includes('--am-card-pad: 1.5rem'), 'Standardized console layout rhythm tokens must be defined');

// Cross-page content-box consistency: all top-level console pages share 24px (space-y-6) rhythm without nested max-w-7xl wrappers
const hasConsistentPageShell = (src: string): boolean => {
  const tmpl = src.replace(/^[\s\S]*<\/script>/, '').replace(/<svelte:window[\s\S]*?\/>/g, '');
  const m = tmpl.match(/<div\s+[^>]*class="([^"]+)"/);
  return Boolean(m && /\bspace-y-6\b/.test(m[1]) && !/\bmax-w-7xl\b/.test(m[1])) && !/<div[^>]*class="[^"]*\bspace-y-8\b/.test(tmpl);
};

assert.equal(hasConsistentPageShell('<script></script><div class="space-y-8 w-full">'), false, 'Layout consistency check must reject divergent space-y-8 roots');
assert.equal(hasConsistentPageShell('<script></script><div class="space-y-6 max-w-7xl mx-auto px-4 lg:px-8 py-6">'), false, 'Layout consistency check must reject nested max-w-7xl double-padding');

for (const featureRel of [
  'components/Dashboard.svelte',
  'components/AgentActivity.svelte',
  'lib/features/agents/Agents.svelte',
  'lib/features/bridges/Bridges.svelte',
  'lib/features/clients/Clients.svelte',
  'lib/features/code/CodeIntel.svelte',
  'lib/features/context/Context.svelte',
  'lib/features/detector/Detector.svelte',
  'lib/features/docs/DocsView.svelte',
  'lib/features/doctor/Doctor.svelte',
  'lib/features/persona/Persona.svelte',
  'lib/features/remote/RemoteAccess.svelte',
  'lib/features/savings/Savings.svelte',
  'lib/features/search/Search.svelte',
  'lib/features/settings/SettingsView.svelte',
  'lib/features/skills/Skills.svelte',
  'lib/features/tasks/Tasks.svelte',
  'lib/features/studio3d/Tools3DSetup.svelte',
  'lib/features/studio3d/Model3DDesign.svelte',
  'lib/features/yamanaka/YamanakaStudio.svelte'
]) {
  const fSrc = fs.readFileSync(path.join(SRC_ROOT, featureRel), 'utf8');
  assert.ok(hasConsistentPageShell(fSrc), `Console view ${featureRel} must use canonical space-y-6 shell without nested max-w-7xl container`);
}
const activitySrc = fs.readFileSync(path.join(SRC_ROOT, 'components/AgentActivity.svelte'), 'utf8');
assert.ok(activitySrc.includes('items-stretch') && !activitySrc.includes('gap-6 items-start'), 'AgentActivity split grid must stretch columns to equal height');
assert.ok(tokensCss.includes('--content-max-width: 100%') && !tokensCss.includes('--content-max-width: 80rem') && layoutSrc.includes('console-content-container') && layoutSrc.includes('isCustomLayoutRoute'), 'Layout must use full-width 100% desktop console container with explicit custom opt-out routes');

// Zero hidden/empty catch blocks in audited SSE/3D/Docs/Layout components
const hasEmptyCatch = (src: string): boolean => /\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)?\s*\}/.test(src);
assert.equal(hasEmptyCatch('try { foo(); } catch (_) {}'), true, 'Silent-catch check must flag empty catch blocks');
for (const guardedRel of [
  'lib/features/studio3d/Model3DDesign.svelte',
  'lib/features/docs/DocsView.svelte',
  'routes/+layout.svelte',
  'components/AgentActivity.svelte',
  'lib/features/tasks/Tasks.svelte',
  'lib/features/tasks/GateReviewModal.svelte',
  'lib/features/tasks/Gate1PlanPane.svelte',
  'lib/features/tasks/Gate2DeliveryPane.svelte',
  'lib/features/tasks/GateVerdictDock.svelte',
  'lib/features/tasks/DorCheckPanel.svelte',
  'lib/features/yamanaka/YamanakaStudio.svelte',
  'lib/features/yamanaka/StoryboardGenerator.svelte',
  'lib/features/yamanaka/AnimeGenerator.svelte'
]) {
  const gSrc = fs.readFileSync(path.join(SRC_ROOT, guardedRel), 'utf8');
  assert.equal(hasEmptyCatch(gSrc), false, `${guardedRel} must handle errors explicitly without empty catch blocks`);
}
const model3dSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/features/studio3d/Model3DDesign.svelte'), 'utf8');
assert.ok(model3dSrc.includes('EventSource.CLOSED') && model3dSrc.includes('onRefined={handleRefinedAsset}'), 'Model3DDesign must reset on permanent SSE close and reuse handleRefinedAsset');
assert.ok(surfacesCss.includes('.glass-overlay') && surfacesCss.includes('.glass-dock'));
assert.ok(surfacesCss.includes('main select option'), '4-color gradient system must style select/option controls');
assert.ok(motionCss.includes('@starting-style') && motionCss.includes('::view-transition-new(konoha-stage)'));
assert.ok(motionCss.includes('@media (prefers-reduced-motion: reduce)') && motionCss.includes('ninja-float-kinetic'));
assert.ok(layoutSrc.includes('konoha-desktop-left-nav') && !layoutSrc.includes('lg:order-2'), 'Desktop navigation must sit on the left side');
assert.ok(layoutSrc.includes('lg:rounded-[26px]'), 'Desktop left navigation rail must use Atmosphere floating rounded geometry');
assert.ok(fs.existsSync(path.join(SRC_ROOT, 'routes/login/+page.svelte')), '/login route must exist so GET /login never returns 404');
const hooksServerSrc = fs.readFileSync(path.join(SRC_ROOT, 'hooks.server.ts'), 'utf8');
assert.ok(hooksServerSrc.includes('no-store'), 'hooks.server.ts must disable stale HTML caching via Cache-Control: no-store');

// Full Svelte + Pure TypeScript verification: tsconfig.json exists, jsconfig.json gone, zero .js/.mjs/.cjs in apps/web/, all Svelte scripts use lang="ts"
assert.ok(fs.existsSync(path.join(WEB_ROOT, 'tsconfig.json')), 'apps/web/tsconfig.json must exist');
assert.ok(!fs.existsSync(path.join(WEB_ROOT, 'jsconfig.json')), 'apps/web/jsconfig.json must be removed in favor of tsconfig.json');
assert.ok(fs.existsSync(path.join(WEB_ROOT, 'vite.config.ts')), 'apps/web/vite.config.ts must exist');
assert.ok(fs.existsSync(path.join(WEB_ROOT, 'playwright.config.ts')), 'apps/web/playwright.config.ts must exist');
assert.ok(fs.existsSync(path.join(WEB_ROOT, 'scripts/write-build-meta.ts')), 'apps/web/scripts/write-build-meta.ts must exist');
assert.deepEqual(walkNonIgnoredJsFiles(WEB_ROOT), [], 'apps/web/ must contain zero .js/.mjs/.cjs source files');
const leftoverJs = allSrcFiles.filter((f) => f.endsWith('.js')).map((f) => path.relative(WEB_ROOT, f));
assert.deepEqual(leftoverJs, [], `Expected zero .js files under apps/web/src/, found: ${leftoverJs.join(', ')}`);
const untypedSvelte = allSrcFiles
  .filter((f) => f.endsWith('.svelte'))
  .filter((f) => {
    const src = fs.readFileSync(f, 'utf8');
    return /<script(?:\s+module)?\s*>/.test(src);
  })
  .map((f) => path.relative(WEB_ROOT, f));
assert.deepEqual(untypedSvelte, [], `All Svelte components must use <script lang="ts">: ${untypedSvelte.join(', ')}`);
assert.ok(layoutSrc.includes('NinjaLoader') && layoutSrc.includes('registerViewTransitions(onNavigate)'));
assert.ok(errorSrc.includes('NINJA_ROSTER') && errorSrc.includes('error-all9-ninja-parade'), 'Custom 404 must render all 9 animated ninja models');
assert.ok(loginSrc.includes('triggerSubmitShockwave') && loginSrc.includes('createChakraSpring'), 'Login must use interactive spring motion & submit shockwave');
assert.ok(dashSrc.includes('NinjaSquadBar') && dashSrc.includes('NinjaLoader'), 'Dashboard must include all-9 ninja squad stage and random NinjaLoader');
assert.ok(heroSrc.includes('NinjaCompanionStage'), 'PageHero must display animated route ninja companion across all pages');
assert.ok(dockSrc.includes('ArrowRight') && dockSrc.includes('ArrowLeft') && dockSrc.includes('lg:hidden'));
assert.ok(dockSrc.includes('dock-item-more') && dockSrc.includes('konoha-dock-more-menu'), 'Mobile BottomDock must provide a More navigation menu for remaining routes');
assert.equal(layoutSrc.includes('Toggle mobile menu sidebar'), false, 'Mobile header must not render redundant hamburger menu toggle');
assert.equal(layoutSrc.includes('toggleMobileSidebar'), false, 'Mobile drawer toggle handler must be removed from +layout.svelte');
assert.equal(layoutSrc.includes('isMobileSidebarOpen'), false, 'Mobile drawer state must be removed from +layout.svelte');
assert.equal(layoutSrc.includes('Close mobile navigation sidebar'), false, 'Mobile drawer backdrop must be removed from +layout.svelte');
assert.ok(layoutSrc.includes('hidden lg:flex') && layoutSrc.includes('aria-label="Toggle sidebar"'), 'Desktop sidebar and collapse toggle must remain active on lg+ viewports');

// Shared nav matching & complete BottomDock coverage of all navConfig routes
assert.equal(isNavItemActive(undefined, '/dashboard'), false);
assert.equal(isNavItemActive('/dashboard', '/'), true);
assert.equal(isNavItemActive('/yamanaka', '/yamanaka/storyboard'), true);
assert.equal(isNavItemActive('/skills', '/agents'), false);
const dockDirectIds = new Set([...dockSrc.matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]));
const navItemIds = getNavSections().flatMap((s) => s.items.map((it) => it.id));
assert.ok(navItemIds.every((id) => dockDirectIds.has(id) || dockSrc.includes('getNavSections()')), 'Every sidebar navigation item must remain reachable via BottomDock on mobile');
assert.ok(contractsTs.includes('KonohaApiAdapter') && adaptersTs.includes('normalizeApiError') && adaptersTs.includes('VITE_KONOHA_API_BASE_URL'));

// Transparent compressed 9-tailed fox logos, favicons, and shared cinematic fire-ember background
const STATIC_DIR = path.join(WEB_ROOT, 'static');
const expectedStaticAssets = [
  { name: 'favicon.ico', magic: [0x00, 0x00, 0x01, 0x00], maxBytes: 15000 },
  { name: 'apple-touch-icon.png', magic: [0x89, 0x50, 0x4e, 0x47], maxBytes: 30000 },
  { name: 'fox_kyubi_16.png', magic: [0x89, 0x50, 0x4e, 0x47], maxBytes: 3000 },
  { name: 'fox_kyubi_32.png', magic: [0x89, 0x50, 0x4e, 0x47], maxBytes: 4000 },
  { name: 'fox_kyubi_64.png', magic: [0x89, 0x50, 0x4e, 0x47], maxBytes: 8000 },
  { name: 'fox_kyubi_192.png', magic: [0x89, 0x50, 0x4e, 0x47], maxBytes: 35000 },
  { name: 'fox_kyubi_512.png', magic: [0x89, 0x50, 0x4e, 0x47], maxBytes: 140000 },
  { name: 'fox_kyubi_logo.webp', magic: [0x52, 0x49, 0x46, 0x46], maxBytes: 30000 },
  { name: 'fox_kyubi_bg.webp', magic: [0x52, 0x49, 0x46, 0x46], maxBytes: 250000 }
];
for (const asset of expectedStaticAssets) {
  const fullPath = path.join(STATIC_DIR, asset.name);
  assert.ok(fs.existsSync(fullPath), `Missing optimized fox asset: ${asset.name}`);
  const bytes = fs.readFileSync(fullPath);
  assert.ok(bytes.length > 100 && bytes.length <= asset.maxBytes, `${asset.name} size ${bytes.length} outside (100..${asset.maxBytes})`);
  assert.deepEqual(Array.from(bytes.subarray(0, 4)), asset.magic, `${asset.name} header signature mismatch`);
}

const appHtml = fs.readFileSync(path.join(SRC_ROOT, 'app.html'), 'utf8');
assert.ok(appHtml.includes('/favicon.ico') && appHtml.includes('/fox_kyubi_logo.webp') && appHtml.includes('/fox_kyubi_bg.webp'), 'app.html must reference favicon, logo, and Kyubi background WebP');
assert.equal(fs.existsSync(path.join(SRC_ROOT, 'lib/shared/ui/SharedRasenganBackground.svelte')), false, 'SharedRasenganBackground must be removed');
assert.equal(fs.existsSync(path.join(SRC_ROOT, 'lib/rasengan')), false, 'lib/rasengan directory must be removed');
const kyubiBgSrc = fs.readFileSync(path.join(SRC_ROOT, 'lib/shared/ui/KyubiBackground.svelte'), 'utf8');
assert.ok(kyubiBgSrc.includes('/fox_kyubi_bg.webp') && kyubiBgSrc.includes('createEmberFieldEngine') && kyubiBgSrc.includes('prefers-reduced-motion'), 'KyubiBackground must render Kyubi WebP and fire ember engine');
assert.ok(!kyubiBgSrc.includes('@threlte/core') && !kyubiBgSrc.includes('ThrelteRasenganScene'), 'KyubiBackground must not render Rasengan 3D WebGL');
assert.ok(layoutSrc.includes('/fox_kyubi_logo.webp') && loginSrc.includes('/fox_kyubi_logo.webp'), 'Sidebar and Login logo badges must use transparent /fox_kyubi_logo.webp');

assert.equal(classifyEmberPalette(true).additive, true, 'Dark mode embers must use additive fire glow');
assert.equal(classifyEmberPalette(false).additive, false, 'Light mode embers must use high-contrast non-additive blend');
const groundSpark = spawnEmberParticle('ground', 1440, 900, false);
assert.ok(groundSpark.y >= 900 * 0.84, 'Ground spark must originate near the lower ground horizon');
assert.equal(stepEmberParticle(groundSpark, 0.016, 1440, 900), true, 'Valid ember simulation step must advance');
assert.equal(stepEmberParticle(groundSpark, -1, 1440, 900), false, 'Negative delta time must be rejected safely');
assert.equal(stepEmberParticle(groundSpark, 0.016, 0, 900), false, 'Zero canvas width must be rejected safely');

// Contrast-checked glassmorphism & negative invalid-hex fallback
const lightSurfaceTokens: ThemeSurfaceTokens = {
  bg: '#f8fafc',
  surface: '#ffffff',
  surfaceHover: '#f1f5f9',
  border: '#cbd5e1',
  text: '#0f172a',
  textMuted: '#475569',
  cardBg: '#ffffff',
  cardBorder: '#cbd5e1'
};
const lightSample: ThemeDefinition = {
  id: 'rasengan',
  color: '#0284c7',
  accent: '#06b6d4',
  glow: 'rgba(2, 132, 199, 0.35)',
  gradient: ['#0B1729', '#124A72', '#0788C9', '#36DFFF'],
  light: lightSurfaceTokens,
  dark: lightSurfaceTokens
};
const highContrastGlass = computeGlassTokens(lightSample, lightSurfaceTokens, false);
assert.ok(highContrastGlass.contrast >= 10);
assert.ok(highContrastGlass.overlayBg.includes('92%'));
const lowContrastTokens: ThemeSurfaceTokens = {
  ...lightSurfaceTokens,
  text: '#64748b',
  surface: '#cbd5e1',
  border: '#94a3b8'
};
const lowContrastGlass = computeGlassTokens(lightSample, lowContrastTokens, false);
assert.ok(lowContrastGlass.contrast < 7 && lowContrastGlass.overlayBg.includes('96%'));
assert.equal(contrastRatio('invalid', 'invalid'), 1);

// Zero new runtime npm dependencies
const pkg = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
};
assert.deepEqual(Object.keys(pkg.dependencies || {}), [], 'apps/web must keep zero runtime npm dependencies');

assert.ok(!surfacesCss.includes('backdrop-filter'), 'surfaces.css cards must stay within R-10 blur dose cap');
assert.ok(appCssExists(SRC_ROOT) && fs.readFileSync(path.join(SRC_ROOT, 'app.css'), 'utf8').includes('cursor: pointer'), 'app.css base layer must define cursor: pointer');
assert.ok(!heroSrc.includes('ninja-aura-pulse'), 'PageHero must avoid endless pulsing background orbs');

console.log(`✅ design_motion_and_structure: ${allSrcFiles.length} src files <=700 lines, ${routePages.length} thin routes, 9 ninjas (18 sprites), Pure TypeScript verified`);
