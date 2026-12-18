---
name: yamanaka-skill/motion-direction-and-storyboarding
description: Creative brief framing, story intent, visual language, storyboard and shot planning, continuity checklists, motion-language specifications, reduced-motion discipline, and lightest-renderer selection for Yamanaka's zero-Blender pure-script and headless Forma 3D pipelines.
---

# Motion Direction & Storyboarding

Use this reference before generating `2d_image`, `2d_video`, `3d_image`, `3d_video`, `anime_story`, `five_role_film`, or `arena_combat` deliverables. Lock story intent, visual language, shot plan, and renderer choice before writing scene scripts or invoking FFmpeg.

## 1. Hard Pipeline Constraints

- **Zero Blender dependency**: Do not reference Blender, `.blend` files, or `dcc-mcp-blender` anywhere in briefs, shot plans, or scripts.
- **Zero Remotion / After Effects dependency**: Do not design pipelines around Remotion compositions, `.aep` templates, or proprietary GUI timelines.
- **Headless deterministic execution**: Every deliverable runs purely from versioned scripts through `@konoha/motion`, `@napi-rs/canvas`, Threlte WebGL2 + Playwright `__renderFrame`, headless **Forma 3D** (`forma-3d` / `forma-mcp`) with `three` + `manifold-3d` fallback, and FFmpeg MP4 muxing.

## 2. Creative Brief Intake

Complete every field before building shots so art direction stays coherent:

| Field | Required Specification | Example |
|---|---|---|
| Objective | Single observable outcome the visual must achieve | Explain orbital station dock sequence in 15s |
| Audience & context | Viewer familiarity, screen size, sound-on vs muted autoplay | Engineers on desktop web hero, muted loop |
| Story intent | Emotional arc + single takeaway sentence | Tension of approach -> precision calm of lock |
| Output mode & format | `2d_image`, `2d_video`, `3d_image`, `3d_video`, or anime story; resolution, fps, codec | `1920x1080`, `24fps`, H.264 MP4 + WebP poster |
| Duration & aspect ratio | Exact seconds/frames, `16:9` / `9:16` / `1:1` / `4:5` | `12s` (`288` frames at `24fps`), `16:9` |
| Art direction profile | One of `CREATIVE_ART_STYLES` or custom palette + lighting spec | `makoto_shinkai`, warm dusk key vs cool sky fill |
| Audio plan | Silent/muted, narration, SFX stems, BGM BPM, loudness target | 4-stem WAV, EBU R128 `-16 LUFS` |
| Reduced-motion fallback | Static poster frame, alt description, optional low-motion cut | Frame `072` exported as `poster.png` |
| Hard exclusions | Disallowed assets, brand/IP limits, zero-Blender/zero-Remotion rule | CC0/CC-BY refs only via `konoha.image_search` |

## 3. Story Intent & Visual Language

1. **One narrative promise per piece**: Cut secondary plots, decorative transitions, and redundant camera moves that do not reinforce the core takeaway.
2. **Three-act micro-structure** (scales from 4s loops to 90s shorts):
   - **Beat 1 — Hook / Establish (15-25%)**: Clear silhouette, environment, scale, and visual mood inside the first `1-2s`.
   - **Beat 2 — Escalation / Turn (50-60%)**: Motion contrast, focal reveal, mechanism demonstration, or dramatic angle shift.
   - **Beat 3 — Resolution / Hold (20-25%)**: Clean final composition held long enough to register the subject, title, or seamless loop seam.
3. **Visual language sheet**:
   - **Shape language**: Angular/hard-surface (precision, tension) vs organic curves (warmth, calm) vs balanced chamfers (tactile realism).
   - **Palette & value key**: Anchor 1 dominant atmospheric hue, 1 supporting temperature, and 1 restrained accent; verify silhouette reads clearly in grayscale before adding color effects.
   - **Motif system**: Reuse 1-2 recurring geometric or lighting motifs (horizon glow line, rim-light sweep, ink contour weight) across all shots to unify the sequence.
   - **Style-profile alignment** (`CREATIVE_ART_STYLES` in `src/workflow/yamanaka/creative_studio.ts`):
     - `makoto_shinkai`: Luminous twilight gradient, crisp cloud rims, directional god-rays, restrained flare.
     - `ghibli_painterly`: Warm gouache value blocks, lush layered flora, soft sunlit haze.
     - `cyberpunk_noir`: High-contrast rain/wet specular planes, deep shadows, disciplined dual-tone practicals.
     - `ukiyo_e_ink`: Sumi-e contour weight variation, mineral flat pigment washes, subtle washi texture.
     - `dark_fantasy_cel`: Stepped chiaroscuro cel bands, strong crimson/amber rim separation, sparse embers.
     - `synthwave_vector`: Crisp geometric horizon perspective, banded sunset tones, clean grid depth.
     - `surrealist_dreamscape`: Monumental floating primitives with micro-bevels, calm impossible scale, atmospheric fog.

