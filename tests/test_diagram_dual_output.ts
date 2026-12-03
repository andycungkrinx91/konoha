#!/usr/bin/env node
'use strict';

/**
 * tests/test_diagram_dual_output.js — `diagram_export` writes the Mermaid source,
 * the SVG and the animated WebP from one call, and reports a failure instead of
 * pretending an unwritable destination worked.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  diagramExport,
  diagramCreate,
  validateAnimatedWebP
} = require('../dist/src/workflow/tokubetsu-scribe/document_engine');
const { ensureChromiumOrSkip, isMissingChromiumError, handleMissingChromium } = require('./helpers/playwright_preflight.ts');

const MODEL = {
  title: 'Dual Output',
  orientation: 'horizontal',
  nodes: [
    { id: 'client', label: 'Client', type: 'terminal' },
    { id: 'gateway', label: 'Gateway' },
    { id: 'db', label: 'Database', type: 'database' }
  ],
  edges: [
    { from: 'client', to: 'gateway', label: 'HTTPS' },
    { from: 'gateway', to: 'db', label: 'SQL' }
  ],
  groups: [{ id: 'core', label: 'Core Services', nodes: ['gateway', 'db'] }]
};

async function run() {
  console.log('Running test_diagram_dual_output tests...');
  if (!(await ensureChromiumOrSkip(__filename))) {
    return;
  }
  const workDir = path.join(os.tmpdir(), `konoha_dual_${Date.now()}`);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    const svgPath = path.join(workDir, 'dual.svg');
    const res = await diagramExport({ ...MODEL, output_path: svgPath, duration_sec: 2.4, fps: 10 });

    if (res.success !== true && isMissingChromiumError(res.error)) {
      handleMissingChromium(__filename, String(res.error || 'Chromium unavailable'));
      return;
    }
    assert.strictEqual(res.success, true, `diagram_export must succeed: ${res.error || ''}`);
    assert.strictEqual(res.mermaid_path, path.join(workDir, 'dual.mmd'), 'mermaid path derives from output_path');
    assert.strictEqual(res.svg_path, svgPath, 'svg path is the requested output_path');
    assert.strictEqual(res.webp_path, path.join(workDir, 'dual.webp'), 'webp path derives from output_path');
    assert.strictEqual(res.node_count, 3, 'node count must match the model');
    assert.strictEqual(res.edge_count, 2, 'edge count must match the model');

    assert.ok(fs.existsSync(res.mermaid_path), 'Mermaid file must exist on disk');
    assert.ok(fs.existsSync(svgPath), 'SVG file must exist on disk');
    assert.ok(fs.existsSync(res.webp_path), 'WebP file must exist on disk');

    // Both artefacts must describe the same node set, not two different diagrams.
    const mermaid = fs.readFileSync(res.mermaid_path, 'utf8');
    const svg = fs.readFileSync(svgPath, 'utf8');
    for (const id of ['client', 'gateway', 'db']) {
      assert.ok(mermaid.includes(id), `Mermaid must hold node "${id}"`);
      assert.ok(svg.includes(`data-from="${id}"`) || svg.includes(`>${id}<`) || svg.includes(id), `SVG must hold node "${id}"`);
    }
    assert.ok(mermaid.includes('flowchart LR'), 'horizontal orientation must map to a LR flowchart');
    assert.ok(mermaid.includes('subgraph'), 'groups must reach the Mermaid output');
    assert.ok(svg.includes('class="diagram-group"'), 'groups must reach the SVG output');

    const validation = validateAnimatedWebP(res.webp_path);
    assert.strictEqual(validation.valid, true, `WebP must be valid: ${validation.error || ''}`);
    assert.strictEqual(validation.isAnimated, true, 'WebP must be animated');
    assert.ok(validation.frameCount >= 2, 'WebP must carry more than one frame');

    // The loop seam fix: capture a whole number of 2.4 s edge periods.
    assert.strictEqual(res.webp_format, 'webp', 'the primary target is an animated WebP');
    const aligned = await diagramExport({ ...MODEL, output_path: path.join(workDir, 'seam.svg'), duration_sec: 3.5, fps: 10 });
    assert.strictEqual(aligned.success, true, 'a non-aligned request must still succeed');
    const seamValidation = validateAnimatedWebP(aligned.webp_path);
    assert.ok(seamValidation.totalDurationMs >= 4800,
      `a 3.5 s request must be rounded up to a whole 2.4 s period, got ${seamValidation.totalDurationMs}ms`);
    assert.strictEqual(seamValidation.totalDurationMs % 2400, 0,
      'the captured duration must be a whole number of 2.4 s periods so the loop has no seam');

    // diagram_create with formats must reach the same two artefacts.
    const viaCreate = await diagramCreate({ ...MODEL, output_path: path.join(workDir, 'create.svg'), formats: ['svg', 'mermaid'] });
    assert.strictEqual(viaCreate.success, true, 'diagram_create with formats must succeed');
    assert.ok(viaCreate.mermaid_path && fs.existsSync(viaCreate.mermaid_path), 'diagram_create must write the Mermaid file');
    assert.strictEqual(viaCreate.webp_path, undefined, 'webp must not be produced when it was not requested');

    // Failing case: an unwritable destination must be reported, not silently dropped.
    const blockedDir = path.join(workDir, 'blocked');
    fs.writeFileSync(blockedDir, 'not a directory');
    const failure = await diagramExport({ ...MODEL, output_path: path.join(blockedDir, 'x.svg') });
    assert.strictEqual(failure.success, false, 'an unwritable output dir must return success:false');
    assert.ok(/cannot write Mermaid output|ENOTDIR|EEXIST/.test(failure.error || ''), `failure must name the cause, got: ${failure.error}`);

    // Failing case: no nodes at all.
    const empty = await diagramExport({ output_path: path.join(workDir, 'empty.svg') });
    assert.strictEqual(empty.success, false, 'a model with no nodes must be refused');
    assert.ok(/at least one node/.test(empty.error), 'the refusal must explain what is missing');

    console.log('All test_diagram_dual_output tests passed!');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { run };
