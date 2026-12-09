#!/usr/bin/env node
/**
 * Verification Suite: Cross-Framework Build Spec Parity (`nextjs`, `sveltekit`, `nuxt`, `angular`)
 *
 * Verifies for both `build_from_text` and `build_from_source`:
 * 1. `hero_min_slides >= 4` in `design_tokens` and `>=4 slides` in `directives` (no `>=3` regression).
 * 2. Bottom dock requirement (`data-bottom-dock`, `position: fixed`, `pb-20`, `safe-area`, `>=44px`).
 * 3. Per-framework card-motion requirement covering `product`, `feature`, `bento`, `metric`, `content`
 *    cards and naming the exact framework-native motion stack for each target.
 * 4. 4-gradient tokens (`--grad-1..--grad-4`, `--grad-ambient`, `--grad-mesh`).
 * 5. Light / dark / system 3-theme requirement in tokens and directives.
 * 6. Dynamic `4xx/5xx` error-page requirement.
 * 7. Seeded desktop menu pattern selection from `>= 3` valid patterns that genuinely varies across seeds.
 * 8. `generative_ui` 4-framework rendering parity with 4 hero slides and card motion transitions intact.
 */
'use strict';

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const {
  buildFromText,
  buildFromSource,
  DESKTOP_NAV_PATTERNS,
  HERO_LAYOUT_PATTERNS,
  CARD_MOTION_TYPES
} = require(path.join(ROOT, 'dist', 'src', 'mcp', 'build_spec'));
const runtimeState = require(path.join(ROOT, 'dist', 'src', 'mcp', 'runtime_state'));
const {
  GENERATIVE_UI_TARGETS,
  consumeGenerativeUiChunks,
  renderGenerativeUiForAllTargets
} = require(path.join(ROOT, 'dist', 'src', 'mcp', 'generative_ui', 'index'));

interface FrameworkExpectation {
  id: 'nextjs' | 'sveltekit' | 'nuxt' | 'angular';
  cardMotionTokens: string[];
}

const FRAMEWORK_EXPECTATIONS: readonly FrameworkExpectation[] = [
  {
    id: 'nextjs',
    cardMotionTokens: ['Framer Motion', 'motion/react', 'layout', 'whileHover', 'whileInView', 'spring']
  },
  {
    id: 'sveltekit',
    cardMotionTokens: ['svelte/motion', 'Spring', 'Tween', 'transition']
  },
  {
    id: 'nuxt',
    cardMotionTokens: ['motion-v', 'motion', 'AnimatePresence', 'useSpring', 'useScroll', 'spring']
  },
  {
    id: 'angular',
    cardMotionTokens: ['motion', 'animate', 'spring', 'stagger', 'inView', 'animate.enter']
  }
];

const ALLOWED_DESKTOP_NAV_IDS = new Set<string>(DESKTOP_NAV_PATTERNS.map((p: { id: string }) => p.id));

