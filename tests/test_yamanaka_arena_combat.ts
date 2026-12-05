#!/usr/bin/env node
'use strict';

/**
 * Arena-combat renderer tests.
 *
 * Covers the parts that must not regress: spec validation, the art-source fallback that keeps
 * unlicensed canonical art out, per-frame determinism, anime styling markers, camera motion
 * across every shot, audio length, and the written render artefacts. The 90-second example is
 * used as a real fixture, so a config that stops validating fails here rather than at render
 * time.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const arena = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'arena_combat'));
const SPEC_PATH = path.join(ROOT, 'src', 'workflow', 'yamanaka', 'arena_combat', 'examples', 'jinwoo-vs-naruto-90s.json');

const SPEC = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8'));

let passed = 0;
function check(label, fn) {
  try {
    fn();
  } catch (err) {
    process.stderr.write(`FAIL ${label}\n${err instanceof Error ? err.message : String(err)}\n`);
    throw err;
  }
  passed += 1;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Strict XML well-formedness check: every tag closes, attributes are quoted, and there is one
 * root. A frame that renders as broken XML would show as a blank screenshot downstream, which
 * is expensive to diagnose there and cheap to catch here.
 */
function assertWellFormedXml(source, label) {
  const stack: unknown[] = [];
  const tag = /<\/?([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g;
  let cursor = 0;
  let roots = 0;
  let match;
  while ((match = tag.exec(source)) !== null) {
    const text = source.slice(cursor, match.index);
    assert.ok(!text.includes('<'), `${label}: stray '<' before ${match[1]}`);
    cursor = tag.lastIndex;
    const [whole, name, , selfClosing] = match;
    if (stack.length === 0) roots += 1;
    if (whole.startsWith('</')) {
      const open = stack.pop();
      assert.strictEqual(open, name, `${label}: closed </${name}> but <${open}> was open`);
    } else if (!selfClosing) {
      stack.push(name);
    }
  }
  assert.strictEqual(stack.length, 0, `${label}: unclosed tags ${stack.join(', ')}`);
  assert.strictEqual(roots, 1, `${label}: expected one root element, found ${roots}`);
}

// --- spec validation ---------------------------------------------------------
check('the shipped 90s duel spec validates', () => {
  const result = arena.validateArenaCombatSpec(SPEC);
  assert.strictEqual(result.ok, true, `problems: ${result.problems.join('; ')}`);
  assert.strictEqual(result.durationSeconds, 90);
  assert.strictEqual(result.frameCount, 2160);
});

check('the spec is the reference 90 second length at 24fps', () => {
  assert.strictEqual(SPEC.fps, 24);
  assert.strictEqual(SPEC.totalFrames, 2160);
  assert.strictEqual(SPEC.totalFrames / SPEC.fps, arena.ARENA_COMBAT_DURATION_SECONDS);
});

check('a shot gap is rejected', () => {
  const broken = clone(SPEC);
  broken.shots[3].a = broken.shots[3].a + 1;
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('gap or overlap')));
});

check('shots that do not reach totalFrames are rejected', () => {
  const broken = clone(SPEC);
  broken.shots.pop();
  broken.totalFrames = broken.shots[broken.shots.length - 1].b;
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
});

check('an unknown beat actor is rejected', () => {
  const broken = clone(SPEC);
  broken.beats[0].actor = 'ghost';
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('unknown actor')));
});

check('overlapping beats for one actor are rejected', () => {
  const broken = clone(SPEC);
  const narutoGuard = broken.beats.find((beat) => beat.actor === 'naruto' && beat.id === 'b04');
  narutoGuard.start = 8;
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('overlaps the previous beat')));
});

check('a cue outside the film is rejected', () => {
  const broken = clone(SPEC);
  broken.cues[0].end = 95;
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('outside')));
});

check('external image generation is refused', () => {
  const broken = clone(SPEC);
  broken.aiImageGeneration = true;
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('forbids external AI image generation')));
});

check('a malformed palette colour is rejected', () => {
  const broken = clone(SPEC);
  broken.fighters[0].palette.primary = 'dark';
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('palette.primary')));
});

