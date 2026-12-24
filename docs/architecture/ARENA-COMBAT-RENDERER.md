# Arena-combat renderer (2D anime)

Config-driven 90-second duel for Yamanaka's anime story pipeline. A declarative spec goes in;
SVG frames, a WAV and an exact ffmpeg command come out. Nothing here renders through a photo
model, and no canonical character art is used.

- Code: `src/workflow/yamanaka/arena_combat/` (`schema.ts`, `svg.ts`, `audio.ts`, `pipeline.ts`, `write.ts`)
- Example config: `arena_combat/examples/jinwoo-vs-naruto-90s.json`
- Runner: `scripts/render_arena_combat.ts`
- Test: `tests/test_yamanaka_arena_combat.ts`

## Interface for Yamanaka

```bash
# 1. build the compiled output once
pnpm build:ts

# 2. prepare the render into a directory of your choosing
node scripts/render_arena_combat.ts \
  src/workflow/yamanaka/arena_combat/examples/jinwoo-vs-naruto-90s.json \
  .konoha/tmp/arena-duel

# 3. encode (needs ffmpeg + the GPU you own)
cd .konoha/tmp/arena-duel && sh render.sh
```

Step 2 prints JSON with every artefact path and the `next` command. It refuses an invalid
spec and lists every problem at once rather than failing at frame 1800.

Output of one run:

| Artefact | Content |
| --- | --- |
| `frames/frame_NNNNN.svg` | one standalone SVG per frame, 2160 files for 90 s at 24 fps |
| `voices.wav` | stereo 44.1 kHz stem; a cue window is filled only when the cue names a `voiceFile` |
| `combat_sfx.wav` | stereo stem: strike, impact, guard and knock-out transients |
| `energy_sfx.wav` | stereo stem: dash and recover sweeps, panned by the fighter's side |
| `bgm.wav` | stereo stem: arpeggio bed, kick on the beat, intensity rising across the film |
| `mix.wav` | the four stems summed with `STEM_GAINS`, soft-limited to 0.95 |
| `mix.sh` | rebuilds `mix.wav` from the stems; edit a volume there to rebalance |
| `render-manifest.json` | storyboard panels, shots, seams, review frames, art sources, stems, voice cues, encode command |
| `contact-sheet.svg` | every review frame tiled with its shot, camera and zoom label |
| `voice-cues.json` | speaker, start, end, pitch shift, Japanese line, and the voice-gap note |
| `render.sh` | the ffmpeg command that muxes `frames/` with `mix.wav`, ready to run |

All four stems are exactly the film length (90 s × 44 100 frames × 2 channels), so they drop
onto a timeline aligned without trimming. Mixing is not baked in: `mix.sh` re-sums the stems
with named gains, and `STEM_GAINS` in `audio.ts` is the default balance.

## Config contract

`ArenaCombatSpec`, validated by `validateArenaCombatSpec`:

| Field | Rule |
| --- | --- |
| `version` | must be `"4.0"` |
| `biome` | must be `"arena_combat"` |
| `fps`, `totalFrames` | positive integers; 90 s at 24 fps is `2160` |
| `width`, `height` | positive; the example is 1920x1080 |
| `aiImageGeneration` | must be `false` |
| `fighters[]` | at least two; `id` lower_snake_case and unique; `palette` four `#rrggbb` colours; `scale > 0`; `homeX` inside (0, 1); `pitchShift` within 0.5..2 |
| `shots[]` | contiguous from frame 0 to `totalFrames`, no gap or overlap |
| `beats[]` | `actor` must be a fighter; `end > start`; inside the film; no overlap per actor |
| `cues[]` | `speaker` must be a fighter; inside the film; no overlap between cues; `ja` is the Japanese line; optional `voiceFile` places a PCM16 WAV in the voices stem |
| `beats[].sound` | `combat`, `energy` or `none`; defaults from the action via `beatSoundFor` |
| `storyboard[]` | optional, but when present it must number panels 1..N, cover the film end to end with no gap, and name a scene and an action per panel |

## Art-source policy