## 4. Storyboard & Shot Planning

Build a **beat sheet** first (narrative beats + audio moments), then expand into a deterministic **shot list** and **contact sheet** (`buildEpisodeContactSheetPlan` in `@konoha/motion`).

### Canonical Shot Table Template
| Shot ID | Frames (`24fps`) | Duration | Scale / Lens | Camera Move | Subject Action | Transition In / Out | Audio / Beat Cue | Renderer |
|---|---|---|---|---|---|---|---|---|
| `S01` | `000-071` | `3.0s` | WS, `28mm` equiv | Slow push-in (`1.00 -> 1.08`) | Dust drift, distant lantern pulse | Fade-in `12f` / Match cut | Bed swell at `f000` | Multi-plane 2D |
| `S02` | `072-167` | `4.0s` | MS, `50mm` equiv | Lateral track right | Hero silhouette turns, cloak lag | Match cut / Whip pan `6f` | Voice cue `f084` | Threlte WebGL2 |
| `S03` | `168-287` | `5.0s` | CU -> 3/4 Hero | Eased orbital settle | Key rim sweep, quiet final hold | Settle / Seamless loop or fade `18f` | Impact hit `f168` | Forma 3D |

### Continuity Checklist
- **180-degree / screen-direction rule**: Maintain consistent left-to-right or right-to-left travel vectors across cuts unless a deliberate neutral angle bridges the axis flip.
- **Scale & proportion continuity**: Lock character height, prop bounds, and horizon line ratio across consecutive shots.
- **Lighting & palette continuity**: Keep key-light azimuth and color temperature consistent inside the same location/time-of-day.
- **Loop continuity** (for web hero loops): Match frame `N-1` velocity, particle phase, and camera pose smoothly into frame `0` (zero position jump or brightness pop).
- **Safe margins**: Keep essential titles, focal faces, and hero silhouettes inside the inner `85%` action-safe / `80%` title-safe frame across crop ratios.

## 5. Motion-Language Specification

Define explicit reusable rules once per project instead of inventing curves per shot:

1. **Timing units**: Author cuts and cues in **integer frames** at the project canonical framerate (`24fps` default in `@konoha/motion` `MOTION_LIMITS.defaultFps`, or `30fps`/`60fps` when required for high-speed UI/turntable capture) and log millisecond equivalents (`1 frame @ 24fps = 41.67 ms`).
2. **Deterministic `@konoha/motion` constraints**:
   - `maxStaticHoldFrames = 4` during active animated shots unless an intentional dramatic hold/end-card is declared.
   - `maxCueLeadFrames = 3` maximum lead tolerance between visual impact cues and audio hits.
   - Zero `Math.random()` or wall-clock `Date.now()` inside frame evaluation; derive every motion value deterministically from `(frameIndex, fps, seed)`.
3. **Easing vocabulary** (assign meaning, do not mix randomly):
   - **Expo-out / crisp settle**: `cubic-bezier(0.16, 1, 0.3, 1)` — arrivals, title cards, hero snaps.
   - **Symmetric S-curve**: `cubic-bezier(0.45, 0, 0.55, 1)` — camera dollies, orbital transitions between holds.
   - **Spring settle**: Damped spring (`zeta` ~ `0.72-0.85` crisp, `0.95-1.0` critically damped) — physical props, mechanical latches, weighted UI callouts.
   - **Stepped cadence (on twos/threes)**: Hold pose for `2` or `3` frames at `24fps` for hand-drawn anime impact and stylistic punch.
   - **Linear**: Reserve strictly for continuous constant-velocity loops (360-degree inspection turntables, endless conveyor/horizon scrolls, progress sweeps).