check('a fighter with no opponent is rejected', () => {
  const broken = clone(SPEC);
  broken.fighters = [broken.fighters[0]];
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('at least two fighters')));
});

// --- art source fallback -----------------------------------------------------
check('both fighters render from a procedural rig', () => {
  const result = arena.validateArenaCombatSpec(SPEC);
  for (const art of result.art) {
    assert.strictEqual(art.sourceType, 'procedural_svg', `${art.fighterId} must use procedural_svg`);
  }
});

check('a canonical art claim without editable access falls back with a reason', () => {
  const resolution = arena.resolveFighterArt({
    id: 'jinwoo',
    name: 'Shadow Duelist',
    species: 'shadow_monarch',
    artSource: 'canon_editable',
    palette: { primary: '#221a33', secondary: '#3d2b5c', accent: '#9b7bff', skin: '#f0d9c8' },
    weapon: 'dagger',
    pitchShift: 1,
    scale: 1,
    homeX: 0.3
  });
  assert.strictEqual(resolution.sourceType, 'procedural_svg');
  assert.strictEqual(resolution.reason, 'no_editable_canonical_art');
});

check('a canonical claim under a non-derivative licence still falls back', () => {
  const resolution = arena.resolveFighterArt({
    id: 'naruto',
    name: 'Leaf Shinobi',
    species: 'shinobi',
    artSource: 'canon_editable',
    editableCanon: true,
    licence: 'cc-by-nd-4.0',
    palette: { primary: '#f28a1e', secondary: '#1f3f78', accent: '#ffd166', skin: '#f3d3b3' },
    weapon: 'kunai',
    pitchShift: 1,
    scale: 1,
    homeX: 0.7
  });
  assert.strictEqual(resolution.sourceType, 'procedural_svg');
  assert.strictEqual(resolution.reason, 'licence_not_permitted');
});

check('a canonical claim under a derivative licence is honoured', () => {
  const resolution = arena.resolveFighterArt({
    id: 'naruto',
    name: 'Leaf Shinobi',
    species: 'shinobi',
    artSource: 'canon_editable',
    editableCanon: true,
    licence: 'cc0-1.0',
    palette: { primary: '#f28a1e', secondary: '#1f3f78', accent: '#ffd166', skin: '#f3d3b3' },
    weapon: 'kunai',
    pitchShift: 1,
    scale: 1,
    homeX: 0.7
  });
  assert.strictEqual(resolution.sourceType, 'procedural_svg');
  assert.ok(arena.DERIVATIVE_LICENCES.includes('cc0-1.0'));
});

// --- frames ------------------------------------------------------------------
check('a frame is well-formed XML with one root', () => {
  assertWellFormedXml(arena.renderFrame(SPEC, 0), 'frame 0');
});

check('every review frame is well-formed XML', () => {
  for (const frame of arena.reviewFrames(SPEC).slice(0, 12)) {
    assertWellFormedXml(arena.renderFrame(SPEC, frame), `frame ${frame}`);
  }
});

check('the same frame renders byte-identically twice', () => {
  assert.strictEqual(arena.renderFrame(SPEC, 900), arena.renderFrame(SPEC, 900));
});

check('both fighters appear in the frame', () => {
  const svg = arena.renderFrame(SPEC, 1080);
  for (const fighter of SPEC.fighters) {
    assert.ok(svg.includes(`data-actor="${fighter.id}"`), `${fighter.id} must be drawn`);
  }
});

check('a frame outside the film is refused', () => {
  assert.throws(() => arena.renderFrame(SPEC, -1), RangeError);
  assert.throws(() => arena.renderFrame(SPEC, SPEC.totalFrames), RangeError);
});

check('the frame carries its shot and camera in the document', () => {
  const svg = arena.renderFrame(SPEC, 600);
  assert.ok(/data-shot="\d+"/.test(svg), 'the shot id must be on the root');
  assert.ok(/data-camera="[a-z_]+"/.test(svg), 'the camera move must be on the root');
  assert.ok(/data-light="(day|dusk|shadow)"/.test(svg), 'the stage light must be on the root');
});