function assertSingleSpecParity(spec: any, fw: FrameworkExpectation, modeLabel: string): void {
  const directives = (spec.directives || []).join('\n');
  const tokens = spec.design_tokens || {};

  assert.strictEqual(spec.status, 'success', `${modeLabel}(${fw.id}): status must be success`);
  assert.ok(tokens.hero_min_slides >= 4, `${modeLabel}(${fw.id}): hero_min_slides must be >= 4, got ${tokens.hero_min_slides}`);
  assert.ok(directives.includes('>=4 slides'), `${modeLabel}(${fw.id}): directives must enforce >=4 slides`);
  assert.ok(!directives.includes('>=3 slides'), `${modeLabel}(${fw.id}): directives must not regress to >=3 slides`);

  for (const dockMarker of ['data-bottom-dock', 'position: fixed', 'pb-20', 'safe-area', '>=44px']) {
    assert.ok(directives.includes(dockMarker), `${modeLabel}(${fw.id}): missing bottom dock marker "${dockMarker}"`);
  }

  assert.ok(directives.includes('Card Motion ('), `${modeLabel}(${fw.id}): missing Card Motion directive`);
  for (const cardType of CARD_MOTION_TYPES) {
    assert.ok(directives.includes(cardType), `${modeLabel}(${fw.id}): Card Motion missing card type "${cardType}"`);
  }
  for (const libToken of fw.cardMotionTokens) {
    assert.ok(directives.includes(libToken), `${modeLabel}(${fw.id}): Card Motion missing framework token "${libToken}"`);
    assert.ok(tokens.card_motion?.directive?.includes(libToken), `${modeLabel}(${fw.id}): design_tokens.card_motion missing "${libToken}"`);
  }
  assert.strictEqual(tokens.card_motion?.framework, fw.id, `${modeLabel}(${fw.id}): card_motion.framework mismatch`);

  const cssBlock = String(tokens.gradient_palette?.css_tokens_block || '');
  for (const gradToken of ['--g1:', '--g2:', '--g3:', '--g4:', '--bg:', '--text:', '--glass-bg:', '--glass-border:', '--glass-blur:20px', '--glass-blur:24px', '--glass-highlight:', '--grad-1:var(--g1)', '--grad-4:var(--g4)', '--grad-ambient:', '--grad-mesh:']) {
    assert.ok(cssBlock.includes(gradToken), `${modeLabel}(${fw.id}): missing token "${gradToken}"`);
  }
  assert.strictEqual(tokens.gradient_palette?.colors?.length, 4, `${modeLabel}(${fw.id}): expected 4 gradient colors`);
  assert.ok(cssBlock.includes('@media (prefers-color-scheme:dark)'), `${modeLabel}(${fw.id}): css_tokens_block missing @media (prefers-color-scheme:dark)`);
  assert.ok(String(spec.theme_contract || '').includes('light|dark|system') && String(spec.theme_contract || '').includes('data-theme-toggle'), `${modeLabel}(${fw.id}): missing compact 3-mode theme_contract`);
  assert.ok(tokens.hero_layout_pattern && typeof tokens.hero_layout_pattern.id === 'string', `${modeLabel}(${fw.id}): missing design_tokens.hero_layout_pattern`);

  assert.deepStrictEqual(tokens.theme_modes, ['light', 'dark', 'system'], `${modeLabel}(${fw.id}): missing light/dark/system theme_modes`);
  assert.ok(directives.includes('light, dark, and system'), `${modeLabel}(${fw.id}): directives must require light, dark, and system`);
  assert.ok(directives.includes('4xx/5xx'), `${modeLabel}(${fw.id}): directives must require custom 4xx/5xx error pages`);

  const desktopNav = tokens.desktop_nav_pattern;
  assert.ok(desktopNav && typeof desktopNav.id === 'string', `${modeLabel}(${fw.id}): missing design_tokens.desktop_nav_pattern`);
  assert.ok(ALLOWED_DESKTOP_NAV_IDS.has(desktopNav.id), `${modeLabel}(${fw.id}): invalid desktop_nav_pattern "${desktopNav.id}"`);
  assert.ok(directives.includes(`[${desktopNav.id}]`), `${modeLabel}(${fw.id}): directives must name chosen pattern [${desktopNav.id}]`);
  assert.ok(directives.includes('ban oversized full-screen display-font menu overlays'), `${modeLabel}(${fw.id}): missing overlay ban`);
  assert.ok(directives.includes('14px-16px nav items'), `${modeLabel}(${fw.id}): missing 14px-16px nav item constraint`);
  assert.ok(directives.includes('zero duplicate nav DOM'), `${modeLabel}(${fw.id}): missing zero duplicate nav DOM constraint`);

  // Guardrail 1: bottom dock must be mobile-only (md:hidden / display:none >=768px)
  for (const marker of ['mobile-only docking bottom navigation', 'md:hidden', 'display:none >=768px', 'never desktop-visible']) {
    assert.ok(directives.includes(marker), `${modeLabel}(${fw.id}): missing mobile-only bottom dock rule "${marker}"`);
  }
  assert.ok(String(tokens.nav_menu_policy || '').includes('md:hidden') && String(tokens.nav_menu_policy || '').includes('>=768px'), `${modeLabel}(${fw.id}): nav_menu_policy missing mobile-only dock rule`);

  // Guardrail 2: hamburger toggle / mobile drawer / slide-out menu ban
  for (const banToken of ['ban hamburger toggle', 'mobile drawer', 'slide-out menu']) {
    assert.ok(directives.includes(banToken), `${modeLabel}(${fw.id}): missing hamburger/drawer ban "${banToken}"`);
  }
  assert.ok(String(tokens.nav_menu_policy || '').includes('ban hamburger/drawer'), `${modeLabel}(${fw.id}): nav_menu_policy missing hamburger ban`);

  // Guardrail 3: full-width hero + frameless transparent 3D
  for (const heroToken of ['full-width edge-to-edge w-full', 'no max-width/inset/boxed/rounded card wrapper', 'frameless transparent 3D', 'no box, border, opaque canvas bg, or white panel']) {
    assert.ok(directives.includes(heroToken), `${modeLabel}(${fw.id}): missing hero/3D rule "${heroToken}"`);
  }
  assert.ok(String(tokens.hero_layout_policy || '').includes('frameless transparent 3D'), `${modeLabel}(${fw.id}): missing hero_layout_policy token`);

  // Guardrail 4: scrolled-header >=4.5:1 contrast across light, dark, and system
  for (const hdrToken of ['scrolled sticky header token pair', '--header-scrolled-bg', '--header-scrolled-fg', '>=4.5:1', 'light, dark, system', 'never inherit unchecked']) {
    assert.ok(directives.includes(hdrToken), `${modeLabel}(${fw.id}): missing scrolled-header contrast rule "${hdrToken}"`);
  }
  assert.ok(String(tokens.scrolled_header_contrast || '').includes('>=4.5:1 in light, dark, system'), `${modeLabel}(${fw.id}): missing scrolled_header_contrast token`);
  assert.ok(cssBlock.includes('--header-scrolled-bg:') && cssBlock.includes('--header-scrolled-fg:'), `${modeLabel}(${fw.id}): css_tokens_block missing scrolled header tokens`);

  // Guardrail 5: single-blur glassmorphism (20px/24px), token tint, @supports fallback, NO glass-on-glass or neon glow
  for (const glassToken of ['single system-wide blur (20px light / 24px dark via --glass-blur', 'token-tinted --glass-bg', 'consistent 1px luminous hairline borders', '@supports not (backdrop-filter: blur(1px)) fallback', 'NO glass-on-glass stacking', 'ban plain white/opaque cards', 'ad-hoc corner tints']) {
    assert.ok(directives.includes(glassToken), `${modeLabel}(${fw.id}): missing glass rule "${glassToken}"`);
  }
  assert.ok(String(tokens.glass_card_uniformity || '').includes('NO glass-on-glass stacking'), `${modeLabel}(${fw.id}): missing glass_card_uniformity token`);
  assert.equal(String(tokens.glass_background_light || '').includes('255, 255, 255'), false, `${modeLabel}(${fw.id}): glass_background_light must not use pure white rgba`);

  // Guardrail 6: Three.js/WebGL allowed; ban ONLY THREE.Clock & PCFSoftShadowMap, require THREE.Timer/RAF, touch-action: none, zero warnings
  for (const rtToken of ['explicitly ALLOWED', 'ban ONLY THREE.Clock', 'THREE.Timer or RAF delta', 'touch-action: none', '@use-gesture/drag targets', 'zero console errors, browser/build warnings, deprecations, CVEs']) {
    assert.ok(directives.includes(rtToken), `${modeLabel}(${fw.id}): missing runtime hygiene rule "${rtToken}"`);
  }
  assert.ok(String(tokens.runtime_hygiene_policy || '').includes('Three.js/WebGL allowed') && String(tokens.runtime_hygiene_policy || '').includes('THREE.Clock') && String(tokens.runtime_hygiene_policy || '').includes('touch-action: none'), `${modeLabel}(${fw.id}): missing runtime_hygiene_policy token`);
}

