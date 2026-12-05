#!/usr/bin/env node
'use strict';

/**
 * Guards `packages/motion` — the TypeScript port of the `motion_v2` prototype.
 *
 * The package is TS with no runtime of its own, so the test compiles it with the
 * repository's own `tsc` into a temp directory and then exercises the emitted
 * code. That keeps the check honest in both directions: a type error fails here
 * as well as in `pnpm typecheck`, and the behaviour assertions run against the
 * code that would actually ship.
 *
 * The rules asserted are the prototype's, not invented ones: the continuous
 * camera glide (`MOTION_PRIMITIVES.json` forbids static holds), word-timed cue
 * leads of 0-3 frames (`BEAT_MAP_ALL.json`), the viseme index arithmetic that
 * produced the rendered film, and the ffmpeg contact-sheet geometry from
 * `scripts/contact-sheet.sh`.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG_DIR = path.join(ROOT, 'packages', 'motion');
const SRC_DIR = path.join(PKG_DIR, 'src');
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

function compilePackage() {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-motion-'));
  const configPath = path.join(outRoot, 'tsconfig.json');
  fs.writeFileSync(configPath, JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      lib: ['ES2022'],
      module: 'node16',
      moduleResolution: 'node16',
      strict: true,
      skipLibCheck: true,
      declaration: false,
      outDir: './out',
      rootDir: SRC_DIR
    },
    include: [path.join(SRC_DIR, '**', '*.ts').replace(/\\/g, '/')]
  }, null, 2));

  const build = spawnSync(process.execPath, [TSC, '-p', configPath], { cwd: ROOT, encoding: 'utf8' });
  assert.strictEqual(build.status, 0, `packages/motion must compile cleanly:\n${(build.stdout || '') + (build.stderr || '')}`);
  return { outRoot, outDir: path.join(outRoot, 'out') };
}

const { outRoot, outDir } = compilePackage();

try {
  const motion = require(path.join(outDir, 'index.js'));
  const { MOTION_LIMITS, poseAt, poseDistance, trackFromWaypoints, validateGlide, smoothstep } = motion;
  const { resolveCue, resolveCues, validateCues, visemeFrameIndex, timeToFrame } = motion;
  const { planContactSheet, sheetsRequired, sheetPages, toFfmpegFilter, toFfmpegOutputPattern, CONTACT_SHEET_DEFAULTS } = motion;

  // --- the rule constants are the prototype's, in one place -------------------
  assert.strictEqual(MOTION_LIMITS.maxStaticHoldFrames, 4, 'a hold of 4 frames is a dead frame');
  assert.strictEqual(MOTION_LIMITS.maxCueLeadFrames, 3, 'a visual may anticipate the line by at most 3 frames');
  assert.strictEqual(MOTION_LIMITS.defaultFps, 24, 'the beat map and every viseme table are 24 fps');

  // --- smoothstep: zero velocity at both ends -------------------------------
  assert.strictEqual(smoothstep(0, 1, -1), 0, 'smoothstep clamps below its range');
  assert.strictEqual(smoothstep(0, 1, 2), 1, 'smoothstep clamps above its range');
  assert.strictEqual(smoothstep(0, 1, 0.5), 0.5, 'smoothstep is symmetric at the midpoint');
  assert.ok(smoothstep(0, 1, 0.1) < 0.1, 'smoothstep eases in, it does not lead');
  assert.strictEqual(smoothstep(2, 2, 3), 1, 'a zero-length range is not a division by zero');

  // --- a gliding track passes, a static hold fails --------------------------
  const glide = trackFromWaypoints([
    [0, [0, 2, 12], [0, 1, -10]],
    [4, [2, 2.2, 9], [0.4, 1.1, -6]],
    [8, [-1, 2.6, 8], [0.2, 1.2, -2]]
  ]);
  const glideReport = validateGlide(glide);
  assert.strictEqual(glideReport.ok, true, `a continuous glide must pass: ${JSON.stringify(glideReport.violations)}`);
  assert.strictEqual(glideReport.frames, 192, '8 s at 24 fps is 192 frames');

  const frozen = trackFromWaypoints([
    [0, [0, 2, 12], [0, 1, -10]],
    [1, [0, 2, 12], [0, 1, -10]],
    [2, [3, 2, 9], [0, 1, -6]]
  ]);
  const frozenReport = validateGlide(frozen);
  assert.strictEqual(frozenReport.ok, false, 'a one-second hold is 24 static frames and must fail');
  assert.strictEqual(frozenReport.violations.length, 1, 'the hold is one violation, not 24');
  assert.ok(frozenReport.violations[0].lengthFrames >= 4, 'the violation reports its real length');
  assert.ok(frozenReport.violations[0].startFrame <= frozenReport.violations[0].endFrame, 'the frame range is ordered');

  const punctuation = trackFromWaypoints([
    [0, [0, 2, 12], [0, 1, -10]],
    [3 / 24, [0, 2, 12], [0, 1, -10]],
    [1, [3, 2, 9], [0, 1, -6]]
  ]);
  assert.strictEqual(
    validateGlide(punctuation).ok,
    true,
    'three static frames are deliberate punctuation, not a dead frame'
  );

  // --- poseAt is deterministic, clamped, and matches the waypoints ----------
  const first = poseAt(glide, 2);
  const second = poseAt(glide, 2);
  assert.deepStrictEqual(first, second, 'the same time must always give the same pose');
  assert.deepStrictEqual(poseAt(glide, -5), poseAt(glide, 0), 'before the track the first pose is held');
  assert.deepStrictEqual(poseAt(glide, 99), poseAt(glide, 8), 'after the track the last pose is held');
  assert.deepStrictEqual(poseAt(glide, 0).position, [0, 2, 12], 't=0 is exactly the first waypoint');
  assert.deepStrictEqual(poseAt(glide, 8).position, [-1, 2.6, 8], 't=duration is exactly the last waypoint');
  assert.ok(poseDistance(poseAt(glide, 0), poseAt(glide, 4)) > 1, 'the camera actually travels');

  // --- impacts decay to nothing, deterministically --------------------------
  const withImpact = trackFromWaypoints(
    [
      [0, [0, 2, 12], [0, 1, -10]],
      [2, [1, 2, 10], [0, 1, -8]]
    ],
    { impacts: [{ at: 0.5, amplitude: 0.4, decaySeconds: 0.8 }] }
  );
  const impactPose = poseAt(withImpact, 0.7);
  const quietPose = poseAt(glide, 0.7);
  assert.notDeepStrictEqual(impactPose.target, quietPose.target, 'the shake moves the look-at target');
  assert.deepStrictEqual(poseAt(withImpact, 1.4), poseAt(withImpact, 1.4), 'the shake is a function of t only');
  const afterDecay = poseAt(withImpact, 1.5);
  const unshaken = poseAt(trackFromWaypoints([[0, [0, 2, 12], [0, 1, -10]], [2, [1, 2, 10], [0, 1, -8]]]), 1.5);
  assert.deepStrictEqual(afterDecay, unshaken, 'a decayed impact leaves no residue');

  // --- applyImpacts is look-at only, per its own contract -------------------
  // It used to add `wave` to position.y and `wave * 0.35` to position.x, which is a camera
  // fault rather than an impact, and contradicted the JSDoc on the function itself.
  // Compare against the same waypoints without impacts: `glide` is a different track, so
  // its position legitimately differs and would prove nothing about the shake.
  const impactWaypoints = [
    [0, [0, 2, 12], [0, 1, -10]],
    [2, [1, 2, 10], [0, 1, -8]]
  ];
  const unshakenAt07 = poseAt(trackFromWaypoints(impactWaypoints), 0.7);
  assert.notDeepStrictEqual(impactPose.target, unshakenAt07.target, 'the shake is on the look-at target');
  assert.deepStrictEqual(impactPose.position, unshakenAt07.position,
    'an impact must not move the camera position');
  assert.deepStrictEqual(impactPose.fov, unshakenAt07.fov, 'an impact must not change fov');
  assert.deepStrictEqual(impactPose.roll, unshakenAt07.roll, 'an impact must not change roll');

  // --- camera pose carries fov and roll ------------------------------------
  const widePose = { position: [0, 2, 12], target: [0, 1, -10], fov: 80, roll: 15 };
  const narrowPose = { position: [0, 2, 8], target: [0, 1, -8], fov: 40, roll: -15 };
  const zoomTrack = {
    fps: 24,
    durationSeconds: 2,
    segments: [{ start: 0, end: 2, from: widePose, to: narrowPose }]
  };
  assert.strictEqual(poseAt(zoomTrack, 0).fov, 80, 't=0 is exactly the first fov');
  assert.strictEqual(poseAt(zoomTrack, 2).roll, -15, 't=duration is exactly the last roll');
  const midPose = poseAt(zoomTrack, 1);
  assert.ok(midPose.fov > 40 && midPose.fov < 80, `fov interpolates, got ${midPose.fov}`);
  assert.ok(midPose.roll > -15 && midPose.roll < 15, `roll interpolates, got ${midPose.roll}`);
  // A pose that omits them falls back to the documented defaults, so existing tracks and
  // the beat map's plain waypoints keep working unchanged.
  const plainPose = poseAt(glide, 0);
  assert.strictEqual(plainPose.fov, MOTION_LIMITS.defaultFov, 'an omitted fov uses the documented default');
  assert.strictEqual(plainPose.roll, MOTION_LIMITS.defaultRoll, 'an omitted roll uses the documented default');
  // Distance must notice a fov-only change, or a glide that only zooms looks static.
  assert.ok(poseDistance({ ...plainPose, fov: 80 }, plainPose) > 0, 'a fov change registers as movement');
  assert.ok(poseDistance({ ...plainPose, roll: 20 }, plainPose) > 0, 'a roll change registers as movement');

  // --- word-timed cues ------------------------------------------------------
  const cue = { id: 's01_01', speaker: 'ren', start: 2, end: 6 };
  assert.strictEqual(timeToFrame(2, 24), 48, '2 s at 24 fps is frame 48');
  const hardSync = resolveCue(cue, 24, 0);
  assert.strictEqual(hardSync.triggerFrame, 48, 'zero lead lands on the line');
  assert.strictEqual(hardSync.triggerTime, 2, 'and at the same time');
  const windUp = resolveCue(cue, 24, 3);
  assert.strictEqual(windUp.triggerFrame, 45, 'a 3-frame lead fires 3 frames early');
  assert.ok(windUp.triggerTime < cue.start, 'the visual lands before the syllable');
  assert.strictEqual(resolveCue(cue, 24, 9).leadFrames, 3, 'an oversized lead is clamped, not honoured');
  assert.strictEqual(resolveCue(cue, 24, -4).leadFrames, 0, 'a negative lead is clamped to hard sync');
  assert.strictEqual(resolveCue({ ...cue, start: 0.02 }, 24, 3).triggerFrame, 0, 'a lead cannot go before frame 0');

  const cueValidation = validateCues([
    { id: 'a', speaker: 'ren', start: 0, end: 3 },
    { id: 'b', speaker: 'mei', start: 3, end: 5 },
    { id: 'c', speaker: 'ren', start: 7, end: 6 }
  ], 10);
  assert.strictEqual(cueValidation.ok, false, 'a line that ends before it starts is invalid');
  const overlap = validateCues([
    { id: 'a', speaker: 'ren', start: 0, end: 4 },
    { id: 'b', speaker: 'mei', start: 2, end: 6 }
  ], 10);
  assert.strictEqual(overlap.ok, false, 'two lines cannot claim the same mouth at once');
  assert.ok(overlap.problems[0].includes('overlaps'), 'the overlap is named, not just counted');
  assert.strictEqual(validateCues([{ id: 'a', speaker: 'ren', start: 0, end: 2 }], 10).ok, true, 'a clean cue list passes');

  // The viseme index must reproduce the prototype's arithmetic exactly.
  assert.strictEqual(visemeFrameIndex(0, 24, 912), 0, 't=0 is frame 0');
  assert.strictEqual(visemeFrameIndex(37.999, 24, 912), 911, 'the last instant clamps to the last frame');
  assert.strictEqual(visemeFrameIndex(100, 24, 912), 911, 'past the end clamps rather than overflowing');
  assert.strictEqual(visemeFrameIndex(0.0209, 24, 912), 1, 'the index rounds, as the rendered film did');

  // --- contact sheet --------------------------------------------------------
  const plan = planContactSheet(38, 24, { keyTimes: [14.6] });
  assert.strictEqual(plan.columns, CONTACT_SHEET_DEFAULTS.columns, 'the prototype default is six across');
  assert.strictEqual(plan.rows, CONTACT_SHEET_DEFAULTS.rows, 'and five down');
  assert.strictEqual(plan.intervalSeconds, 1.5, 'and one frame every 1.5 s');
  assert.ok(plan.frames.length >= 25, `38 s at 1.5 s is at least 25 frames, got ${plan.frames.length}`);
  assert.strictEqual(plan.frames[0].frame, 0, 'the sheet starts at frame 0');
  assert.strictEqual(plan.frames[plan.frames.length - 1].time, 38, 'and ends on the last instant');
  assert.ok(plan.frames.some((entry) => entry.label.includes('key')), 'an explicit key time is marked');
  const uniqueFrames = new Set(plan.frames.map((entry) => entry.frame));
  assert.strictEqual(uniqueFrames.size, plan.frames.length, 'no frame is sampled twice');
  assert.ok(sheetsRequired(plan) >= 1, 'a plan needs at least one sheet');
  const pages = sheetPages(plan);
  assert.strictEqual(
    pages.reduce((sum, page) => sum + page.length, 0),
    plan.frames.length,
    'every planned frame appears on exactly one sheet'
  );
  assert.ok(pages.every((page) => page.length <= plan.columns * plan.rows), 'no sheet overflows its grid');
  // The filter must sample the plan's own frames. `fps=1/interval` sampled the interval
  // midpoints (0.71 s, 2.21 s, ...), so explicit key times and the end frame never reached
  // the sheet a critic reviews.
  const filter = toFfmpegFilter(plan);
  assert.ok(filter.startsWith("select='"), `the filter selects frames explicitly, got: ${filter}`);
  for (const entry of plan.frames) {
    assert.ok(
      filter.includes(`eq(n\\,${entry.frame})`),
      `the filter must select planned frame ${entry.frame} (t=${entry.time}s)`
    );
  }
  assert.ok(filter.endsWith('scale=480:-1,tile=6x5'), `the tile geometry is unchanged, got: ${filter}`);
  const selectedCount = (filter.match(/eq\(n/g) || []).length;
  assert.strictEqual(selectedCount, plan.frames.length, 'exactly one select term per planned frame');
  // A key time and the end frame are the two things the interval grid could not express.
  const keyEntry = plan.frames.find((entry) => entry.label.includes('key'));
  assert.ok(keyEntry, 'the key frame is in the plan');
  assert.ok(filter.includes(`eq(n\\,${keyEntry.frame})`), 'the explicit key time is selected');
  const endEntry = plan.frames[plan.frames.length - 1];
  assert.ok(filter.includes(`eq(n\\,${endEntry.frame})`), 'the end frame is selected');
  assert.throws(() => toFfmpegFilter({ ...plan, frames: [] }), RangeError, 'an empty plan is refused, not emitted as a broken filter');

  // Pagination: ffmpeg writes one file per gridful only when the output name is numbered.
  // 38 s at 1.5 s is 26 frames and one 6x5 sheet holds 30, so a finer interval is what
  // actually produces a second page.
  const multiSheet = planContactSheet(38, 24, { intervalSeconds: 1, columns: 6, rows: 5 });
  assert.ok(sheetsRequired(multiSheet) > 1,
    `a 1 s grid over 38 s needs several sheets, got ${sheetsRequired(multiSheet)}`);
  assert.strictEqual(
    toFfmpegOutputPattern(multiSheet),
    'sheet-%02d.png',
    'a multi-sheet plan paginates with %02d'
  );
  assert.strictEqual(
    toFfmpegOutputPattern(multiSheet, 'contact', 'webp'),
    'contact-%02d.webp',
    'the pattern honours the caller base name and extension'
  );
  const singleSheet = planContactSheet(2, 24, { intervalSeconds: 1, columns: 6, rows: 5 });
  assert.strictEqual(sheetsRequired(singleSheet), 1, 'a short plan fits one sheet');
  assert.strictEqual(
    toFfmpegOutputPattern(singleSheet),
    'sheet.png',
    'a single-sheet plan takes no numbered suffix, so ffmpeg does not invent a sequence'
  );
  assert.throws(() => planContactSheet(10, 24, { intervalSeconds: 0 }), RangeError, 'a zero interval is rejected, not divided by');

  // --- determinism: the prototype forbids clock and random timing sources ---
  // Comments are stripped first, because the modules document the rule by naming
  // the forbidden calls; only executable text counts.
  const stripComments = (source) => source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const name of fs.readdirSync(SRC_DIR).filter((entry) => entry.endsWith('.ts'))) {
    const code = stripComments(fs.readFileSync(path.join(SRC_DIR, name), 'utf8'));
    for (const forbidden of ['Math.random', 'Date.now', 'setTimeout', 'setInterval', 'requestAnimationFrame']) {
      assert.ok(
        !code.includes(forbidden),
        `${name} must not use ${forbidden}: MOTION_PRIMITIVES.json forbids clock and random timing sources`
      );
    }
  }

  // --- packaging invariants -------------------------------------------------
  const manifest = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8'));
  assert.strictEqual(manifest.konoha.layer, 'primitives', 'a package with no dependencies is a primitives-layer package');
  assert.strictEqual(manifest.dependencies, undefined, 'the package must not add a dependency');
  assert.ok(fs.existsSync(path.join(SRC_DIR, 'index.ts')), 'the barrel exists');

  // --- ESM / browser packaging ---------------------------------------------
  // Without `type: module`, TypeScript's node16 resolution emits CJS and a browser cannot
  // import the package directly; without `exports` a consumer cannot resolve the entry at
  // all. Both are what made the package unusable outside this repo's own test.
  assert.strictEqual(manifest.type, 'module', 'the package is ESM, or tsc emits CJS for it');
  assert.strictEqual(manifest.main, 'dist/index.js', 'the compiled entry point is declared');
  assert.strictEqual(manifest.types, 'dist/index.d.ts', 'the compiled types entry point is declared');
  assert.ok(
    Array.isArray(manifest.files) && manifest.files.includes('dist/') && manifest.files.includes('src/'),
    'dist/ and src/ are included in published files'
  );
  assert.ok(manifest.exports && manifest.exports['.'], 'a "." export is declared');
  assert.strictEqual(manifest.exports['.'].types, './dist/index.d.ts', 'the export carries its compiled types');
  assert.strictEqual(manifest.exports['.'].import, './dist/index.js', 'the export carries its compiled ESM target');
  assert.strictEqual(manifest.exports['.'].default, './dist/index.js', 'the export carries its compiled default target');
  assert.ok(manifest.exports['./package.json'], 'package.json stays importable, as tooling expects');
  assert.ok(manifest.scripts && manifest.scripts.build, 'a build script exists so the package can be compiled');
  assert.ok(manifest.scripts.typecheck, 'a typecheck script exists');
  assert.ok(fs.existsSync(path.join(PKG_DIR, 'dist', 'index.js')), 'compiled packages/motion/dist/index.js must exist');
  assert.ok(fs.existsSync(path.join(PKG_DIR, 'dist', 'index.d.ts')), 'compiled packages/motion/dist/index.d.ts must exist');

  const rootManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(
    Array.isArray(rootManifest.files) &&
      rootManifest.files.includes('packages/motion/package.json') &&
      rootManifest.files.includes('packages/motion/dist/**/*.js') &&
      rootManifest.files.includes('packages/motion/dist/**/*.d.ts'),
    'root package.json files must publish packages/motion manifest and dist outputs'
  );

  // Node CJS require() compatibility check against built workspace package.
  const cjsResolved = require('@konoha/motion');
  assert.strictEqual(typeof cjsResolved.trackFromWaypoints, 'function', 'CJS require(@konoha/motion) exposes trackFromWaypoints');
  assert.strictEqual(typeof cjsResolved.planContactSheet, 'function', 'CJS require(@konoha/motion) exposes planContactSheet');
  assert.strictEqual(typeof cjsResolved.resolveCues, 'function', 'CJS require(@konoha/motion) exposes resolveCues');
  assert.strictEqual(cjsResolved.MOTION_LIMITS.defaultFps, 24, 'CJS require(@konoha/motion) exposes MOTION_LIMITS');
  // The emit settings are what actually keep it ESM for a browser.
  const buildConfig = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'tsconfig.build.json'), 'utf8'));
  assert.strictEqual(buildConfig.compilerOptions.module, 'es2022',
    'the build emits ESM modules, not CJS');
  assert.ok(
    ['bundler', 'node16', 'nodenext'].includes(buildConfig.compilerOptions.moduleResolution),
    'the module resolution can see the package exports map'
  );
  assert.ok(fs.existsSync(path.join(PKG_DIR, 'tsconfig.json')), 'the package typechecks against its own tsconfig');

  const tsconfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.json'), 'utf8'));
  assert.ok(
    tsconfig.include.some((pattern) => pattern.includes('packages/motion/src')),
    'packages/motion is in the typecheck include list, or `pnpm typecheck` would skip it'
  );
  const lockfile = fs.readFileSync(path.join(ROOT, 'pnpm-lock.yaml'), 'utf8');
  assert.ok(lockfile.includes('packages/motion: {}'), 'the workspace importer is in the lockfile or --frozen-lockfile fails');

  Promise.resolve()
    .then(() => import('@konoha/motion'))
    .then((esmResolved) => {
      assert.strictEqual(typeof esmResolved.poseAt, 'function', 'ESM import(@konoha/motion) exposes poseAt');
      assert.strictEqual(typeof esmResolved.validateGlide, 'function', 'ESM import(@konoha/motion) exposes validateGlide');
      console.log('test_motion_package: all assertions passed (compile, glide, impacts, camera fov/roll, cues, contact sheet, pagination, determinism, packaging)');
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
} finally {
  fs.rmSync(outRoot, { recursive: true, force: true });
}