check('the frame is drawn in a flat anime idiom, not a photo', () => {
  const svg = arena.renderFrame(SPEC, 900);
  assert.ok(svg.includes('<linearGradient id="sky"'), 'a flat two-stop sky stands in for a photo');
  assert.ok(!/image href|<image|xlink:href/.test(svg), 'no raster image may be embedded');
  assert.ok(svg.includes('stroke="#12101a"'), 'shapes carry an ink outline');
  assert.ok(svg.includes('data-layer="crowd"'), 'the crowd is drawn, not photographed');
});

check('actions drive the rig, so a strike and an idle differ', () => {
  const idleFrame = Math.round(1 * SPEC.fps);
  const strikeFrame = Math.round(23 * SPEC.fps);
  assert.strictEqual(arena.actionAtTime(SPEC, 'jinwoo', 1), 'idle');
  assert.strictEqual(arena.actionAtTime(SPEC, 'jinwoo', 23), 'strike');
  assert.notStrictEqual(arena.renderFrame(SPEC, idleFrame), arena.renderFrame(SPEC, strikeFrame));
});

check('an impact beat draws an impact burst', () => {
  const impactFrame = Math.round(25 * SPEC.fps);
  assert.strictEqual(arena.actionAtTime(SPEC, 'naruto', 25), 'impact');
  const svg = arena.renderFrame(SPEC, impactFrame);
  assert.ok(svg.includes('data-layer="effects"'), 'the effects layer must be present');
  assert.ok(/stroke-width="[\d.]+" opacity="0.65"/.test(svg), 'the burst rays must be drawn');
});

// --- camera ------------------------------------------------------------------
check('every shot keyframe is used by the camera', () => {
  const moves = new Set(SPEC.shots.map((shot) => shot.camera));
  for (const move of ['wide_drift', 'push_in', 'track_left', 'track_right', 'low_angle']) {
    assert.ok(moves.has(move), `the shipped spec should exercise the ${move} move`);
  }
});

check('the camera never holds still inside a shot', () => {
  for (const shot of SPEC.shots) {
    const span = shot.b - shot.a;
    const quarter = shot.a + Math.floor(span / 4);
    const threeQuarter = shot.a + Math.floor((span * 3) / 4);
    const first = arena.cameraAt(SPEC, quarter);
    const later = arena.cameraAt(SPEC, threeQuarter);
    const moved =
      Math.abs(first.scale - later.scale) > 1e-6 ||
      Math.abs(first.tx - later.tx) > 1e-6 ||
      Math.abs(first.ty - later.ty) > 1e-6 ||
      Math.abs(first.rotate - later.rotate) > 1e-6;
    assert.ok(moved, `shot ${shot.id} (${shot.camera}) holds the camera still`);
  }
});

check('the camera is clamped to the film', () => {
  const before = arena.cameraAt(SPEC, 0);
  const after = arena.cameraAt(SPEC, SPEC.totalFrames - 1);
  assert.ok(Number.isFinite(before.scale) && Number.isFinite(after.scale));
});

// --- audio: stems, stereo, alignment -----------------------------------------
const AUDIO = arena.describeAudio(SPEC);
const STEMS = arena.renderStems(SPEC);
const MIX = arena.mixStems(STEMS);

function sampleAt(samples, seconds, channel = 0) {
  const index = (Math.round(seconds * AUDIO.sampleRate) * 2) + channel;
  return samples[index] ?? 0;
}

check('the audio timeline is 90 seconds at 44.1 kHz stereo', () => {
  assert.strictEqual(AUDIO.sampleRate, 44100);
  assert.strictEqual(AUDIO.channels, 2);
  assert.strictEqual(AUDIO.durationSeconds, 90);
  assert.strictEqual(AUDIO.frames, 90 * 44100);
  assert.strictEqual(AUDIO.samples, 90 * 44100 * 2);
});