function testFourFrameworkSpecParity(srcDir: string): void {
  assert.ok(DESKTOP_NAV_PATTERNS.length >= 3, `Expected >= 3 desktop nav patterns, found ${DESKTOP_NAV_PATTERNS.length}`);

  for (const fw of FRAMEWORK_EXPECTATIONS) {
    const rawText = buildFromText(`parity-${fw.id}`, 'Spatial design system showcase with analytics and telemetry.', fw.id);
    assert.ok(Buffer.byteLength(rawText, 'utf8') < 25000, `buildFromText(${fw.id}) exceeded 25KB budget`);
    assertSingleSpecParity(JSON.parse(rawText), fw, 'buildFromText');

    const rawSource = buildFromSource(`parity-src-${fw.id}`, srcDir, fw.id);
    assert.ok(Buffer.byteLength(rawSource, 'utf8') < 25000, `buildFromSource(${fw.id}) exceeded 25KB budget`);
    assertSingleSpecParity(JSON.parse(rawSource), fw, 'buildFromSource');
  }
}

function testDesktopNavSeededVarietyAndDeterminism(srcDir: string): void {
  const firstRun = JSON.parse(buildFromText('deterministic-seed-check', 'Architectural portfolio', 'sveltekit'));
  const secondRun = JSON.parse(buildFromText('deterministic-seed-check', 'Architectural portfolio', 'sveltekit'));
  assert.strictEqual(
    firstRun.design_tokens.desktop_nav_pattern.id,
    secondRun.design_tokens.desktop_nav_pattern.id,
    'Same seed must deterministically select the same desktop nav pattern'
  );
  assert.strictEqual(
    firstRun.design_tokens.hero_layout_pattern.id,
    secondRun.design_tokens.hero_layout_pattern.id,
    'Same seed must deterministically select the same hero layout pattern'
  );

  assert.ok(HERO_LAYOUT_PATTERNS.length >= 5, `Expected >= 5 hero layout patterns, found ${HERO_LAYOUT_PATTERNS.length}`);
  const textPatterns = new Set<string>();
  const sourcePatterns = new Set<string>();
  const heroPatterns = new Set<string>();
  for (let i = 0; i < 24; i += 1) {
    const sampleName = `brand-seed-${i}-${i * 17}`;
    const textSpec = JSON.parse(buildFromText(sampleName, 'Architectural gallery website', 'nextjs', { design_variance: (i % 10) + 1 }));
    textPatterns.add(textSpec.design_tokens.desktop_nav_pattern.id);
    heroPatterns.add(textSpec.design_tokens.hero_layout_pattern.id);
    const srcSpec = JSON.parse(buildFromSource(sampleName, srcDir, 'angular'));
    sourcePatterns.add(srcSpec.design_tokens.desktop_nav_pattern.id);
  }
  assert.ok(textPatterns.size >= 3, `Expected >= 3 distinct desktop nav patterns across seeds in buildFromText, got ${textPatterns.size}`);
  assert.ok(sourcePatterns.size >= 3, `Expected >= 3 distinct desktop nav patterns across seeds in buildFromSource, got ${sourcePatterns.size}`);
  assert.ok(heroPatterns.size >= 4, `Expected >= 4 distinct creative hero patterns across seeds/dials, got ${heroPatterns.size}`);

  const dbMod = require(path.join(ROOT, 'dist', 'src', 'db'));
  const conn = dbMod.getDb();
  try {
    const sampleBody = '---\nname: reference-style-design\n---\n# Reference Style Design\n' + 'Enforce 4-gradient non-purple palette, full glassmorphism cards, responsive 375/768/1440 grid, and kinetic motion choreography. '.repeat(4);
    conn.prepare("INSERT OR REPLACE INTO skills (name, skill_name, type, content) VALUES (?, ?, 'reference', ?)").run(
      'jonin-skill/reference-style-design',
      'jonin-skill',
      sampleBody
    );
    for (const prefix of ['nextjs', 'svelte', 'nuxt', 'angular']) {
      for (const sName of [`jonin-skill/${prefix}-ui-expert`, `jonin-skill/motion-${prefix}`]) {
        conn.prepare("INSERT OR IGNORE INTO skills (name, skill_name, type, content) VALUES (?, ?, 'reference', ?)").run(
          sName,
          'jonin-skill',
          `# ${sName}\n` + 'Framework UI and spring motion rules for responsive glassmorphism sections and reduced-motion discipline. '.repeat(3)
        );
      }
    }
  } finally {
    conn.close();
  }
  for (const fw of FRAMEWORK_EXPECTATIONS) {
    const standardRaw = buildFromText(`lean-${fw.id}`, 'Online ceramics shop with product catalog and checkout', fw.id);
    const byteSize = Buffer.byteLength(standardRaw, 'utf8');
    console.log(`    buildFromText(lean-${fw.id}): ${byteSize} bytes`);
    assert.ok(byteSize < 12000, `buildFromText(${fw.id}) standard payload must stay < 12000 B (got ${byteSize})`);
    const standardSpec = JSON.parse(standardRaw);
    assert.strictEqual(standardSpec.required_skills.length, 4, `buildFromText(${fw.id}) standard website must scope required_skills to 4 core skills, got ${standardSpec.required_skills.join(',')}`);
    const refSkill = Array.isArray(standardSpec.embedded_skill_content)
      ? standardSpec.embedded_skill_content.find((s: { skill_name?: string; content?: string }) => s?.skill_name === 'jonin-skill/reference-style-design')
      : null;
    assert.ok(refSkill && String(refSkill.content || '').length >= 180, `buildFromText(${fw.id}) must embed >=180-char jonin-skill/reference-style-design preview`);
  }
}

