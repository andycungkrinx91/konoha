# Headless Forma 3D & Pure-Script Creative Studio Toolchain

## Headless Forma 3D Runtime (`src/mcp/three_asset/forma_engine.ts`)
- Blender and `dcc-mcp-blender` are completely removed from Yamanaka (`v2.2.31+`). Legacy GUI endpoints (`POST /api/v1/3d/setup/blender/launch` and `/close`) return HTTP `410 Gone`.
- `getFormaStatus()` detects `forma-3d` and `forma-mcp` binaries dynamically at runtime (`KONOHA_FORMA_BIN`, `~/.konoha/toolchains/forma/`, `~/.cargo/bin`, `PATH`).
- `ensureFormaInstalled()` provisions the headless Forma CLI when requested via `POST /api/v1/3d/setup/install` or `/3d/setup`.
- `compileAndEvalWithForma()` compiles validated 3D scene specs into `Forma-Pipe` (`scene.forma`), runs `forma-3d eval --scene --strict --out <glb> --render <png> --json`, and returns watertight `.glb` + studio `.png` with zero GPU window or GUI daemon.
- `nodeRefineForma` (`src/workflow/yamanaka/graph.ts`) performs headless Forma 3D refinement (`refine_forma` node, backend `forma_3d_headless`) and falls back seamlessly to deterministic `three` + `manifold-3d` (`forma_3d_three_fallback`) whenever `forma-3d` is absent or unavailable.

## Pure-Script 4-Mode Creative Studio (`src/workflow/yamanaka/creative_studio.ts`)
All 4 output modes execute headlessly from pure deterministic scripts (`blender_used: false`) and persist reproducible specs in `creative_script.json`:

| Mode | Engine | Primary Artifacts |
|---|---|---|
| `2d_image` | Multi-layer procedural SVG (up to 256 KB) + `@napi-rs/canvas` high-DPI rasterizer | `artwork.svg`, `artwork.png`, `creative_script.json` |
| `2d_video` | Keyframed multi-plane parallax camera animation + FFmpeg H.264 MP4 muxer | `video.mp4`, `poster.png`, `creative_script.json` |
| `3d_image` | Headless Forma 3D (`forma-3d eval --render`) + watertight `.glb` + fallback renderer | `render_3d.png`, `model.glb`, `creative_script.json` |
| `3d_video` | Headless Forma 3D 360-degree orbital turntable frame render + FFmpeg H.264 MP4 muxer | `turntable_3d.mp4`, `render_3d.png`, `model.glb`, `creative_script.json` |

### Cinematic Art Direction Profiles (`CREATIVE_ART_STYLES`)
- `makoto_shinkai` — Luminous twilight skies, volumetric god-rays, painterly clouds, lens flare.
- `ghibli_painterly` — Warm gouache palettes, lush botanical silhouettes, sunlit meadow atmosphere.
- `cyberpunk_noir` — High-contrast neon rain, wet reflections, anamorphic magenta/cyan bokeh.
- `ukiyo_e_ink` — Traditional woodblock sumi-e ink contours, mineral pigments, washi grain.
- `dark_fantasy_cel` — Dramatic chiaroscuro cel-shading, crimson rim light, atmospheric embers.
- `synthwave_vector` — Retro-futuristic chrome horizon, sunset scanlines, crisp neon vector grid.
- `surrealist_dreamscape` — Floating geometric monoliths, impossible architectural vistas, iridescent haze.

## Health & Setup Diagnostics
- `konoha doctor` (`src/doctor_3d.ts`) reports 3 headless Forma rows:
  1. `3D Headless Forma Engine`
  2. `3D Output Directory`
  3. `3D GPU Acceleration`
- Web UI `/3d/setup` (`Tools3DSetup.svelte`) displays Headless Forma 3D, Watertight Mesh Engine, and Pure-Script 2D/3D Media Engine cards with zero Blender UI controls.