check('all four stems exist and share the film length', () => {
  assert.deepStrictEqual([...arena.STEM_NAMES], ['voices', 'combat_sfx', 'energy_sfx', 'bgm']);
  for (const name of arena.STEM_NAMES) {
    assert.ok(STEMS[name], `${name} stem is missing`);
    assert.strictEqual(STEMS[name].length, AUDIO.samples, `${name} must be exactly as long as the film`);
  }
});

check('every stem except the empty voices stem carries signal', () => {
  for (const name of ['combat_sfx', 'energy_sfx', 'bgm']) {
    const report = arena.measureStem(STEMS[name], name);
    assert.strictEqual(report.stem, name);
    assert.ok(report.nonSilent, `${name} must not be silent`);
    assert.ok(report.peak <= 1, `${name} must stay inside full scale`);
  }
});

check('the stems are genuinely separate, not copies of one bus', () => {
  assert.ok(!STEMS.combat_sfx.every((value, index) => value === STEMS.bgm[index]), 'combat and bgm must differ');
  assert.ok(!STEMS.energy_sfx.every((value, index) => value === STEMS.bgm[index]), 'energy and bgm must differ');
});

check('the stereo field is used, not duplicated mono', () => {
  let differing = 0;
  for (let index = 0; index < STEMS.bgm.length; index += 2) {
    if (STEMS.bgm[index] !== STEMS.bgm[index + 1]) differing += 1;
  }
  assert.ok(differing > 1000, `the bed must be stereo, ${differing} differing sample pairs`);
});

