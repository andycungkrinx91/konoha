/**
 * Disk writer for a prepared arena render.
 *
 * Separated from `pipeline.ts` so the whole scene can be planned, hashed and asserted in a
 * test without a filesystem. This is the only module here that writes, and it writes only
 * inside the directory it is given.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ArenaCombatSpecV4 } from './schema.js';
import { buildManifest, prepareRender } from './pipeline.js';
import type { StemName } from './audio.js';
import { STEM_GAINS, STEM_NAMES } from './audio.js';

export interface WrittenRender {
  readonly outDir: string;
  readonly frameCount: number;
  readonly framePattern: string;
  readonly audioPath: string;
  readonly stemPaths: Readonly<Record<StemName, string>>;
  readonly manifestPath: string;
  readonly contactSheetPath: string;
  readonly voiceCuePath: string;
  readonly renderScriptPath: string;
  readonly mixScriptPath: string;
  readonly totalBytes: number;
}

/**
 * Write every artefact for a spec into `outDir`, creating it when absent.
 *
 * The ffmpeg step is left as a script rather than executed: encoding needs the binary and the
 * GPU that Yamanaka owns, and a renderer that spawns ffmpeg cannot be unit-tested.
 */
export function writePreparedRender(spec: ArenaCombatSpecV4, outDir: string): WrittenRender {
  const prepared = prepareRender(spec);
  const framesDir = path.join(outDir, 'frames');
  fs.mkdirSync(framesDir, { recursive: true });

  let totalBytes = 0;
  for (const frame of prepared.frames) {
    const target = path.join(framesDir, frame.fileName);
    fs.writeFileSync(target, frame.svg, 'utf8');
    totalBytes += Buffer.byteLength(frame.svg);
  }

  const audioPath = path.join(outDir, prepared.plan.audioFile);
  fs.writeFileSync(audioPath, prepared.mix);
  totalBytes += prepared.mix.length;

  const stemPaths: Record<string, string> = {};
  for (const name of STEM_NAMES) {
    const stemPath = path.join(outDir, prepared.plan.stems[name]);
    fs.writeFileSync(stemPath, prepared.stems[name]);
    totalBytes += prepared.stems[name].length;
    stemPaths[name] = stemPath;
  }

  const manifestPath = path.join(outDir, 'render-manifest.json');
  const manifest = buildManifest(spec, prepared);
  fs.writeFileSync(manifestPath, manifest, 'utf8');
  totalBytes += Buffer.byteLength(manifest);

  const contactSheetPath = path.join(outDir, 'contact-sheet.svg');
  fs.writeFileSync(contactSheetPath, prepared.contactSheet, 'utf8');

  const voiceCuePath = path.join(outDir, 'voice-cues.json');
  fs.writeFileSync(voiceCuePath, JSON.stringify(prepared.voiceCueSheet, null, 2), 'utf8');

  const renderScriptPath = path.join(outDir, 'render.sh');
  const script = [
    '#!/bin/sh',
    '# Encode the arena-combat scene from the pre-mixed stereo master. Run from this directory.',
    'set -eu',
    `ffmpeg ${prepared.plan.ffmpegArgs.join(' ')}`
  ].join('\n');
  fs.writeFileSync(renderScriptPath, `${script}\n`, { encoding: 'utf8', mode: 0o755 });

  const mixScriptPath = path.join(outDir, 'mix.sh');
  const inputs = STEM_NAMES.map((name) => `-i ${prepared.plan.stems[name]}`).join(' ');
  const filters = STEM_NAMES.map(
    (name, index) => `[${index}:a]volume=${STEM_GAINS[name]}[${name}]`
  ).join(';');
  const labels = STEM_NAMES.map((name) => `[${name}]`).join('');
  const mixScript = [
    '#!/bin/sh',
    '# Rebuild mix.wav from the four stems. Edit the volumes to rebalance, then replay this.',
    'set -eu',
    `ffmpeg -loglevel error -y ${inputs} -filter_complex "${filters};${labels}amix=inputs=${STEM_NAMES.length}:normalize=0,alimiter=limit=0.95" -ac 2 -c:a pcm_s16le mix.wav`
  ].join('\n');
  fs.writeFileSync(mixScriptPath, `${mixScript}\n`, { encoding: 'utf8', mode: 0o755 });

  return {
    outDir,
    frameCount: prepared.frames.length,
    framePattern: path.join('frames', prepared.plan.framePattern.replace('frames/', '')),
    audioPath,
    stemPaths: stemPaths as Readonly<Record<StemName, string>>,
    manifestPath,
    contactSheetPath,
    voiceCuePath,
    renderScriptPath,
    mixScriptPath,
    totalBytes
  };
}
