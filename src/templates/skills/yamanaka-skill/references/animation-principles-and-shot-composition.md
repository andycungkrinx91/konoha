---
name: yamanaka-skill/animation-principles-and-shot-composition
description: Applied animation craft for deterministic pure-script 2D/3D rendering — timing and spacing, anticipation, follow-through, staging, camera language, lighting, motion restraint, 2D anime compositing with audio sync, and 3D PBR spatial storytelling.
---

# Animation Principles & Shot Composition

Pair this reference with `yamanaka-skill/motion-direction-and-storyboarding` and `yamanaka-skill/production-pbr` when authoring keyframes, camera splines, SVG layers, shaders, or Forma 3D studio scenes. All rules apply to zero-Blender, headless deterministic pipelines (`@konoha/motion`, `@napi-rs/canvas`, Threlte WebGL2, Forma 3D, `three` + `manifold-3d`, and FFmpeg).

## 1. Timing, Spacing & Easing

- **Timing** sets *how many frames* an action occupies (weight, urgency, mood).
- **Spacing** sets *where the object sits on each frame* (acceleration, energy, surface friction).
- **Practical frame budgets at `24fps`**:
  - Micro-accent / impact flash / eye blink: `2-4` frames (`83-167 ms`).
  - Snappy mechanical latch / whip reveal: `6-10` frames (`250-417 ms`).
  - Character gesture / headline settle / card drift: `12-20` frames (`500-833 ms`).
  - Calm establishing camera push or dissolve: `24-72` frames (`1.0-3.0 s`).
  - Reading hold for short title line (`<= 6` words): minimum `36-48` frames (`1.5-2.0 s`) after settle.
- **Spacing discipline**:
  - Heavy mass accelerates slowly out of rest (tight initial spacing, wide mid-travel spacing) and needs decisive deceleration on stop.
  - Light objects (sparks, paper, dust) respond abruptly and bleed speed through drag curves.
  - Anime **on twos** (`12` unique poses/s inside a `24fps` container) produces crisp stylized energy for character motion; keep camera pans **on ones** (`24` or `30/60` updates/s) to avoid judder.

## 2. Anticipation, Overshoot & Settle

1. **Anticipation**: Telegraph meaningful movement with a brief counter-move (`3-6` frames, `5-15%` opposite displacement, slight squash or crouch) so the viewer expects the direction before peak velocity arrives. Skip anticipation only on sudden shocks or mechanical triggers where surprise is intentional.
2. **Arcs**: Natural limbs, cameras, and flying debris travel along smooth arcs (quadratic/cubic Bezier or Catmull-Rom splines), not rigid straight-line segments. Reserve pure linear axes for industrial rails and precision sliders.
3. **Overshoot & settle**: Pass the resting mark by `2-8%`, reverse briefly once, and damp cleanly into stillness. Multiple visible bounces signal comic rubberiness; zero overshoot feels robotic unless deliberately engineered for precision instruments.
4. **Slow-in / slow-out asymmetry**: Arrivals usually look more confident with a sharper start and longer cushioned landing (`ease-out` / expo-out) than a sluggish start.

## 3. Follow-Through, Overlapping Action & Secondary Motion

Never start and stop every element on the exact same frame:

- **Phase-offset chains**: Drive torso/chassis first (`+0f`), shoulders/wings (`+2f`), cloak/hair/cables (`+3..+6f`), trailing particles/glow (`+4..+8f`).
- **Drag & whip**: Flexible elements trail behind the parent tangent during acceleration and swing forward past equilibrium when the parent halts.
- **Subtle environmental coupling**: A heavy landing triggers slight dust expansion, localized camera micro-shake (`2-4` frames, decaying exponentially), and faint rim-light dust bounce — never a global jitter loop lasting seconds.
- **Restraint check**: Secondary motion must reinforce mass and direction, never draw attention away from the focal silhouette.

## 4. Staging & Visual Hierarchy

Apply the **one-read-per-beat** rule: each beat delivers one unmistakable focal idea.

