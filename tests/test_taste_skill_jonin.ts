#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers/isolate_db.ts');
const db = require('../dist/src/db');
const server = require('../dist/src/server');
const personaMemory = require('@konoha/domain').personaMemory;
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { buildFromText, buildFromSource } = require('../dist/src/mcp/build_spec');
const {
  FRAMER_MARKETPLACE_URL,
  discoverFramerMarketplaceComponents,
  performFramerComponentREA,
  adaptFramerComponentToFramework
} = require('../dist/src/workflow/chunin-intel/framer_marketplace_rea');
const { buildFrontendMaintenanceSkillMarkdown } = require('../dist/src/workflow/jonin-builder/project_skill_generator');

async function run() {
  console.log('Running test_taste_skill_jonin tests...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taste_skill_'));
  const dbPath = path.join(tmpDir, 'test_skills.db');
  const projectDir = path.join(tmpDir, 'frontend_repo');
  fs.mkdirSync(projectDir, { recursive: true });

  const prevDbPath = db.DB_PATH;
  const prevServerDb = server.DB_PATH;
  const prevPersonaDb = personaMemory.DB_PATH;
  const prevWorkspace = server.WORKSPACE_ROOT;

  try {
    db.DB_PATH = dbPath;
    server.DB_PATH = dbPath;
    server.WORKSPACE_ROOT = tmpDir;
    personaMemory.DB_PATH = dbPath;

    const conn = db.getConnection(dbPath);
    conn.prepare(`
      CREATE TABLE IF NOT EXISTS agents (
        name TEXT PRIMARY KEY,
        title TEXT,
        purpose TEXT,
        skills TEXT,
        constraints_text TEXT,
        instructions TEXT,
        model_tier TEXT
      )
    `).run();

    conn.prepare(`
      CREATE TABLE IF NOT EXISTS skills (
        name TEXT PRIMARY KEY,
        skill_name TEXT,
        description TEXT,
        content TEXT,
        type TEXT
      )
    `).run();

    conn.prepare(`
      INSERT OR REPLACE INTO agents (name, title, purpose, skills, constraints_text, instructions, model_tier)
      VALUES ('jonin', 'Jonin UI Master', 'Frontend implementation', '[]', 'Light mode only', 'Build clean UI', 'Pro')
    `).run();

    for (const s of [
      'jonin-skill/taste-skill-frontend-expert',
      'jonin-skill/nextjs-code-expert',
      'jonin-skill/svelte-code-expert',
      'jonin-skill/nuxt-code-expert',
      'jonin-skill/angular-code-expert',
      'jonin-skill/build-directives-manifest',
      'jonin-skill/tailwind-design-system',
      'jonin-skill/source-fidelity-directives'
    ]) {
      conn.prepare("INSERT OR REPLACE INTO skills (name, skill_name, description, content, type) VALUES (?, ?, ?, ?, 'reference')")
        .run(s, s, s, `# Content for ${s}`);
    }
    conn.close();

    fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({
      name: 'luxury-ecommerce',
      dependencies: {
        next: '16.0.0',
        tailwindcss: '^4.0.0'
      }
    }, null, 2));

    // Directives presence
    const res1 = JSON.parse(server.runMcpAgent('jonin', 'Scaffold a high-converting hero section', null, null, null, null, projectDir));
    const instr1 = res1.instructions;
    assert.ok(instr1.includes('Design Brief & Anti-Template Directives'));
    assert.ok(instr1.includes('design brief'));
    assert.ok(instr1.includes('Anti-Template Gate'));
    assert.ok(instr1.toLowerCase().includes('zero emojis'));
    assert.ok(instr1.includes('4-gradient color system'));
    assert.ok(instr1.includes('full glassmorphism'));
    console.log('✓ Directives presence passed');

    // Custom taste dials
    server.SESSION_TURNS.clear();
    const res2 = JSON.parse(server.runMcpAgent('jonin', 'Build custom editorial portfolio grid', null, null, null, { design_variance: 10, motion_intensity: 9, visual_density: 4 }, projectDir));
    const instr2 = res2.instructions;
    assert.ok(instr2.includes('DESIGN_VARIANCE=10/10'));
    assert.ok(instr2.includes('MOTION_INTENSITY=9/10'));
    assert.ok(instr2.includes('VISUAL_DENSITY=4/10'));
    console.log('✓ Custom taste dials passed');

    // build_from_text all frameworks
    const frameworks = ['nextjs', 'sveltekit', 'nuxt', 'angular'];
    for (const fw of frameworks) {
      const res = JSON.parse(server.buildFromText(`luxury-showcase-${fw}`, `A luxury showcase in ${fw}`, fw));
      assert.strictEqual(res.status, 'success');
      assert.ok(res.required_skills.includes('jonin-skill/taste-skill-frontend-expert'));
      const directivesStr = res.directives.join(' ');
      assert.ok(directivesStr.includes('Taste-Skill'));
      assert.ok(directivesStr.includes('reduced-motion'));
      assert.ok(directivesStr.includes('framework-native'));
      assert.ok(res.design_brief && Array.isArray(res.directives));
      assert.ok(!res.directives.join(' ').includes('50-item production catalog'));
      assert.ok(res.taste_skill_audits.includes('em_dash'));
    }
    console.log('✓ build_from_text all frameworks passed');

    // build_from_source all frameworks
    const sourceDir = path.join(tmpDir, 'mockups');
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, 'design.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>');

    for (const fw of frameworks) {
      const res = JSON.parse(server.buildFromSource(`luxury-source-${fw}`, sourceDir, fw));
      assert.strictEqual(res.status, 'success');
      assert.ok(res.required_skills.includes('jonin-skill/taste-skill-frontend-expert'));
    }
    console.log('✓ build_from_source all frameworks passed');

    // Invalid dials rejected
    const resInvalid = JSON.parse(server.buildFromText('invalid-dials', 'Test invalid dials', 'nextjs', null, { design_variance: 99 }));
    assert.ok(resInvalid.error);
    console.log('✓ Invalid dials rejected passed');

    // Three Jonin creation modes: build_from_text, build_from_image, build_from_source
    const textSpec = JSON.parse(buildFromText('nebula-studio', 'Immersive 3D motion-art AI platform', 'nextjs'));
    assert.strictEqual(textSpec.creation_mode, 'build_from_text');
    assert.strictEqual(textSpec.online_reference_research_required, true);
    assert.ok(Array.isArray(textSpec.creation_modes_supported) && textSpec.creation_modes_supported.length === 3);

    const tmpScratchBase = path.join(os.homedir(), '.konoha', 'tmp');
    fs.mkdirSync(tmpScratchBase, { recursive: true });
    const tmpImgDir = fs.mkdtempSync(path.join(tmpScratchBase, 'konoha_img_mode_'));
    const tmpSrcDir = fs.mkdtempSync(path.join(tmpScratchBase, 'konoha_src_mode_'));
    try {
      const pngBuf = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
      fs.writeFileSync(path.join(tmpImgDir, 'hero_mockup.png'), pngBuf);
      const imgSpec = JSON.parse(buildFromSource('nebula-image', tmpImgDir, 'svelte'));
      assert.strictEqual(imgSpec.creation_mode, 'build_from_image');

      fs.writeFileSync(path.join(tmpSrcDir, 'index.html'), '<!doctype html><html><body><h1>Source Site</h1></body></html>', 'utf8');
      const srcSpec = JSON.parse(buildFromSource('nebula-source', tmpSrcDir, 'nextjs'));
      assert.strictEqual(srcSpec.creation_mode, 'build_from_source');
    } finally {
      rmSyncWithRetry(tmpImgDir, { recursive: true, force: true });
      rmSyncWithRetry(tmpSrcDir, { recursive: true, force: true });
    }
    console.log('✓ Jonin 3 creation modes (text, image, source) passed');

    // Framer Marketplace Chunin REA & Jonin 4-framework adaptation
    const framerTextSpec = JSON.parse(buildFromText('framer-saas', 'Production analytics platform', 'nextjs'));
    assert.strictEqual(framerTextSpec.component_discovery_source, FRAMER_MARKETPLACE_URL);
    assert.strictEqual(framerTextSpec.chunin_playwright_rea_required, true);
    assert.strictEqual(framerTextSpec.design_brief.fields.length, 9);
    assert.strictEqual(framerTextSpec.framer_licensing_boundaries.no_iframe_injection, true);
    assert.strictEqual(framerTextSpec.framer_licensing_boundaries.no_protected_source_extraction, true);

    const discoveryRes = discoverFramerMarketplaceComponents({ domainHints: ['admin_operations'] });
    const candidates = discoveryRes.components || discoveryRes;
    assert.ok(candidates.length > 0, 'Domain hints must produce research candidates');
    assert.ok(candidates.every((c) => c.suitability_score === null), 'Candidates must never carry fabricated scores');

    const reaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_framer_rea_'));
    try {
      const reaReport = await performFramerComponentREA({
        domainHints: ['admin_operations'],
        targetFramework: 'nextjs',
        taskDir: reaDir,
        runPlaywrightProbe: true
      });
      assert.strictEqual(reaReport.discovery_source, FRAMER_MARKETPLACE_URL);
      assert.strictEqual(reaReport.free_and_paid_evaluated, false, 'Unknown tiers must not be reported as evaluated');
      for (const comp of reaReport.components) {
        assert.strictEqual(comp.licensing_boundary.protected_source_extracted, false);
        assert.strictEqual(comp.licensing_boundary.iframe_injected, false);
        assert.strictEqual(comp.observations.responsive_viewports, null);
        assert.strictEqual(comp.preview_evaluated, false);
      }

      const researchTarget = reaReport.components[0];
      for (const fw of ['nextjs', 'nuxt', 'svelte', 'angular']) {
        const adapted = adaptFramerComponentToFramework(researchTarget, fw);
        assert.ok(!adapted.code.includes('<iframe'), `Adapted ${fw} code must never use iframe injection`);
        assert.ok(adapted.provenance_markdown.includes(FRAMER_MARKETPLACE_URL), 'Provenance must reference Framer Marketplace');
      }

      const skillMd = buildFrontendMaintenanceSkillMarkdown({
        slug: 'framer-production',
        framework: 'nextjs',
        archetype: 'dashboard',
        componentProvenance: reaReport.components.map((c) => ({
          component_name: c.component_name,
          marketplace_url: c.marketplace_url,
          pricing_tier: c.pricing.tier,
          licensing_mode: c.licensing_boundary.implementation_strategy,
          target_framework: 'nextjs'
        }))
      });
      assert.ok(skillMd.includes('## Framer Marketplace Component Provenance (Chunin REA -> Jonin Native)'), 'Project maintenance skill must record component provenance');
    } finally {
      rmSyncWithRetry(reaDir, { recursive: true, force: true });
    }
    console.log('✓ Framer Marketplace discovery, Chunin REA & Jonin 4-framework adaptation passed');

    // O4: Content-hash UI audit cache (mtime & dir-path independent, 1-byte invalidation)
    {
      const monitor = require('../dist/src/workflow/jonin-builder/live_browser_monitor');
      const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_o4_a_'));
      const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_o4_b_'));
      const writeFixture = (dir: string, variantByte: string) => {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'index.html'), [
          '<!doctype html>', '<html lang="en">', '<head><link rel="stylesheet" href="styles.css"></head>',
          '<body class="theme-shell">',
          `  <section class="hero-stage"><h1>Showcase ${variantByte}</h1><button data-theme-toggle>Theme</button></section>`,
          '  <div class="bento-grid"><article class="glass-card" style="background: rgba(255,255,255,0.08)">Tile</article></div>',
          '  <img src="https://picsum.photos/400/300" alt="placeholder" />',
          '</body>', '</html>'
        ].join('\n'), 'utf8');
        fs.writeFileSync(path.join(dir, 'styles.css'), [
          ':root {', '  --grad-start: #0f172a;', '  --grad-mid: #1e293b;',
          '  --grad-end: #020617;', '  --grad-accent: #38bdf8;', '}',
          '.hero-stage { background: linear-gradient(135deg, var(--grad-start), var(--grad-end)); backdrop-filter: blur(12px); }'
        ].join('\n'), 'utf8');
      };

      try {
        const uniqueTag = `${Date.now()}_${process.pid}`;
        writeFixture(dirA, `A_${uniqueTag}`);
        writeFixture(dirB, `A_${uniqueTag}`);

        const first = monitor.auditProjectUiDirectory(dirA, ['index.html', 'styles.css'], { surface: 'marketing' });
        assert.strictEqual(first.cache_hit, false);
        assert.ok(typeof first.content_hash === 'string' && first.content_hash.length === 64);
        assert.strictEqual(first.passed, false);
        assert.ok(Array.isArray(first.rejections) && first.rejections.length > 0);

        const futureTime = new Date(Date.now() + 60_000);
        fs.utimesSync(path.join(dirA, 'index.html'), futureTime, futureTime);
        const second = monitor.auditProjectUiDirectory(dirA, ['index.html', 'styles.css'], { surface: 'marketing' });
        assert.strictEqual(second.cache_hit, true);
        assert.strictEqual(second.content_hash, first.content_hash);

        const crossDir = monitor.auditProjectUiDirectory(dirB, ['index.html', 'styles.css'], { surface: 'marketing' });
        assert.strictEqual(crossDir.cache_hit, true);
        assert.strictEqual(crossDir.content_hash, first.content_hash);

        const statBefore = fs.statSync(path.join(dirA, 'index.html'));
        const mutated = fs.readFileSync(path.join(dirA, 'index.html'), 'utf8').replace(`Showcase A_${uniqueTag}`, `Showcase B_${uniqueTag}`);
        fs.writeFileSync(path.join(dirA, 'index.html'), mutated, 'utf8');
        fs.utimesSync(path.join(dirA, 'index.html'), statBefore.atime, statBefore.mtime);

        const invalidated = monitor.auditProjectUiDirectory(dirA, ['index.html', 'styles.css'], { surface: 'marketing' });
        assert.strictEqual(invalidated.cache_hit, false);
        assert.notStrictEqual(invalidated.content_hash, first.content_hash);

        const inlineHtml = `<div data-run="${uniqueTag}"><button>Hi</button></div>`;
        assert.strictEqual(monitor.auditModernFrontendUi(inlineHtml, '.card{color:red}').cache_hit, false);
        assert.strictEqual(monitor.auditModernFrontendUi(inlineHtml, '.card{color:red}').cache_hit, true);
        assert.strictEqual(monitor.auditModernFrontendUi(inlineHtml, '.card{color:tan}').cache_hit, false);
        console.log('✓ O4 content-hash UI audit cache verified (mtime/dir-independent, 1-byte invalidation)');
      } finally {
        rmSyncWithRetry(dirA, { recursive: true, force: true });
        rmSyncWithRetry(dirB, { recursive: true, force: true });
      }
    }

    console.log('\nAll test_taste_skill_jonin passed cleanly!');
  } finally {
    db.DB_PATH = prevDbPath;
    server.DB_PATH = prevServerDb;
    server.WORKSPACE_ROOT = prevWorkspace;
    personaMemory.DB_PATH = prevPersonaDb;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