function extractRenderedTemplatePortion(fw: string, code: string): string {
  if (fw === 'nextjs') {
    const start = code.indexOf('function renderNodeBody(');
    assert.ok(start > 0, 'nextjs: missing renderNodeBody template function');
    return code.slice(start);
  }
  if (fw === 'sveltekit') {
    const scriptEnd = code.indexOf('</script>');
    const styleStart = code.indexOf('<style>');
    assert.ok(scriptEnd > 0 && styleStart > scriptEnd, 'sveltekit: missing template bounds');
    return code.slice(scriptEnd + '</script>'.length, styleStart);
  }
  if (fw === 'nuxt') {
    const tplStart = code.indexOf('<template>');
    const tplEnd = code.indexOf('</template>');
    assert.ok(tplStart > 0 && tplEnd > tplStart, 'nuxt: missing <template> bounds');
    return code.slice(tplStart, tplEnd + '</template>'.length);
  }
  const tplStart = code.indexOf('template: `');
  const stylesStart = code.indexOf('styles: [`');
  assert.ok(tplStart > 0 && stylesStart > tplStart, 'angular: missing template literal bounds');
  return code.slice(tplStart, stylesStart);
}

async function testGenerativeUiHero4SlidesAndParity(): Promise<void> {
  const payload = [
    JSON.stringify({ v: 1, type: 'meta', title: 'Four Slide Hero', seed: 'parity-kui', theme: 'dark' }),
    JSON.stringify({
      v: 1,
      id: 'hero4',
      type: 'hero',
      props: {
        title: 'Four-Slide Hero Stage',
        summary: 'Streams safely across all four target stacks.',
        slides: [
          { title: 'Slide One', badge: '01' },
          { title: 'Slide Two', badge: '02' },
          { title: 'Slide Three', badge: '03' },
          { title: 'Slide Four', badge: '04' }
        ]
      }
    }),
    JSON.stringify({ v: 1, id: 'sec1', type: 'section', props: { title: 'Grid Section', layout: 'bento', columns: 3 } }),
    JSON.stringify({ v: 1, id: 'card1', parent: 'sec1', type: 'card', props: { title: 'Glass Card', badge: 'Featured', icon: 'sparkle', href: '/cards' } }),
    JSON.stringify({ v: 1, id: 'met1', parent: 'sec1', type: 'metric', props: { label: 'Latency', value: '4.2ms', delta: '-12%', trend: 'up', icon: 'chart-line-up' } }),
    JSON.stringify({ v: 1, id: 'med1', parent: 'sec1', type: 'media', props: { src: '/assets/stage.webp', alt: 'Stage visual', aspect: '4/3' } }),
    JSON.stringify({ v: 1, id: 'bdg1', parent: 'sec1', type: 'badge', props: { label: 'Verified', tone: 'success', icon: 'check-circle' } }),
    JSON.stringify({ v: 1, id: 'cal1', type: 'callout', props: { title: 'Notice', body: 'Zero unvalidated HTML.', tone: 'warn', icon: 'warning' } }),
    JSON.stringify({ v: 1, id: 'btn1', type: 'button', props: { label: 'Sync', action: 'sync_cards', icon: 'lightning' } }),
    JSON.stringify({ v: 1, id: 'lst1', type: 'list', props: { items: [{ title: 'Item A', detail: 'Active', icon: 'pulse', href: '/items/a' }] } }),
    JSON.stringify({ v: 1, id: 'tbl1', type: 'table', props: { columns: ['Target', 'Status'], rows: [['nextjs', 'ready']] } }),
    JSON.stringify({ v: 1, type: 'done' })
  ].join('\n');

  const consumed = await consumeGenerativeUiChunks([payload], { target: 'nextjs', seed: 'parity-kui' });
  assert.strictEqual(consumed.ok, true);
  assert.strictEqual(consumed.nodes.length, 10);

  const rendered = renderGenerativeUiForAllTargets(consumed.nodes, { seed: 'parity-kui', componentName: 'ParityDeck' });
  for (const fw of GENERATIVE_UI_TARGETS) {
    const out = rendered[fw];
    const tpl = extractRenderedTemplatePortion(fw, out.code);

    assert.ok(out.code.includes('Slide Four'), `${fw}: 4th hero slide must render`);
    assert.ok(out.css.includes('transition: transform 280ms'), `${fw}: .kui-glass card transition missing`);
    assert.ok(out.css.includes('--header-scrolled-bg:') && out.css.includes('--header-scrolled-fg:'), `${fw}: scrolled header contrast tokens missing`);
    assert.ok(out.css.includes('.kui-hero-stage { width: 100%; border-radius: 0; border: 0;'), `${fw}: full-width frameless hero stage missing`);
    assert.ok(out.css.includes('touch-action: none') && out.css.includes('@media (min-width: 768px) { [data-bottom-dock] { display: none; } }'), `${fw}: touch-action or mobile-only bottom dock rule missing`);
    assert.ok(out.code.includes('sync_cards') && out.code.includes('Item A') && out.code.includes('<table'), `${fw}: list/table/action parity regressed`);

    // B1: rendered template portion (stripped of embedded JSON) must render all schema props
    assert.ok(out.usedIcons.includes('pulse'), `${fw}: usedIcons must include list item icon`);
    if (fw === 'nextjs') {
      assert.ok(tpl.includes('<ItemIcon size={18} weight="duotone" />'), 'nextjs: list-item icon missing in template');
      assert.ok(tpl.includes('p.badge') && tpl.includes('className="kui-badge"'), 'nextjs: card badge markup missing in template');
      assert.ok(out.code.includes('const KUI_CSS =') && tpl.includes('<style>{KUI_CSS}</style>'), 'nextjs: embedded KUI_CSS stylesheet missing');
      assert.ok(out.code.includes('.kui-glass') && out.code.includes('--header-scrolled-bg:'), 'nextjs: full token stylesheet missing from code');
    } else if (fw === 'sveltekit') {
      assert.ok(tpl.includes('<svelte:component this={iconMap[listItem.icon]} size={18} />'), 'sveltekit: list-item icon missing in template');
      assert.ok(tpl.includes('entry.props.badge') && tpl.includes('class="kui-badge"'), 'sveltekit: card badge markup missing in template');
    } else if (fw === 'nuxt') {
      assert.ok(tpl.includes('<component :is="iconMap[listItem.icon]" v-if="listItem.icon && iconMap[listItem.icon]" :size="18" />'), 'nuxt: list-item icon missing in template');
      assert.ok(tpl.includes('.props.badge') && tpl.includes('class="kui-badge"'), 'nuxt: card badge markup missing in template');
    } else {
      assert.ok(tpl.includes('listItem.icon') && tpl.includes('iconClassMap[listItem.icon]'), 'angular: list-item icon missing in template');
      assert.ok(tpl.includes("props['badge']") && tpl.includes('class="kui-badge"'), 'angular: card badge markup missing in template');
    }

    const toneMatches = tpl.match(/data-tone/g) || [];
    assert.ok(toneMatches.length >= 2, `${fw}: data-tone must appear on both root and child wrappers`);
    assert.ok(tpl.includes("'neutral'") && tpl.includes("'info'"), `${fw}: badge ('neutral') and callout ('info') data-tone defaults missing`);
    assert.ok(tpl.includes('kui-delta') && tpl.includes('data-trend') && tpl.includes("'flat'"), `${fw}: metric kui-delta/data-trend missing`);
    assert.ok(tpl.includes('data-layout') && tpl.includes("'bento'") && tpl.includes('data-columns') && tpl.includes('|| 3'), `${fw}: section data-layout/data-columns missing`);
    assert.ok(tpl.includes('kui-media') && tpl.includes('data-aspect') && tpl.includes("'16/9'"), `${fw}: media kui-media/data-aspect missing`);
    assert.ok(out.htmlPreview.includes('data-tone="success"') && out.htmlPreview.includes('data-tone="warn"') && out.htmlPreview.includes('data-aspect="4/3"'), `${fw}: htmlPreview parity check failed`);
  }
}