1. **Silhouette test**: Fill the hero shape solid black against solid white. If its pose, action, or product function reads clearly without surface textures, staging works.
2. **Four-channel focal contrast**: Direct attention using controlled separation in:
   - **Value** (brightest/darkest local contrast at the focal zone),
   - **Edge sharpness** (crisp foreground detail vs softer distant haze),
   - **Saturation** (reserve highest chroma for focal accents, not full backgrounds),
   - **Motion** (moving subject against quieter ground, or sudden stillness in a busy scene).
3. **Composition anchors**: Use rule-of-thirds intersections for asymmetric narrative framing, centered symmetry for monumental emblems/product reveals, and leading lines (roads, cables, light shafts, architectural ribs) converging near the action zone.
4. **Negative space & breathing room**: Keep at least `25-40%` visually calm canvas around hero objects and text so compressed MP4 frames stay crisp instead of turning noisy.

## 5. Camera Language

Choose shot scale and focal-length equivalents to match narrative intent:

| Shot Scale | Equiv. Focal Length | Typical Use | Composition Guard |
|---|---|---|---|
| Extreme Wide (EWS) | `18-24mm` | World scale, floating islands, sky drama | Anchor tiny hero via value contrast or leading lines |
| Wide (WS) | `28-35mm` | Spatial layout, two-subject blocking, parallax | Keep horizon off dead center unless intentional |
| Medium (MS) | `45-55mm` | Natural action, upper-body performance, hero object | Preserve headroom and gaze/travel lead room |
| Close-Up (CU) | `70-85mm` | Material craftsmanship, face emotion, bevel highlights | Shallow background blur/haze to prevent clutter |
| Extreme Close-Up (ECU) | `100mm+` | Optical lens, engraving, key mechanism cue | Hold steady with micro-push so detail reads clearly |

### Camera Move Discipline
- **Dolly / push-in**: Builds focus or intimacy (prefer translating camera position over flat digital zoom when 3D/multi-plane depth exists).
- **Truck / lateral parallax**: Reveals spatial layers; keep angular velocity modest (`<= 12 deg/s` pan comfort ceiling for prolonged holds) to reduce judder and motion sickness.
- **Orbital turntable**: Smooth constant azimuth (`360 deg` over `6-10 s`) for inspection reels, or eased `60-120 deg` arc for cinematic hero reveals.
- **Rack focus / depth pull**: Shift focus plane deliberately from foreground cue to hero subject to hand off attention without cutting.
- **Rule of one dominant move**: Avoid stacking dolly + pan + roll + zoom + shake simultaneously unless executing a brief motivated impact beat.

## 6. Lighting & Atmospheric Separation

1. **Three-point + practical foundation**:
   - **Key light** (`30-60 deg` off camera axis, elevated `20-45 deg`): Defines form, surface plane breaks, and cast shadow direction.
   - **Fill light** (`25-40%` of key energy, cooler or ambient-matched): Opens shadow detail without flattening contrast.
   - **Rim / backlight** (behind subject opposite key): Carves silhouette cleanly off dark or busy backdrops.
   - **Practical / emissive accents**: Local pools of motivated light (lanterns, control panels, slit optics) tied directly to visible fixtures.
2. **Color-temperature split**: Pair warm key with cool fill (or cool moonlight key with warm practical accent) to separate lit planes from shadow volumes cleanly.
3. **Atmospheric perspective**: Step distant planes toward background fog/sky hue with lower contrast and softer edges so foreground, midground, and sky read instantly without outline clutter.
4. **Highlight protection**: Roll off specular highlights smoothly (`ACESFilmicToneMapping` or equivalent tone curve) so chrome/glass rims sparkle without large clipped pure-white blobs.

## 7. Motion Restraint & Readability

- **Earn every moving pixel**: If removing a wobble, particle emitter, or ambient pulse improves clarity, remove it.
- **Text reading budget**: Allow `~250-300 ms` per word plus `400 ms` settle buffer before fading captions or overlays out; never sweep titles quickly during heavy camera motion.
- **Anti-noise pairing**: High-speed action cuts rely on quiet resting shots immediately before or after to preserve rhythmic contrast.
- **Flash & strobe safety**: Keep high-contrast full-frame flashes strictly below `3` flashes per second (WCAG `2.3.1` general flash threshold) and keep brief anime impact frames (`1-2` frames) isolated rather than strobing.