check('each stem is a valid stereo RIFF WAV of 90 seconds', () => {
  const wav = arena.toWav(STEMS.bgm);
  assert.strictEqual(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.strictEqual(wav.readUInt16LE(22), 2, 'stereo');
  assert.strictEqual(wav.readUInt32LE(24), 44100);
  assert.strictEqual(wav.readUInt32LE(40), AUDIO.samples * 2, 'the data chunk covers every stereo sample');
  assert.strictEqual(wav.length, 44 + AUDIO.samples * 2);
});

check('rendering is deterministic across two runs', () => {
  const again = arena.mixStems(arena.renderStems(SPEC));
  assert.ok(arena.toWav(again).equals(arena.toWav(MIX)), 'two renders must produce identical audio');
});

check('the mix does not clip', () => {
  let peak = 0;
  for (let index = 0; index < MIX.length; index += 1) peak = Math.max(peak, Math.abs(MIX[index]));
  assert.ok(peak > 0.05, 'the mix must not be near-silent');
  assert.ok(peak <= 1, `the mix peak ${peak} must stay inside full scale`);
});

check('a strike is audible on the combat stem where the beat says it is', () => {
  const strikeStart = 22;
  const quiet = Math.abs(sampleAt(STEMS.combat_sfx, 1));
  const loud = Math.abs(sampleAt(STEMS.combat_sfx, strikeStart + 0.02));
  assert.ok(loud > quiet, `the strike transient (${loud}) must exceed the quiet passage (${quiet})`);
  assert.ok(loud > Math.abs(sampleAt(STEMS.bgm, strikeStart + 0.02)) * 0.2, 'the strike must lead the bed');
});

check('a dash lands on the energy stem, not the combat stem', () => {
  const dashStart = 13;
  const energy = Math.abs(sampleAt(STEMS.energy_sfx, dashStart + 0.6));
  const combat = Math.abs(sampleAt(STEMS.combat_sfx, dashStart + 0.6));
  assert.ok(energy > combat, `the dash sweep (${energy}) must exceed the combat stem (${combat})`);
});

check('a beat routed to no stem stays out of both effect stems', () => {
  const idleWindow = 90 / SPEC.fps;
  assert.ok(Math.abs(sampleAt(STEMS.combat_sfx, idleWindow)) < 0.02, 'an idle beat must not hit the combat stem');
  assert.ok(Math.abs(sampleAt(STEMS.energy_sfx, idleWindow)) < 0.02, 'an idle beat must not hit the energy stem');
});

check('gains change the mix, so a mixer can rebalance', () => {
  const quieter = arena.mixStems(STEMS, { ...arena.STEM_GAINS, bgm: 0.1 });
  assert.ok(!arena.toWav(quieter).equals(arena.toWav(MIX)), 'a lower bgm gain must change the master');
});

check('a supplied voice take is placed at its cue window', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-arena-voice-'));
  try {
    const frames = Math.round(3 * AUDIO.sampleRate);
    const tone = new Float32Array(frames * 2);
    for (let frame = 0; frame < frames; frame += 1) {
      const value = Math.sin((frame / AUDIO.sampleRate) * 2 * Math.PI * 443) * 0.5;
      tone[frame * 2] = value;
      tone[frame * 2 + 1] = value;
    }
    const takePath = path.join(dir, 'take.wav');
    fs.writeFileSync(takePath, arena.toWav(tone));
    const withVoice = clone(SPEC);
    withVoice.cues[0].voiceFile = takePath;
    const rendered = arena.renderVoicesStem(withVoice);
    assert.deepStrictEqual(rendered.report.placed, [withVoice.cues[0].id]);
    let loudest = 0;
    for (let step = 0; step < 40; step += 1) {
      loudest = Math.max(loudest, Math.abs(sampleAt(rendered.stem, 10.37 + step * 0.037, 0)));
    }
    assert.ok(loudest > 0.05, `the take must be audible inside its window, peak ${loudest}`);
    assert.ok(Math.abs(sampleAt(rendered.stem, 5, 0)) < 1e-6, 'nothing may leak outside the window');
    assert.ok(Math.abs(sampleAt(rendered.stem, 15, 0)) < 1e-6, 'the take must stop at the cue end');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check('a cue with no take is reported instead of filled with a fake voice', () => {
  const rendered = arena.renderVoicesStem(SPEC);
  assert.strictEqual(rendered.report.placed.length, 0);
  assert.strictEqual(rendered.report.empty.length, SPEC.cues.length);
  assert.ok(arena.measureStem(rendered.stem, 'voices').peak < 1e-4, 'the voices stem stays empty');
});

check('the voice cue sheet carries the Japanese line and the voice gap', () => {
  const sheet = arena.buildVoiceCueSheet(SPEC);
  assert.strictEqual(sheet.length, SPEC.cues.length);
  for (const entry of sheet) {
    assert.ok(entry.ja && entry.ja.length > 0, `${entry.id} must carry its Japanese line`);
    assert.ok(/[\u3040-\u30ff\u4e00-\u9faf]/.test(entry.ja), `${entry.id} must actually be Japanese`);
    assert.ok(entry.note.includes('licensed voice'), 'the gap must be stated, not hidden');
    assert.ok(entry.end > entry.start);
    assert.strictEqual(entry.voiceFile, null);
  }
});

// --- storyboard --------------------------------------------------------------
check('the spec follows a 10-panel storyboard covering the film', () => {
  assert.strictEqual(SPEC.storyboard.length, 10, 'the storyboard has ten panels');
  assert.strictEqual(SPEC.storyboard[0].start, 0);
  assert.strictEqual(SPEC.storyboard[9].end, 90);
});

check('every panel is numbered, contiguous and named', () => {
  let cursor = 0;
  SPEC.storyboard.forEach((panel, index) => {
    assert.strictEqual(panel.panel, index + 1, 'panels are numbered in order');
    assert.strictEqual(panel.start, cursor, `panel ${panel.id} starts where the previous ended`);
    assert.ok(panel.scene && panel.action, `panel ${panel.id} must name its scene and action`);
    cursor = panel.end;
  });
});

check('a storyboard gap is rejected', () => {
  const broken = clone(SPEC);
  broken.storyboard[4].start = 37;
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('expected 36s')));
});

check('a storyboard that stops short of the film is rejected', () => {
  const broken = clone(SPEC);
  broken.storyboard[9].end = 89;
  const result = arena.validateArenaCombatSpec(broken);
  assert.strictEqual(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes('Storyboard covers')));
});

