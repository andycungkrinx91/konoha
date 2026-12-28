#!/usr/bin/env node
'use strict';

/**
 * tests/test_all_assets_webp.js
 *
 * Verifies that:
 * 1. All 36 canonical animation assets in `assets/` exist in native Animated WebP (.webp) format
 *    (16 of them are projections of drawio pages, 6 are Tokubetsu-template renders of the
 *    remaining tabs, 1 is the Tokubetsu-Jonin-only Anbu workflow, 13 are client demos;
 *    see docs/diagrams/README.md).
 * 2. Zero legacy .gif files remain in `assets/`.
 * 3. Every .webp file passes `validateAnimatedWebP` binary structural verification.
 * 4. Active Markdown files (README.md, docs) contain ZERO broken .gif image embeds.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { validateAnimatedWebP } = require('../dist/src/workflow/tokubetsu-scribe/document_engine');

console.log('Running test_all_assets_webp.js...\n');

const ROOT_DIR = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');

// Expected 36 canonical animation assets (13 demos + 22 drawio tabs + 1 tokubetsu workflow)
const EXPECTED_WEBP_ASSETS = [
  'demo-agy.webp',
  'demo-claude.webp',
  'demo-codex.webp',
  'demo-commandcode.webp',
  'demo-cursor.webp',
  'demo-opencode.webp',
  'demo-pi.webp',
  'demo-skill-embed.webp',
  'demo-skills.webp',
  'demo-web.webp',
  'demo.webp',
  'konoha-akatsuki-flow.webp',
  'konoha-anbu-flow.webp',
  'konoha-jonin-flow.webp',
  'konoha-kage-gate.webp',
  'konoha-langgraph-flow.webp',
  'konoha-orchestration-flow.webp',
  'konoha-qa-flow.webp',
  'konoha-telegram-flow.webp',
  'konoha-web-ingress-flow.webp',
  'konoha-yamanaka-3d-flow.webp',
  'konoha-flow-01-system-architecture.webp',
  'konoha-flow-02-runtime-query-lifecycle.webp',
  'konoha-flow-03-mcp-tool-and-skill-routing.webp',
  'konoha-flow-04-llm-bridge-gateway.webp',
  'konoha-flow-05-search-fallback-chain.webp',
  'konoha-flow-06-skill-registry-installation.webp',
  'konoha-flow-07-token-footprint-comparison.webp',
  'konoha-flow-10-persistent-project-context-auto-compaction.webp',
  'konoha-flow-12-cli-upgrade-progress-engine.webp',
  'konoha-flow-15-inbound-prompt-queue-worker-pipeline.webp',
  'konoha-flow-19-guardrail-denial-human-in-the-loop-resolution.webp',
  'konoha-flow-20-credential-vault.webp',
  'konoha-flow-21-blue-team-workflow.webp',
  'demo-omp.webp',
  'testing.webp'
];

// Every drawio tab renders on the same canvas: 1250x850 page at scale 0.96 -> 1200x816 CSS,
// exported at deviceScaleFactor 2. A file that drifts from this size was not produced by
// scripts/generate_drawio_flow_webp.ts.
const DRAWIO_CANVAS = { width: 2400, height: 1632 };

// Tokubetsu-Jonin workflows come from scripts/generate_tokubetsu_flow_webp.ts, which renders
// 1200x675 (orchestration) and 1200x760 (the other 6) CSS canvases at deviceScaleFactor 2.
// The sizes live in scripts/lib/asset_ownership.ts, which is also what stops the stale
// premium generator from overwriting these files at its own canvas.
const { TOKUBETSU_OWNED } = require('../scripts/lib/asset_ownership.ts');
const TOKUBETSU_ONLY_ASSETS = new Set(Object.keys(TOKUBETSU_OWNED).map((name) => `${name}.webp`));

console.log('1. Checking that all 36 Animated WebP assets exist and legacy GIFs are removed...');
const actualGifs = fs.readdirSync(ASSETS_DIR).filter(f => f.endsWith('.gif'));
assert.strictEqual(actualGifs.length, 0, `Expected 0 .gif files in assets/, found: ${actualGifs.join(', ')}`);
console.log('  ✓ 0 legacy .gif files found in assets/');

for (const webpName of EXPECTED_WEBP_ASSETS) {
  const filePath = path.join(ASSETS_DIR, webpName);
  assert.ok(fs.existsSync(filePath), `Expected asset does not exist: assets/${webpName}`);
}
console.log(`  ✓ All ${EXPECTED_WEBP_ASSETS.length} expected .webp assets exist in assets/`);

// Binary structural verification of every WebP asset
console.log('\n2. Verifying pure Node.js binary structure via validateAnimatedWebP...');
for (const webpName of EXPECTED_WEBP_ASSETS) {
  const filePath = path.join(ASSETS_DIR, webpName);
  const val = validateAnimatedWebP(filePath);

  assert.strictEqual(val.valid, true, `Asset ${webpName} must be a valid WebP bitstream`);
  assert.strictEqual(val.isAnimated, true, `Asset ${webpName} must have the animation flag set`);
  assert.ok(val.frameCount > 0, `Asset ${webpName} must have at least 1 frame, found ${val.frameCount}`);
  assert.ok(val.canvasWidth > 0 && val.canvasHeight > 0, `Asset ${webpName} must have non-zero dimensions`);
  assert.strictEqual(val.loopCount, 0, `Asset ${webpName} must loop infinitely (loopCount 0)`);
  if (TOKUBETSU_ONLY_ASSETS.has(webpName)) {
    const expectedCanvas = TOKUBETSU_OWNED[webpName.replace(/\.webp$/, '')];
    assert.strictEqual(val.canvasWidth, expectedCanvas.width, `Asset ${webpName} must keep the tokubetsu canvas width`);
    assert.strictEqual(val.canvasHeight, expectedCanvas.height, `Asset ${webpName} must keep the tokubetsu canvas height`);
    assert.ok(val.frameCount > 1, `Asset ${webpName} must animate (>1 frame), found ${val.frameCount}`);
  } else if (webpName.startsWith('konoha-')) {
    assert.strictEqual(val.canvasWidth, DRAWIO_CANVAS.width, `Asset ${webpName} must keep the drawio canvas width`);
    assert.strictEqual(val.canvasHeight, DRAWIO_CANVAS.height, `Asset ${webpName} must keep the drawio canvas height`);
    assert.ok(val.frameCount > 1, `Asset ${webpName} must animate (>1 frame), found ${val.frameCount}`);
  }
  console.log(`  ✓ assets/${webpName} (${val.canvasWidth}x${val.canvasHeight}, ${val.frameCount} frames, ${val.totalDurationMs}ms, loop: ${val.loopCount})`);
}

// Scan active Markdown files for broken .gif embeds
console.log('\n3. Scanning active Markdown files for broken .gif image embeds...');

function walkMarkdown(dir: string): string[] {
  let files: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'SecurityCompliance') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      files = files.concat(walkMarkdown(full));
    } else if (ent.isFile() && ent.name.endsWith('.md')) {
      files.push(full);
    }
  }
  return files;
}

const mdFiles = [path.join(ROOT_DIR, 'README.md')].concat(walkMarkdown(path.join(ROOT_DIR, 'docs')));
const brokenEmbeds: Array<{ file: string; line: number; text: string }> = [];

for (const f of mdFiles) {
  const relPath = path.relative(ROOT_DIR, f);
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, idx) => {
    // Check for image tags embedding assets/*.gif
    if (/(?:<img[^>]+src=["'][^"']*assets\/[^"']+\.gif|<summary>[^<]*\.gif<\/code>|!\[[^\]]*\]\([^)]*assets\/[^)]+\.gif\))/i.test(line)) {
      brokenEmbeds.push({ file: relPath, line: idx + 1, text: line.trim() });
    }
  });
}

assert.strictEqual(
  brokenEmbeds.length,
  0,
  `Found broken .gif embeds in active markdown files:\n${brokenEmbeds.map(b => `  ${b.file}:${b.line} -> ${b.text}`).join('\n')}`
);
console.log(`  ✓ Verified ${mdFiles.length} active markdown files with ZERO broken .gif embeds!`);

console.log('\n====================================================');
console.log('✓ All 36 Animated WebP assets and Markdown embeds verified cleanly!');
console.log('====================================================');
