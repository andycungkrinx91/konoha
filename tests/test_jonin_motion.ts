#!/usr/bin/env node
'use strict';

/**
 * tests/test_jonin_motion.ts
 *
 * Merged Jonin Motion & 3D Acceptance Suite:
 * 1. Cross-framework Motion reference resolution (`motion-nextjs`, `motion-nuxt`,
 *    `motion-svelte`, `motion-angular`), brief-driven directives, and skill line caps.
 * 2. Chunin Playwright REA, Jonin 3D skill handoff, 25 KB buildFromText budget,
 *    Chromium 10-point Motion + 3D benchmark across all 4 frameworks, and adversarial
 *    static UI/motion guard verification.
 */

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const { buildFromText } = require('../dist/src/mcp/build_spec');
const {
  performFramerComponentREA,
  adaptFramerComponentToFramework
} = require('../dist/src/workflow/chunin-intel/framer_marketplace_rea');
const {
  verifyInteractiveExperienceWithPlaywright
} = require('../dist/src/workflow/jonin-builder/live_browser_monitor');

const FRAMEWORKS = [
  {
    id: 'nextjs',
    label: 'Next.js 16 + React 19',
    expectedMotionLib: 'motion/react',
    expected3dLib: '@react-three/fiber',
    sourceSnippet: `'use client';
import { motion, AnimatePresence, LayoutGroup, useSpring, useScroll, useTransform, useReducedMotion } from 'motion/react';
import { Canvas } from '@react-three/fiber';
import * as THREE from 'three';
import gsap from 'gsap';`
  },
  {
    id: 'nuxt',
    label: 'Nuxt 4 + Vue 3.5',
    expectedMotionLib: 'motion-v',
    expected3dLib: '@tresjs/core',
    sourceSnippet: `<script setup lang="ts">
import { Motion, AnimatePresence, useSpring, useScroll } from 'motion-v';
import { animate, inView, scroll, stagger, spring } from 'motion';
import { TresCanvas } from '@tresjs/core';
import * as THREE from 'three';
</script>`
  },
  {
    id: 'sveltekit',
    label: 'SvelteKit 2 + Svelte 5 (Runes)',
    expectedMotionLib: 'svelte/motion',
    expected3dLib: '@threlte/core',
    sourceSnippet: `<script lang="ts">
import { Spring, Tween } from 'svelte/motion';
import { flip } from 'svelte/animate';
import { animate, inView, scroll, stagger, spring } from 'motion';
import { Canvas, T } from '@threlte/core';
import * as THREE from 'three';
</script>`
  },
  {
    id: 'angular',
    label: 'Angular 19/20+ Standalone & Signals',
    expectedMotionLib: 'motion',
    expected3dLib: 'angular-three',
    sourceSnippet: `import { Component, signal, computed, afterNextRender, DestroyRef, NgZone } from '@angular/core';
import { animate, inView, scroll, stagger, spring } from 'motion';
import { NgtCanvas } from 'angular-three';
import * as THREE from 'three';
import gsap from 'gsap';`
  }
];