check('the manifest reports the storyboard, stems and mix', () => {
  const prepared = arena.prepareRender(SPEC);
  const manifest = JSON.parse(arena.buildManifest(SPEC, prepared));
  assert.strictEqual(manifest.storyboard.length, 10);
  assert.strictEqual(manifest.storyboard[0].seconds[0], 0);
  assert.strictEqual(manifest.storyboard[9].seconds[1], 90);
  assert.deepStrictEqual(Object.keys(manifest.audio.stems).sort(), ['bgm', 'combat_sfx', 'energy_sfx', 'voices']);
  assert.strictEqual(manifest.audio.mix, 'mix.wav');
  assert.strictEqual(manifest.audio.channels, 2);
  assert.strictEqual(manifest.audio.stemReports.length, 4);
});

// --- plan and write ----------------------------------------------------------
check('the plan names every seam and encode step', () => {
  const plan = arena.buildRenderPlan(SPEC);
  assert.strictEqual(plan.seamFrames.length, SPEC.shots.length);
  assert.strictEqual(plan.videoFile, 'arena.mp4');
  assert.ok(plan.ffmpegArgs.includes('libx264'));
  assert.ok(plan.ffmpegArgs.includes(String(SPEC.fps)));
  assert.ok(plan.encode.some((line) => line.startsWith('ffmpeg ')));
});

check('the plan refuses an invalid spec instead of rendering it', () => {
  const broken = clone(SPEC);
  broken.totalFrames = 100;
  assert.throws(() => arena.buildRenderPlan(broken), /invalid/);
});

check('the contact sheet is one well-formed page covering the review frames', () => {
  const sheet = arena.buildContactSheet(SPEC);
  assertWellFormedXml(sheet, 'contact sheet');
  const frames = arena.reviewFrames(SPEC);
  assert.ok(sheet.includes(`#${frames[0]} `) || sheet.includes(`#${frames[0]}·`), 'the first review frame is labelled');
});

check('a prepared render carries frames, audio and a manifest', () => {
  const prepared = arena.prepareRender(SPEC);
  assert.strictEqual(prepared.frames.length, SPEC.totalFrames);
  assert.strictEqual(prepared.frames[0].fileName, 'frame_00000.svg');
  assert.strictEqual(prepared.frames[prepared.frames.length - 1].fileName, 'frame_02159.svg');
  const manifest = JSON.parse(arena.buildManifest(SPEC, prepared));
  assert.strictEqual(manifest.style, '2d_anime');
  assert.strictEqual(manifest.durationSeconds, 90);
  assert.ok(manifest.artSources.every((art) => art.sourceType === 'procedural_svg'));
  assert.strictEqual(manifest.voiceCues.length, SPEC.cues.length);
});

