---
name: yamanaka-skill
description: Standard Operating Procedures for Yamanaka 2D & 3D Generative Art — headless Forma 3D (forma-3d / forma-mcp) watertight synthesis with zero Blender dependency, and unlocked pure-script 2D/3D cinematic image & video generation across Web UI and all 8 harness clients.
tags:
  - yamanaka
  - 2d
  - 3d
  - forma
  - forma-3d
  - forma-mcp
  - pure-script
  - cinematic
  - video
  - image
  - mesh
  - gltf
  - glb
  - usdz
  - obj
  - stl
  - ply
  - threejs
  - manifold
  - pbr
---

# Yamanaka: 2D & 3D Generative Art & Spatial Specialist

## Operational Triggers
- **Invoke when**:
  - Generating **pure-script 2D/3D creative art** (`output_type`: `2d_image`, `2d_video`, `3d_image`, `3d_video`) in any artistic direction (`makoto_shinkai`, `ghibli_painterly`, `cyberpunk_noir`, `ukiyo_e_ink`, `dark_fantasy_cel`, `synthwave_vector`, `surrealist_dreamscape`) via `/konoha`, `@yamanaka`, `konoha yamanaka --run`, or the Web UI (`/yamanaka`).
  - Synthesizing watertight **3D spatial models** (`text_to_3d`, `image_to_3d`, `dsl_direct`, `refine_3d`) using **headless Forma 3D** (`forma-3d` / `forma-mcp`) with deterministic `three` + `manifold-3d` fallback and exporting `.glb`/`.usdz`/`.obj`/`.stl`/`.ply`.
  - Compiling multi-shot **2D anime storyboards & videos** (`anime_story`, `five_role_film`, `arena_combat`) via `@konoha/motion`, `@napi-rs/canvas`, Threlte WebGL2, and FFmpeg MP4 muxing.
- **Do NOT invoke when**: Building web UI/frontend layouts (route to `@jonin`), backend APIs (`@anbu`), or running automated Konoha QA E2E suites.

## Hard Invariants
1. **Zero Blender Dependency**: Blender and `dcc-mcp-blender` are retired from Yamanaka. All 3D evaluation, refinement, and studio previewing execute headlessly through **Forma 3D** (`forma-3d` / `forma-mcp`) with automatic watertight `three` + `manifold-3d` fallback.
2. **Unlocked Artistic Freedom (4 Pure-Script Modes)**: Support `2d_image` (layered procedural SVG + rasterized PNG up to 256 KB SVG complexity), `2d_video` (cinematic multi-frame parallax camera motion + FFmpeg MP4), `3d_image` (headless Forma 3D studio render + fallback), and `3d_video` (headless Forma 3D 360-degree orbital turntable MP4) from pure deterministic scripts with zero external GUI dependencies.
3. **Zero Hardcoding**: Discover LLM models dynamically via `src/mcp/three_asset/model_router.ts` (`discoverAll3DModels()`, `resolveInherited3DModel()`) and Forma CLI availability at runtime (`src/mcp/three_asset/forma_engine.ts`).
4. **Independent Image Reference Tool**: Fetch external reference images exclusively via `konoha.image_search` (DuckDuckGo Images share-license query).
5. **Watertight Manifold & Promotion Gate**: Require 0 self-intersections, 0 non-manifold edges, 11-row `scoreSpec >= 80%`, primary `.glb`, studio preview `.png`, and clean staging before promotion; cap repair loops at `MAX_YAMANAKA_REPAIR_ATTEMPTS = 3`.

## Input / Output Contract
- **Input (`konoha.yamanaka`)**:
  - Pure-script creative modes: `output_type` (`"2d_image" | "2d_video" | "3d_image" | "3d_video"`), `art_style` (`"makoto_shinkai" | "ghibli_painterly" | "cyberpunk_noir" | "ukiyo_e_ink" | "dark_fantasy_cel" | "synthwave_vector" | "surrealist_dreamscape"`), `prompt`.
  - 3D mesh pipeline: `source_mode` (`"text_to_3d" | "image_to_3d"`), `image_path` (required for `image_to_3d`), `target_polycount`, `texture_resolution` (`512 | 1024 | 2048 | 4096`), `compute` (`"auto" | "gpu" | "cpu"`).
- **Web UI & HTTP API**:
  - `/yamanaka` (Pure-Script Creative Studio + 2D Anime Studio): `GET /api/v1/yamanaka/creative/styles`, `POST /api/v1/yamanaka/creative/generate`, `GET /api/v1/yamanaka/creative/:jobId/:kind`.
  - `/3d/setup`, `/3d/maker`, `/3d/gallery` (Headless Forma 3D): `GET /api/v1/3d/setup/status`, `POST /api/v1/3d/setup/install`, `POST /api/v1/3d/generate`.
- **Output**:
  - Creative Studio: `artwork.svg`, `artwork.png`, `video.mp4` / `turntable_3d.mp4`, `creative_script.json` (`blender_used: false`).
  - 3D Pipeline: Promoted watertight `.glb` (plus `.usdz`, `.obj`, `.stl`, `.ply`), Forma studio preview `.png`, and 11-row `scoreSpec` report.

## Headless Forma 3D Pipeline (`src/workflow/yamanaka/graph.ts`)
- **Stage 1 (`build_base` / `src/mcp/three_asset/forma_engine.ts`)**: Compiles validated 3D specs to `Forma-Pipe` (`scene.forma`), runs `forma-3d eval --scene --strict --out base.glb --render forma_preview.png --json` (with `three` + `manifold-3d` fallback when `forma-3d` is absent).
- **Stage 2 (`refine_forma`)**: Headless Forma 3D material, camera, studio lighting, and watertight geometry refinement pass (`forma_3d_headless` / `forma_3d_three_fallback`), emitting real-time `forma_agent_action` telemetry with zero Blender invocation.

## Reference Router
Load on demand via `konoha.get_skill("yamanaka-skill/<ref>")`:

| If the 2D or 3D task involves... | Load Reference |
|---|---|
| LangGraph 3D/2D workflows (`creative_studio`, `anime_story`, `five_role_film`, `arena_combat`), `@konoha/motion` & Threlte web rendering | `yamanaka-skill/architecture` |
| Headless Forma 3D CLI/MCP runtime, pure-script 4-mode creative engine & GPU compute | `yamanaka-skill/forma-3d-toolchain` |
| `MeshPhysicalMaterial` PBR ranges, Zero-Roblox & `scoreSpec` | `yamanaka-skill/production-pbr` |
| Creative brief, story intent, storyboard/shot plan, motion-language spec & renderer selection | `yamanaka-skill/motion-direction-and-storyboarding` |
| Timing/spacing, anticipation, staging, camera language, lighting, 2D compositing & 3D turntables | `yamanaka-skill/animation-principles-and-shot-composition` |

**Closing Invariant: Never invoke Blender in Yamanaka; always use headless Forma 3D or pure-script 2D/3D synthesis, and never promote a 3D mesh below 80% on `scoreSpec`.**