function testRuntimeHygienePolicyAcrossFrameworks(): void {
  const { buildFromText } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'build_spec'));
  for (const fw of ['nextjs', 'nuxt', 'sveltekit', 'angular'] as const) {
    const spec = JSON.parse(buildFromText(`hygiene-${fw}`, 'Creative showcase', fw));
    const policy = String(spec.design_tokens?.runtime_hygiene_policy || '');
    const dirs = (spec.directives || []).join('\n');
    assert.ok(policy.includes('THREE.Clock') && policy.includes('PCFSoftShadowMap') && policy.includes('data-scroll-behavior="smooth"'), `${fw}: missing runtime_hygiene_policy details`);
    assert.ok(dirs.includes('background-blend-mode') && dirs.includes('light, dark, and system'), `${fw}: directives must enforce theme & gradient washout ban`);
    assert.ok(dirs.includes('bg-[var(--bg-surface)]') && dirs.includes('banners + carousels + scroll + menus'), `${fw}: directives must enforce 5-surface Motion & flat card ban`);
  }

  const refsDir = path.join(ROOT, 'src', 'templates', 'skills', 'jonin-skill', 'references');
  for (const name of ['nextjs', 'svelte', 'nuxt', 'angular']) {
    const expert = fs.readFileSync(path.join(refsDir, `${name}-ui-expert.md`), 'utf8');
    const motionRef = fs.readFileSync(path.join(refsDir, `motion-${name}.md`), 'utf8');
    assert.ok(expert.includes('--header-scrolled-bg') && expert.includes('--header-scrolled-fg'), `${name}-ui-expert.md: missing scrolled header tokens`);
    assert.ok(expert.includes('prefers-color-scheme: dark') && !expert.includes('.bento-tile:hover { transform: scale(1.07); }') && !expert.includes('.glass-surface:hover { transform: scale(1.07); }'), `${name}-ui-expert.md: missing system media query or CSS-only hover remains`);
    assert.ok(motionRef.includes('--bg-glass') && motionRef.includes('--grad-mesh') && !motionRef.includes('bg-[var(--bg-surface)]'), `motion-${name}.md: missing full glass/gradient contract`);
  }
}