function buildRepresentativeFrameworkAppHtml(fw: typeof FRAMEWORKS[number]): string {
  return `<!DOCTYPE html>
<html lang="en" data-framework="${fw.id}" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="generator" content="Build by konoha" />
  <title>${fw.label} — Orbital 3D &amp; Kinetic Telemetry</title>
  <style>
    :root {
      --bg-canvas: #060913;
      --bg-surface: #0f172a;
      --text-primary: #f8fafc;
      --text-muted: #94a3b8;
      --border-subtle: rgba(56, 189, 248, 0.28);
      --accent-primary: #38bdf8;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg-canvas); color: var(--text-primary); overflow-x: hidden; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 16px 24px; border-bottom: 1px solid var(--border-subtle); }
    .hero-stage { min-height: 100dvh; display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 24px; align-items: center; padding: 32px 24px; max-width: 1280px; margin: 0 auto; }
    .spring-card { border: 1px solid var(--border-subtle); background: var(--bg-surface); border-radius: 16px; padding: 24px; cursor: pointer; will-change: transform, opacity; transition: border-color 200ms ease; }
    .canvas-shell { width: 100%; height: 360px; border-radius: 16px; border: 1px solid var(--border-subtle); overflow: hidden; background: radial-gradient(circle at 50% 40%, rgba(56, 189, 248, 0.2), rgba(6, 9, 19, 0.96)); position: relative; }
    canvas[data-3d-stage="true"] { width: 100%; height: 100%; display: block; }
    .story-section { max-width: 1280px; margin: 0 auto; padding: 64px 24px; display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 20px; }
    footer { padding: 32px 24px; border-top: 1px solid var(--border-subtle); text-align: center; color: var(--text-muted); }
    @media (prefers-reduced-motion: reduce) {
      .spring-card, [data-page-transition] { transition: none !important; transform: none !important; }
    }
  </style>
</head>
<body>
  <header>
    <strong>AstraFable // ${fw.id.toUpperCase()}</strong>
    <nav aria-label="Primary route transitions">
      <button id="route-toggle" type="button" data-page-transition="ready">Switch Route View</button>
    </nav>
  </header>

  <main data-page-transition="active" data-choreography="staggerChildren:70ms">
    <section class="hero-stage" data-scroll-story="hero">
      <div
        id="gesture-card"
        class="spring-card"
        data-gesture-surface="true"
        data-spring-physics="stiffness:280,damping:24"
        data-layout-state="collapsed"
        tabindex="0"
      >
        <p>${fw.label}</p>
        <h1>Autonomous Spatial &amp; Kinetic Telemetry</h1>
        <p>Engine: ${fw.expectedMotionLib} + ${fw.expected3dLib}</p>
        <div id="layout-drawer" hidden>
          <p>Shared-layout FLIP &amp; AnimatePresence state expanded cleanly.</p>
        </div>
      </div>

      <div class="canvas-shell">
        <canvas
          id="orbital-canvas"
          data-3d-stage="true"
          data-camera-rig="perspective-orbital"
          data-shader-material="custom-glsl-fresnel"
          data-lighting="directional-key-point-rim"
          data-particles="320"
          width="640"
          height="360"
        ></canvas>
      </div>
    </section>

    <section class="story-section" data-scroll-story="chapters">
      <article class="spring-card" data-choreography-item="1">
        <h2>Spring Physics &amp; Gestures</h2>
        <p>Real-time pointer tilt, press rebound, and drag constraints.</p>
      </article>
      <article class="spring-card" data-choreography-item="2">
        <h2>Scroll-Driven 3D Camera</h2>
        <p>Scroll progress interpolates camera dolly and shader wave frequency.</p>
      </article>
      <article class="spring-card" data-choreography-item="3">
        <h2>Layout &amp; Route Choreography</h2>
        <p>Enter/exit transitions with deterministic GPU resource cleanup.</p>
      </article>
    </section>
  </main>

  <footer>
    <span>Build by konoha</span>
  </footer>

  <script>
    (function () {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      document.body.setAttribute('data-reduced-motion', String(reduced));

      const card = document.getElementById('gesture-card');
      const drawer = document.getElementById('layout-drawer');
      const routeBtn = document.getElementById('route-toggle');
      const mainEl = document.querySelector('main');
      const canvas = document.getElementById('orbital-canvas');

      let targetRx = 0, targetRy = 0, targetScale = 1;
      let curRx = 0, curRy = 0, curScale = 1;
      let velRx = 0, velRy = 0, velScale = 0;

      card.addEventListener('pointermove', (e) => {
        if (reduced) return;
        const r = card.getBoundingClientRect();
        const nx = (e.clientX - r.left) / (r.width || 1) - 0.5;
        const ny = (e.clientY - r.top) / (r.height || 1) - 0.5;
        targetRx = -ny * 10;
        targetRy = nx * 10;
        targetScale = 1.015;
        card.setAttribute('data-gesture-active', 'true');
      });

      card.addEventListener('pointerleave', () => {
        targetRx = 0;
        targetRy = 0;
        targetScale = 1;
      });

      card.addEventListener('click', () => {
        const expanded = card.getAttribute('data-layout-state') === 'expanded';
        card.setAttribute('data-layout-state', expanded ? 'collapsed' : 'expanded');
        drawer.hidden = expanded;
      });

      routeBtn.addEventListener('click', () => {
        const nextState = mainEl.getAttribute('data-page-transition') === 'transitioned' ? 'active' : 'transitioned';
        mainEl.setAttribute('data-page-transition', nextState);
      });

      window.addEventListener('scroll', () => {
        const scrollRatio = Math.min(1, window.scrollY / 300);
        document.body.setAttribute('data-scroll-progress', scrollRatio.toFixed(2));
        canvas.setAttribute('data-camera-z', (4.2 - scrollRatio * 0.8).toFixed(2));
      }, { passive: true });

      let pointerX = 0, pointerY = 0;
      canvas.addEventListener('pointermove', (e) => {
        const r = canvas.getBoundingClientRect();
        pointerX = ((e.clientX - r.left) / (r.width || 1) - 0.5) * 2;
        pointerY = -(((e.clientY - r.top) / (r.height || 1) - 0.5) * 2);
        canvas.setAttribute('data-pointer-active', 'true');
        canvas.setAttribute('data-pointer-coords', pointerX.toFixed(2) + ',' + pointerY.toFixed(2));
      });

      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      const ctx2d = !gl ? canvas.getContext('2d') : null;
      let frameCount = 0;

      function stepFrame(ts) {
        frameCount++;
        if (!reduced) {
          const dt = 0.016;
          const stiffness = 280, damping = 24;
          velRx += ((targetRx - curRx) * stiffness - velRx * damping) * dt;
          velRy += ((targetRy - curRy) * stiffness - velRy * damping) * dt;
          velScale += ((targetScale - curScale) * stiffness - velScale * damping) * dt;
          curRx += velRx * dt;
          curRy += velRy * dt;
          curScale += velScale * dt;
          card.style.transform = 'perspective(1200px) rotateX(' + curRx.toFixed(2) + 'deg) rotateY(' + curRy.toFixed(2) + 'deg) scale(' + curScale.toFixed(3) + ')';
        }

        if (gl) {
          gl.viewport(0, 0, canvas.width, canvas.height);
          const pulse = 0.12 + 0.06 * Math.sin(ts * 0.002 + pointerX);
          gl.clearColor(0.03, pulse, 0.24, 1.0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        } else if (ctx2d) {
          const cs = getComputedStyle(document.documentElement);
          ctx2d.fillStyle = cs.getPropertyValue('--bg-canvas').trim() || 'Canvas';
          ctx2d.fillRect(0, 0, canvas.width, canvas.height);
          ctx2d.fillStyle = cs.getPropertyValue('--accent-primary').trim() || 'Highlight';
          ctx2d.beginPath();
          ctx2d.arc(320 + pointerX * 60, 180 - pointerY * 40, 48, 0, Math.PI * 2);
          ctx2d.fill();
        }
        canvas.setAttribute('data-rendered-frames', String(frameCount));
        if (!reduced && frameCount < 15) {
          requestAnimationFrame(stepFrame);
        }
      }
      requestAnimationFrame(stepFrame);
    })();
  </script>
</body>
</html>`;
}

