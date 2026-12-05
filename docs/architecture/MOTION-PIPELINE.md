# Motion pipeline — `@konoha/motion`

Status: Active runtime primitives integrated into `src/mcp/three_asset/threlte_video_renderer.ts`. Pure deterministic time functions are extracted into the workspace package while browser rendering and FFmpeg execution stay in the adapter/renderer layer.

## What this is

`packages/motion/` holds the deterministic hyperframe timeline primitives extracted from
Konoha's standalone anime-film hyperframe pipeline: camera evaluation, cue timing, and
keyframe review planning. Written in TypeScript with **no dependencies**, it sits in the
`primitives` layer (ADR-0001).

It renders nothing. There is no browser, no ffmpeg, no GSAP, and no clock.

## The three rules it enforces

These are the prototype's rules, taken from `MOTION_PRIMITIVES.json`,
`BEAT_MAP_ALL.json` and the external `contact-sheet.sh`, not invented here.

| Rule | Constant | What it rejects |
|---|---|---|
| Continuous camera glide | `MOTION_LIMITS.maxStaticHoldFrames = 4` | a run of 4+ consecutive frames where the pose does not move — a dead frame |
| Word-timed cues | `MOTION_LIMITS.maxCueLeadFrames = 3` | a visual trigger more than 3 frames ahead of the spoken line; a lead is clamped, never honoured beyond 3 |
| Frame rate | `MOTION_LIMITS.defaultFps = 24` | every scene in the beat map and every viseme table is 24 fps |

Two further invariants are asserted rather than documented: no module may use
`Math.random`, `Date.now`, `setTimeout`, `setInterval` or
`requestAnimationFrame` (the prototype's `forbidden_timing_sources`), and cue
lines may not overlap, because two viseme streams would both claim the mouth.

## API

```ts
import {
  trackFromWaypoints, poseAt, validateGlide,
  resolveCue, validateCues, visemeFrameIndex,
  planContactSheet, sheetPages, toFfmpegFilter
} from '@konoha/motion';

const track = trackFromWaypoints([
  [0, [0, 2, 12], [0, 1, -10]],
  [4, [2, 2.2, 9], [0.4, 1.1, -6]],
  [8, [-1, 2.6, 8], [0.2, 1.2, -2]]
], { fps: 24, impacts: [{ at: 0.5, amplitude: 0.4, decaySeconds: 0.8 }] });

validateGlide(track);            // { ok: true, frames: 192, violations: [] }
poseAt(track, 2.4);              // { position, target } — same input, same pose, always

resolveCue({ id: 's01_01', speaker: 'ren', start: 2, end: 6 }, 24, 3);
// { triggerFrame: 45, triggerTime: 1.875, leadFrames: 3, ... }

planContactSheet(38, 24, { keyTimes: [14.6] });
toFfmpegFilter(plan);            // 'fps=1/1.5,scale=480:-1,tile=6x5'
```

`poseAt` clamps outside the track instead of extrapolating, keeping any frame index past
the end defined. `resolveCue` clamps an out-of-range lead rather than throwing because a model
slot caller expects a safe clamp. `planContactSheet` throws `RangeError` on zero.

## Integration in `threlte_video_renderer.ts`

`src/mcp/three_asset/threlte_video_renderer.ts` integrates `@konoha/motion` hyperframe primitives into the `sai_visual_render` stage (`renderEpisodeWithThrelte`):
- `buildEpisodeContactSheetPlan` builds deterministic review contact-sheet sampling plans from episode shots, beats, and cues.
- `buildEpisodeCameraTrack` compiles `AnimeStorySpec` camera rails and impacts into a validated `@konoha/motion` camera track.
- `evaluateEpisodeCameraPose` evaluates deterministic camera position, look-at target, FOV, and roll at frame time without wall-clock jitter.
- `validateEpisodeMotion` verifies camera glide continuity (`MOTION_LIMITS.maxStaticHoldFrames`) and cue-lead bounds (`MOTION_LIMITS.maxCueLeadFrames`) before encoding.

## What did not come across

| External hyperframe artefact | Why not |
|---|---|
| `shinobi_90s/` (7.0 GB of PNG, audio, poses) | assets, not code; they do not belong in the repository |
| `vendor/three.module.min.js`, `gsap.min.js` | Konoha already depends on `three@0.187.0`; a vendored copy is a second version to keep in sync |
| `renders/*.mp4`, `scene01.html`, GSAP master timelines | render output and markup, not reusable primitives |
| `build_all_audio.mjs`, `render_scene.mjs`, `qa_verify.mjs` | they shell out to ffmpeg, Piper and Playwright; the port keeps the review *plan*, not the encoder |
| `playwright-core` dependency | Konoha uses `@playwright/test`, which is already installed |

## Verification

`tests/test_motion_package.ts` compiles the package with the repository's own
`tsc` into a temp directory and then exercises the emitted code, so a type error
fails both there and in `pnpm typecheck`. It asserts the three rules, the pose
clamping and determinism, impact decay leaving no residue, cue clamping and
overlap detection, the viseme index arithmetic that produced the rendered film,
the contact-sheet geometry and its ffmpeg filter, the determinism rule, and the
packaging invariants (layer, no dependencies, `tsconfig` include, lockfile
importer).

`pnpm typecheck` covers the same sources in CI's `checks` job.