## 8. 2D Motion Graphics, Anime Compositing & Audio-Video Sync

1. **Multi-plane parallax ratios** (relative to camera lateral shift `1.0x`):
   - Deep sky / moon / horizon gradient: `0.00-0.10x`
   - Far mountains / distant skyline: `0.15-0.30x`
   - Midground architecture / trees: `0.40-0.65x`
   - Hero action plane: `1.00x`
   - Foreground framing silhouettes / bokeh / dust: `1.20-1.60x`
2. **Cel-compositing stack** (back to front):
   - Sky & horizon plate -> far atmospheric wash -> midground line/flat -> cast shadow plane -> hero base fill -> clipped stepped shadow + bounced fill -> specular/rim highlight -> crisp tapered ink contour -> atmospheric dust/light rays -> restrained vignette/grain.
3. **Impact frames & speed lines**:
   - Place speed lines radially converging behind the focal vector, leaving the silhouette center clean.
   - Reserve inverted high-contrast impact frames (`1-2` frames) for peak collisions only, paired with crisp settle frames right after.
4. **Beat-synced audio-video muxing** (FFmpeg):
   - Lock visual cuts and impact keyframes to exact audio transients within `+/- 1-2` frames (`@konoha/motion` enforces `maxCueLeadFrames = 3`).
   - Mix 4-stem audio (`voices`, `combat_sfx` / primary SFX, `energy_sfx` / ambience, `bgm`) using `adelay` + `amix` + EBU R128 loudness normalization so dialogue stays intelligible above music/SFX.
   - Always check audio/video duration drift (`<= 1` frame) and clean tail fade-out (`6-12` frames) to avoid MP4 click/pop endings.

## 9. 3D Camera, Turntable & PBR Spatial Storytelling

Apply alongside `yamanaka-skill/production-pbr` (`scoreSpec >= 80%`, zero Roblox policy, watertight manifold):

1. **Establishing hero angle**: Start showcase shots at a three-quarter view (`35-45 deg` azimuth, `15-25 deg` elevation) so front, side, and top silhouette planes read simultaneously.
2. **Ground contact & scale cues**: Seat model bases flush (`y >= -0.01`) with a grounded contact shadow or soft studio cyclorama sweep — floating geometry breaks perceived mass immediately.
3. **Turntable framing**: Compute bounding-box radius + field-of-view margin (`15-25%` padding around worst-case diagonal rotation) so appendages never clip the frame edge at any azimuth.
4. **PBR surface storytelling**:
   - Sweep a softbox key or subtle environment rotation so viewers read roughness variation (`std_dev >= 0.08`) and dielectric-vs-metallic contrast (`MeshPhysicalMaterial`) dynamically across bevels.
   - Use 2-3 segment micro-chamfer bevels on hard edges so rim highlights catch crisp specular lines instead of razor-aliased 90-degree seams.
5. **Pre-animation geometry verification**: Confirm watertight manifold (`0` non-manifold edges, `0` self-intersections) and clean hierarchy before rendering multi-frame turntable sequences (`forma-3d eval --scene --strict`, with deterministic `three` + `manifold-3d` fallback when `forma-3d` is absent).

## 10. Pre-Delivery Visual QA Checklist

- [ ] **Contact sheet check**: Inspect opening, midpoint, peak-action, cut-transition, and closing frames (`buildEpisodeContactSheetPlan`) before full FFmpeg encode.
- [ ] **Silhouette & contrast check**: Focal subject reads cleanly at thumbnail scale (`25%` size) and in grayscale.
- [ ] **Hold & judder check**: No accidental dead-freeze frames beyond beat plan; camera moves stay smooth without frame-drop stutter.
- [ ] **Audio sync check**: Peaks align to visual hits within `<= 3` frames; no clipping or abrupt end clicks.
- [ ] **3D integrity & fallback**: `blender_used: false`, watertight `.glb` verified (`scoreSpec >= 80%`), zero edge clipping across 360-degree sweep.
- [ ] **Reduced-motion poster**: Static `poster.png` matches the key story beat cleanly and remains crisp for `prefers-reduced-motion: reduce`.