function startTempServer(html: string): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r()))
      });
    });
  });
}

function runMotionSkillsChecks(): void {
  const skillTargets = [
    { input: 'nextjs', canonical: 'nextjs', expectedMotionSkill: 'jonin-skill/motion-nextjs' },
    { input: 'nuxt', canonical: 'nuxt', expectedMotionSkill: 'jonin-skill/motion-nuxt' },
    { input: 'svelte', canonical: 'sveltekit', expectedMotionSkill: 'jonin-skill/motion-svelte' },
    { input: 'angular', canonical: 'angular', expectedMotionSkill: 'jonin-skill/motion-angular' }
  ];

  for (const fw of skillTargets) {
    const rawRes = buildFromText(
      `test-${fw.canonical}-site`,
      'Create an interactive AI developer platform landing page with kinetic typography and storytelling.',
      fw.input
    );
    const spec = typeof rawRes === 'string' ? JSON.parse(rawRes) : rawRes;

    assert.strictEqual(spec.status, 'success', `buildFromText should succeed for ${fw.input}`);
    assert.strictEqual(spec.framework, fw.canonical, `Canonical framework should be ${fw.canonical}`);
    assert.ok(spec.required_skills.includes(fw.expectedMotionSkill), `Required skills for ${fw.canonical} must include ${fw.expectedMotionSkill}`);
    assert.ok(spec.required_skills.includes('jonin-skill/framer-motion-animator'), 'Required skills must include jonin-skill/framer-motion-animator');
    assert.ok(spec.required_skills.includes('jonin-skill/svg-animation-motion-expert'), 'Required skills must include jonin-skill/svg-animation-motion-expert');

    const directivesText = (spec.directives || []).join('\n');
    assert.ok(directivesText.includes('Anti-Template'), 'Directives must teach the Anti-Template Gate');
    assert.ok(directivesText.includes('Build by konoha'), 'Directives must include Build by konoha signature requirement');
    assert.ok(!directivesText.includes('minimum of 4 high-definition slides, 5000ms autoplay'), 'Directives must NOT force rigid 4-slide 5000ms carousels on every site');
  }

  const refsDir = path.resolve(__dirname, '..', 'src', 'templates', 'skills', 'jonin-skill', 'references');
  for (const file of ['framer-motion-animator.md', 'motion-nextjs.md', 'motion-nuxt.md', 'motion-svelte.md', 'motion-angular.md']) {
    const fullPath = path.join(refsDir, file);
    assert.ok(fs.existsSync(fullPath), `${file} must exist in src/templates/skills/jonin-skill/references`);
    const content = fs.readFileSync(fullPath, 'utf8');
    const lines = content.split('\n').length;
    assert.ok(lines > 30 && lines <= 700, `${file} must have comprehensive content and be <= 700 lines (got ${lines})`);
    if (file.startsWith('motion-')) {
      assert.ok(!content.includes('bg-[var(--bg-surface)]'), `${file}: must use full glass --bg-glass instead of opaque bg-[var(--bg-surface)]`);
      assert.ok(content.includes('--bg-glass') && content.includes('var(--grad-'), `${file}: must demonstrate --bg-glass and --grad-* tokens`);
      assert.ok(content.includes('3400') && content.includes('perspective'), `${file}: must align carousel timing 3400ms and 3D perspective`);
    }
  }
  console.log('✓ Jonin motion skill resolution & reference bounds verified');
}