async function main(): Promise<void> {
  console.log('Running test_build_spec_framework_parity...');
  const prevRoot = runtimeState.getWorkspaceRoot();
  runtimeState.setWorkspaceRoot(ROOT);
  const srcDir = fs.mkdtempSync(path.join(ROOT, '.tmp-build-spec-parity-'));

  try {
    fs.writeFileSync(path.join(srcDir, 'index.html'), '<!doctype html><html><body><h1>Source Hero</h1></body></html>');
    testFourFrameworkSpecParity(srcDir);
    console.log('  ok   all 4 frameworks pass buildFromText + buildFromSource parity (>=4 slides, card motion, 4 gradients, 3 themes, 4xx/5xx, dock, desktop nav)');
    testDesktopNavSeededVarietyAndDeterminism(srcDir);
    console.log('  ok   seeded desktop nav choice is deterministic per seed and varies across seeds');
    await testGenerativeUiHero4SlidesAndParity();
    console.log('  ok   generative_ui renders 4-slide heroes and card motion with list/table/action parity');
    testRuntimeHygienePolicyAcrossFrameworks();
    console.log('  ok   runtime hygiene, 5-surface Motion & 4-framework blueprint parity verified');
    console.log('\nAll test_build_spec_framework_parity checks passed!');
  } finally {
    runtimeState.setWorkspaceRoot(prevRoot);
    tryRmSyncWithRetry(srcDir, { label: 'build-spec-parity-src' });
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