`resolveFighterArt` decides where a fighter's art comes from, and it only honours a
canonical-art claim when the fighter declares `editableCanon: true` **and** a licence that
permits a derivative (`cc0-1.0`, `public-domain`, `cc-by-2.0`, `cc-by-4.0`). Otherwise it
returns `procedural_svg` with a reason: `no_editable_canonical_art` or
`licence_not_permitted`.

No editable canonical Sung Jinwoo or Naruto artwork is held, so both fighters in the shipped
config are `procedural_svg` rigs, and the manifest records that. Licensed photographic
references (see `references/duck-art-docket.json` for the reference-stage pattern) inform
anatomy and palette only; they are never embedded in a frame.

## Storyboard-led progression

`storyboard[]` is the scene authority. The shipped config carries the ten panels of the
supplied storyboard: arena establish, monarch enters, shinobi enters, face-off, shadow dash,
counter exchange, energy clash, big impact, finisher, aftermath: nine seconds each, covering
0 to 90 s. Each panel names its scene, its drawn action and its Japanese line, and the manifest
repeats that list with the frame range each panel occupies, so a reviewer can check the render
against the board panel by panel.

A panel that no shot covers used to be a drawn beat the renderer would silently skip; the
validator now refuses a gap, a reorder, a missing scene name, or a board that stops short of
the film.

## Audio contract

| Stem | Content | Default gain |
| --- | --- | --- |
| `voices` | dialogue windows, sample-accurate, truncated at the cue end | 1.0 |
| `combat_sfx` | decaying transients per combat beat, stereo-widened | 0.85 |
| `energy_sfx` | rising sweeps per dash/recover beat, panned to the fighter's side | 0.6 |
| `bgm` | arpeggio bed with kick, intensity rising across the film | 0.42 |

A cue without a take is **not** filled with a synthetic voice: the stem stays empty for that
window and `voice-cues.json` says so. Synthesising a licensed character voice is a rights
decision, not an engineering one.

## Style rules the renderer enforces

| Rule | Why |
| --- | --- |
| Flat fills, one shadow tone, ink outline `#12101a` | reads as drawn 2D line art, not a photograph |
| No `<image>` or external href in a frame | keeps the anime output fully procedural and licence-clean |
| Camera drifts inside every shot | a held frame reads as a still image |
| Speed lines on `dash`, burst ring and rays on `impact`/`strike` | motion and force are drawn, not blurred |
| Crowd, gates and banners drawn from the spec seed | deterministic backdrop, no stock photo |

## Verified end to end

The SVG frames are not a dead format: `ffmpeg` here carries the `librsvg` rasterizer, and a
40-frame slice encoded cleanly.

```
ffmpeg -framerate 24 -i 'probe/frame_%05d.svg' -frames:v 40 -vf scale=960:540 \
  -c:v libx264 -pix_fmt yuv420p probe/clip.mp4
# -> h264 960x540 40 frames in 8.5 s
```

At 1080p the full 2160 frames is roughly a 15-minute encode on this machine, which is why the
encoder is left to Yamanaka's GPU and the renderer only writes `render.sh`.

## Verification

```bash
node tests/test_yamanaka_arena_combat.ts    # 55 checks
node scripts/lint.ts
npx aislop scan .
```

The test asserts XML well-formedness of the frames and contact sheet, byte-identical
re-renders, that every camera move actually moves, the licence fallbacks, the four stems and
their exact film length, that the stems are distinct and genuinely stereo, that a strike lands
on `combat_sfx` while a dash lands on `energy_sfx` and an idle beat lands on neither, that a
supplied take is audible inside its cue window and silent outside it, that the storyboard is
ten contiguous panels covering 0 to 90 s, and the written artefacts in a scratch directory.

## Not done here

- Encoding: the renderer writes `render.sh` instead of invoking `ffmpeg` directly, keeping every encode step auditable and the module testable without GPU hardware.
- Voices: `voice-cues.json` records timing and pitch only. Character voice synthesis is a separate rights decision.
- Reference search: the Chunin stage (`asset_reference_stage.js`) supplies licence-checked references, and this renderer consumes only the palette.