async function runMotion3dBenchmarkChecks(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_jonin_benchmark_'));
  try {
    for (const fw of FRAMEWORKS) {
      console.log(`=== Auditing & Benchmarking ${fw.label} (${fw.id}) ===`);

      const rea = await performFramerComponentREA({
        domainHints: ['admin_operations'],
        targetFramework: fw.id,
        taskDir: path.join(tmpRoot, `rea-${fw.id}`),
        runPlaywrightProbe: true
      });
      assert.strictEqual(rea.status, 'completed');
      assert.strictEqual(rea.free_and_paid_evaluated, false, 'Unknown tiers must not be claimed as evaluated');
      assert.ok(rea.components.length >= 1);

      for (const comp of rea.components) {
        assert.ok(comp.marketplace_url, 'Chunin REA must include marketplace_url');
        assert.strictEqual(comp.observed, null, 'Observations stay null until a real preview URL is navigated');
        assert.strictEqual(comp.motion_architecture.primary_library, fw.expectedMotionLib);
        assert.ok(comp.three_d_rendering_approach.primary_stack.includes(fw.expected3dLib));
        assert.ok(comp.suitable_framework_implementation, 'Chunin REA must include suitable_framework_implementation');
        assert.ok(comp.dependencies_and_versions, 'Chunin REA must include dependencies_and_versions');
        assert.ok(Array.isArray(comp.compatibility_and_limitations) && comp.compatibility_and_limitations.length > 0);
        assert.strictEqual(comp.evidence_and_recommendations.playwright_live_inspected, false, 'No live inspection may be claimed without a navigated preview');
      }

      const adapted = adaptFramerComponentToFramework(rea.components[0], fw.id);
      assert.ok(adapted.code.includes(fw.expectedMotionLib) || adapted.code.includes('motion'));
      assert.strictEqual(adapted.no_iframe_used, true);
      assert.strictEqual(adapted.no_protected_source_extracted, true);

      const specRaw = buildFromText(`orbital-${fw.id}`, 'Immersive 3D spatial cloud telemetry workbench', fw.id);
      const byteSize = Buffer.byteLength(specRaw, 'utf8');
      assert.ok(byteSize < 25000, `buildFromText payload for ${fw.id} must stay < 25000 bytes (got ${byteSize} bytes)`);
      const spec = JSON.parse(specRaw);
      assert.strictEqual(spec.status, 'success');
      assert.ok(spec.chunin_rea_findings, 'buildFromText must embed chunin_rea_findings for Jonin consumption');
      assert.strictEqual(spec.chunin_rea_findings.motion_library, fw.expectedMotionLib);
      assert.ok(spec.chunin_rea_findings.three_d_stack.includes(fw.expected3dLib));
      assert.ok(spec.required_skills.includes('jonin-skill/web-3d-graphics-expert'));
      assert.ok(spec.required_skills.includes('jonin-skill/glsl-shader-expert'));

      const motionSkillBlock = spec.embedded_skill_content.find((s: { skill_name: string }) => s.skill_name.startsWith('jonin-skill/motion-'));
      assert.ok(motionSkillBlock && !motionSkillBlock.content.startsWith('---'), `Embedded motion skill for ${fw.id} must contain body content rather than raw YAML frontmatter`);

      const appHtml = buildRepresentativeFrameworkAppHtml(fw);
      const srv = await startTempServer(appHtml);
      try {
        const qa = await verifyInteractiveExperienceWithPlaywright(srv.url, {
          sourceCode: fw.sourceSnippet,
          requireMotionAnd3d: true,
          requireModernUi: false
        });
        assert.strictEqual(qa.passed, true, `Playwright Browser QA failed for ${fw.id}: ${JSON.stringify(qa.inspection.issues)}`);
        assert.strictEqual(qa.console_errors.length, 0, `Expected 0 console errors for ${fw.id}`);
        assert.strictEqual(qa.page_errors.length, 0, `Expected 0 page errors for ${fw.id}`);
        assert.strictEqual(qa.canvas_3d.present, true);
        assert.ok(qa.canvas_3d.width > 0 && qa.canvas_3d.height > 0);
        assert.strictEqual(qa.reduced_motion_verified, true);

        const caps = qa.inspection.motion_3d_audit.capabilities;
        for (const [capName, capOk] of Object.entries(caps)) {
          assert.strictEqual(capOk, true, `Benchmark capability '${capName}' failed for ${fw.id}`);
        }
        console.log(`  ✓ ${fw.label}: 10/10 Cross-Framework Benchmark capabilities verified in Chromium`);
      } finally {
        await srv.close();
      }
    }

    const {
      inspectFullMotionChoreography,
      inspectFullWidthHeroBanner,
      inspectSurfaceMotionCoverage,
      inspectFrameworkLifecycleCleanup,
      inspectTokenDrivenJsColors
    } = require(
      path.join(__dirname, '..', 'packages', 'domain', 'dist', 'workflow', 'jonin-builder', 'ui_design_guards.js')
    );
    const dummyImportTsx = `import 'motion/react';\nimport { motion, useScroll } from 'motion/react';\n/* spring stagger */\nexport default function Hero(){ return <div data-spring-physics="stiffness:280" data-choreography="stagger:60ms" data-scroll-story="hero" style={{animation:'fade 1s'}}>Flip</div>; }`;
    assert.strictEqual(inspectFullMotionChoreography(dummyImportTsx).ok, false, 'Dummy unused motion/react import + data-* + comments must fail inspectFullMotionChoreography');
    const twoOfThreeNoScroll = `import { motion, AnimatePresence } from 'motion/react';\nexport function Grid(){ return <AnimatePresence><motion.div layoutId="c" whileHover={{scale:1.03}} transition={{type:'spring',stiffness:300}}>Card</motion.div></AnimatePresence>; }`;
    assert.strictEqual(inspectFullMotionChoreography(twoOfThreeNoScroll).ok, false, '2-of-3 Motion (spring + AnimatePresence) without scroll timeline MUST fail inspectFullMotionChoreography');
    const cssCard = inspectSurfaceMotionCoverage(`.product-card:hover { transform: scale(1.07); } <article class="product-card">C</article>`);
    assert.strictEqual(cssCard.ok, false, 'CSS-only card hover transform must fail inspectSurfaceMotionCoverage');
    assert.ok(cssCard.cssOnlySurfaces.includes('cards'), 'CSS-only card hover transform must report cards in cssOnlySurfaces');
    const cssMenu = inspectSurfaceMotionCoverage(`.nav-pill { transition: transform 200ms; } <nav class="nav-pill">N</nav>`);
    assert.strictEqual(cssMenu.ok, false, 'CSS-only nav/dock transition must fail inspectSurfaceMotionCoverage');
    assert.ok(cssMenu.cssOnlySurfaces.includes('menus'), 'CSS-only nav/dock transition must report menus in cssOnlySurfaces');
    assert.strictEqual(inspectFullWidthHeroBanner('<section aria-roledescription="carousel"><img src="/photo.webp"/></section><div class="w-full">unrelated</div>').ok, false, 'Unrelated w-full outside carousel/hero CSS must fail hasFullWidthMarker');

    // Three.js / WebGL / WAAPI / RAF / GSAP allowed with lifecycle cleanup & token-driven JS colors
    const validThreeNext = `import { useEffect } from 'react';\nimport * as THREE from 'three';\nexport function Stage(){ useEffect(() => { const r = new THREE.WebGLRenderer(); const c = new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--g1').trim()); let raf = requestAnimationFrame(() => r.render(new THREE.Scene(), new THREE.PerspectiveCamera())); return () => { cancelAnimationFrame(raf); r.dispose(); }; }, []); return <canvas className="w-full" />; }`;
    assert.strictEqual(inspectFullMotionChoreography(validThreeNext, [{ relPath: 'app/Stage.tsx', content: validThreeNext, sha256: 'a' }]).ok, true, 'Three.js + RAF in Next.js must be allowed');
    assert.strictEqual(inspectFrameworkLifecycleCleanup(validThreeNext, [{ relPath: 'app/Stage.tsx', content: validThreeNext, sha256: 'a' }]).ok, true, 'Next.js useEffect + cleanup must pass');
    assert.strictEqual(inspectTokenDrivenJsColors(validThreeNext, [{ relPath: 'app/Stage.tsx', content: validThreeNext, sha256: 'a' }]).ok, true, 'getComputedStyle token color must pass');

    const badThreeNoCleanup = `import * as THREE from 'three';\nexport function Stage(){ const r = new THREE.WebGLRenderer(); requestAnimationFrame(() => {}); return <canvas />; }`;
    assert.strictEqual(inspectFrameworkLifecycleCleanup(badThreeNoCleanup, [{ relPath: 'app/Stage.tsx', content: badThreeNoCleanup, sha256: 'b' }]).ok, false, 'Missing useEffect cleanup must fail');
    const badHardcodedJsColor = `import * as THREE from 'three';\nconst c = new THREE.Color('#e8c6a6');`;
    assert.strictEqual(inspectTokenDrivenJsColors(badHardcodedJsColor, [{ relPath: 'app/Stage.tsx', content: badHardcodedJsColor, sha256: 'c' }]).ok, false, 'Hardcoded hex in THREE.Color must fail');
    assert.strictEqual(inspectTokenDrivenJsColors(`ctx.fillStyle = '#e8c6a6';`, [{ relPath: 'app/Stage.tsx', content: `ctx.fillStyle = '#e8c6a6';`, sha256: 'd' }]).ok, false, 'Hardcoded hex in canvas fillStyle must fail');
    assert.strictEqual(inspectTokenDrivenJsColors(`el.animate([{ backgroundColor: '#e8c6a6' }], 300);`, [{ relPath: 'app/Stage.tsx', content: `el.animate([{ backgroundColor: '#e8c6a6' }], 300);`, sha256: 'e' }]).ok, false, 'Hardcoded hex in WAAPI animate must fail');
    console.log('  ✓ Adversarial static guard spoofs, Three.js allowed, lifecycle cleanup & token-driven JS color regressions verified');
  } finally {
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  console.log('Running test_jonin_motion.ts...');
  runMotionSkillsChecks();
  await runMotion3dBenchmarkChecks();
  console.log('PASS test_jonin_motion');
}

main().catch((err) => {
  console.error('\n✖ TEST FAILURE:', err);
  process.exit(1);
});
