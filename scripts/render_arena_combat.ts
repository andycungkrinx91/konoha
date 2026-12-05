#!/usr/bin/env node
'use strict';

/**
 * Prepares an arena-combat render: writes the SVG frames, the audio, the manifest, the
 * contact sheet and an ffmpeg script, then prints how to encode.
 *
 * The encode itself is left to the caller because it needs ffmpeg and the GPU that Yamanaka
 * owns; this command only produces the deterministic inputs and the exact command, so the
 * same spec always yields the same bytes and the encode step stays auditable.
 *
 * Usage: node scripts/render_arena_combat.ts <spec.json> [outDir]
 */

const fs = require('fs');
const path = require('path');

function loadRenderer() {
  const candidates = [
    path.join(__dirname, '..', 'dist', 'src', 'workflow', 'yamanaka', 'arena_combat'),
    path.join(__dirname, '..', 'src', 'workflow', 'yamanaka', 'arena_combat')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return require(candidate);
  }
  throw new Error('arena_combat module not found; run `pnpm build:ts` first');
}

function main(argv) {
  const specPath = argv[2];
  if (!specPath) {
    process.stderr.write('usage: node scripts/render_arena_combat.ts <spec.json> [outDir]\n');
    return 2;
  }
  const spec = JSON.parse(fs.readFileSync(path.resolve(specPath), 'utf8'));
  const renderer = loadRenderer();
  const validation = renderer.validateArenaCombatSpec(spec);
  if (!validation.ok) {
    process.stderr.write(`spec is invalid:\n- ${validation.problems.join('\n- ')}\n`);
    return 1;
  }
  const slug = String(spec.title || 'arena')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  const outDir = path.resolve(argv[3] || path.join(process.cwd(), 'tmp', `arena-${slug}`));
  const written = renderer.writePreparedRender(spec, outDir);
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        outDir: written.outDir,
        frameCount: written.frameCount,
        framePattern: written.framePattern,
        audioPath: written.audioPath,
        manifestPath: written.manifestPath,
        contactSheetPath: written.contactSheetPath,
        voiceCuePath: written.voiceCuePath,
        renderScriptPath: written.renderScriptPath,
        next: `cd ${written.outDir} && sh render.sh`
      },
      null,
      2
    )}\n`
  );
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv);
}

module.exports = { loadRenderer, main };