4. **Motion hierarchy** (4 layers max):
   - **Tier 1 — Hero action**: Highest contrast, fastest peak velocity, drives eye direction.
   - **Tier 2 — Secondary follow-through**: Cloth, foliage, sparks, reflection sweeps trailing Tier 1 by `2-6` frames.
   - **Tier 3 — Ambient life**: Subtle cloud drift, atmospheric grain, breathing light (`5-15%` amplitude).
   - **Tier 4 — Static anchor**: Stable ground plane, framing marks, legible typography during read windows.
5. **Transition grammar**: Hard cut (default for energy and clarity), match cut (shared shape/velocity), motivated whip pan (`4-8` frames with directional smear), dissolve (`12-24` frames for time passage only). Ban unmotivated spinning/glitch/zoom transitions.
6. **Hold discipline**: Give viewers time to decode complex silhouettes and text before cutting or reversing motion. A purposeful quiet hold with subtle ambient breathing beats nonstop jitter.
7. **Reduced-motion constraint**: Every video/3D asset ships a composed static `poster.png` (or WebP/AVIF) representing the peak readable frame so `prefers-reduced-motion: reduce` users see the complete message without motion sickness or blank canvas.

## 6. Lightest-Renderer Selection Rubric

Choose the lightest deterministic pipeline that satisfies the brief. Never spin up a 3D engine for flat editorial art, and never fake geometric depth when true orbital parallax is required:

| Use Case | Lightest Approved Pipeline | Primary Artifacts | Why It Fits |
|---|---|---|---|
| Static poster, illustration, emblem, layered art | Procedural SVG (`<= 256 KB`) + `@napi-rs/canvas` (`2d_image`) | `artwork.svg`, `artwork.png`, `creative_script.json` | Zero GPU/browser boot, crisp vector edges, instant iteration |
| Short parallax loop, kinetic title, mood piece | Keyframed multi-plane SVG/canvas + FFmpeg (`2d_video`) | `video.mp4`, `poster.png`, `creative_script.json` | Fast CPU encode, clean alpha/depth layering, deterministic timing |
| Multi-shot 2D anime story, 5-role film, camera-tracked episode | `@konoha/motion` + Threlte WebGL2 + Playwright `__renderFrame` + FFmpeg | `episode.mp4`, stem WAVs, contact sheet | Unifies camera tracks, contact-sheet QA, 4-stem audio sync, and shaders |
| Watertight product/prop hero render (`.glb` + studio still) | Headless Forma 3D `forma-3d eval --scene --strict` (`3d_image`, `three` + `manifold-3d` fallback) | `render_3d.png`, `model.glb`, `scoreSpec` | True PBR lighting, verified manifold geometry, zero GUI |
| 360-degree orbital showcase or scroll-ready `.glb` turntable | Headless Forma 3D orbital frames + FFmpeg (`3d_video`, `three` + `manifold-3d` fallback) | `turntable_3d.mp4`, `render_3d.png`, `model.glb` | Consistent silhouette/PBR across all azimuths, directly reusable in web hero |

### Anti-Overkill Checks
- If the shot only needs 2D camera zoom/pan over layered plates, use `2d_video`, not `3d_video`.
- If a web app only needs a static card visual, ship `2d_image` or `3d_image` + poster, not an autoplay video.
- Always record `blender_used: false` and the chosen backend (`forma_3d_headless`, `forma_3d_three_fallback`, `threlte_webgl2`, or `pure_script_2d`) in output metadata.

## Attribution & Provenance

This document is an original Konoha-authored motion direction reference tailored to Yamanaka's zero-Blender, headless pipelines. Creative-brief, storyboard, and motion-language rubric concepts were selectively adapted from `frankxai/awesome-motion-design-agent-skills` at commit `f34fb2581199634686df6df53e3093fc92f53b95` (CC0-1.0) and `iart-ai/motion-design-skills` at commit `1af52293e16d104cf95e2f56f8b13b73a1e5d476` (MIT License, Copyright (c) 2026 iart.ai). No Remotion code, templates, or Blender workflows were copied.