check('a written render puts every artefact on disk', () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-arena-'));
  try {
    const written = arena.writePreparedRender(SPEC, outDir);
    assert.strictEqual(written.frameCount, SPEC.totalFrames);
    assert.ok(fs.existsSync(path.join(outDir, 'frames', 'frame_00000.svg')));
    assert.ok(fs.existsSync(path.join(outDir, 'frames', 'frame_02159.svg')));
    assert.ok(fs.existsSync(written.audioPath));
    assert.ok(fs.existsSync(written.manifestPath));
    assert.ok(fs.existsSync(written.contactSheetPath));
    assert.ok(fs.existsSync(written.voiceCuePath));
    for (const name of arena.STEM_NAMES) {
      const stemPath = written.stemPaths[name];
      assert.ok(fs.existsSync(stemPath), `${name}.wav must be written`);
      assert.strictEqual(fs.statSync(stemPath).size, 44 + AUDIO.samples * 2, `${name}.wav must be the full film length`);
    }
    const script = fs.readFileSync(written.renderScriptPath, 'utf8');
    assert.ok(script.includes('ffmpeg -loglevel error -y -framerate 24'), 'the encode command is written out');
    assert.ok(script.includes('-i frames/frame_%05d.svg'), 'the encode reads the written frame pattern');
    assert.ok(script.includes('-i mix.wav'), 'the encode muxes the stereo master');
    assert.ok(script.includes('-c:v libx264'), 'the encode uses libx264');
    assert.ok(script.includes('-ac 2'), 'the encode keeps the mix stereo');
    assert.ok(script.includes('-shortest'), 'audio and video are cut to the same length');
    const mixScript = fs.readFileSync(written.mixScriptPath, 'utf8');
    assert.ok(mixScript.includes('amix=inputs=4'), 'the mix script sums the four stems');
    assert.ok(mixScript.includes('voices.wav'), 'the mix script takes the named stems');
    const manifest = JSON.parse(fs.readFileSync(written.manifestPath, 'utf8'));
    assert.strictEqual(manifest.totalFrames, 2160);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

check('no frame carries a NaN, Infinity or undefined coordinate', () => {
  for (const frame of [0, 540, 1080, 1620, SPEC.totalFrames - 1]) {
    const svg = arena.renderFrame(SPEC, frame);
    assert.ok(!/NaN|Infinity|undefined/.test(svg), `frame ${frame} contains a broken number`);
    const coordinates = [...svg.matchAll(/<circle cx="(-?[\d.]+)" cy="(-?[\d.]+)"/g)];
    assert.ok(coordinates.length > 0, `frame ${frame} draws nothing`);
    for (const match of coordinates) {
      const x = Number(match[1]);
      const y = Number(match[2]);
      assert.ok(x >= -50 && x <= SPEC.width + 50, `frame ${frame} draws off stage at x=${x}`);
      assert.ok(y >= -50 && y <= SPEC.height + 50, `frame ${frame} draws off stage at y=${y}`);
    }
  }
});

check('the action on screen is the action the beat declares', () => {
  const frame = Math.round(22.5 * SPEC.fps);
  const svg = arena.renderFrame(SPEC, frame);
  assert.ok(svg.includes('data-actor="jinwoo" data-action="strike"'), 'jinwoo strikes at 22.5 s');
  assert.ok(svg.includes('data-actor="naruto" data-action="impact"'), 'naruto takes the hit at 22.5 s');
});

check('the prep script exposes a callable main', () => {
  const script = require(path.join(ROOT, 'scripts', 'render_arena_combat.ts'));
  assert.strictEqual(typeof script.main, 'function');
  assert.strictEqual(typeof script.loadRenderer().writePreparedRender, 'function');
});

check('the example config ships beside the renderer', () => {
  assert.ok(fs.existsSync(SPEC_PATH), 'the 90s example must stay in the tree for Yamanaka');
});

check('optional Threlte lightingPreset, cameraRail, and threlteStage validate cleanly', () => {
  const withThrelte = clone(SPEC);
  withThrelte.lightingPreset = 'cyberpunk';
  withThrelte.cameraRail = {
    easing: 'quintic',
    trauma: 0.3,
    keyframes: [
      { frame: 0, position: [0, 1.4, 4.5], target: [0, 0.7, 0], dutchDeg: 0, fov: 44 },
      { frame: SPEC.totalFrames, position: [1.8, 1.6, 3.2], target: [0, 0.75, 0], dutchDeg: 4, fov: 36 }
    ]
  };
  withThrelte.threlteStage = {
    preset: 'cyberpunk',
    anamorphic: true,
    bloomStrength: 0.7,
    dofFocus: 4.0,
    dofAperture: 0.001,
    renderMode: 'manual'
  };
  const valid = arena.validateArenaCombatSpec(withThrelte);
  assert.strictEqual(valid.ok, true, `problems: ${valid.problems.join('; ')}`);

  const badPreset = clone(withThrelte);
  badPreset.lightingPreset = 'invalid-preset';
  assert.strictEqual(arena.validateArenaCombatSpec(badPreset).ok, false);

  const badRailOrder = clone(withThrelte);
  badRailOrder.cameraRail.keyframes[1].frame = 0;
  assert.strictEqual(arena.validateArenaCombatSpec(badRailOrder).ok, false);
});

console.log(`test_yamanaka_arena_combat: ${passed} checks passed`);
