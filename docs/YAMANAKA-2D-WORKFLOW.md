# Yamanaka 2D Cinematic Art, Anime & Motion Production Workflow

**Konoha MCP Version:** v2.2.40  
**Scope:** Unlocked pure-script 2D/3D cinematic image & video generation (`2d_image`, `2d_video`, `3d_image`, `3d_video`), 2D story-driven anime production, motion primitives, multi-stem audio mastering, and Threlte 2D studio rendering  
**Editable Diagram Source:** [yamanaka-2d-workflow.drawio](diagrams/yamanaka-2d-workflow.drawio)  
**Primary Modules:** `src/workflow/yamanaka/creative_studio.ts`, `src/workflow/yamanaka/anime_story/`, `src/workflow/yamanaka/five_role_film/`, `src/workflow/yamanaka/arena_combat/`, `src/workflow/yamanaka/stem_audio_master.ts`, `src/mcp/three_asset/threlte_video_renderer.ts`, `packages/motion/`  
**Web UI Route:** `/yamanaka` (Pure-Script 2D & 3D Creative Studio + Storyboard + 2D Anime Studio; 3D Mesh Maker and Headless Forma 3D Setup live at `/3d/maker` and `/3d/setup`)  
**Web Studio API:** `/api/v1/yamanaka/*` (`packages/adapters/src/http/web/controllers/yamanaka_studio_controller.ts` & `yamanaka_creative_routes.ts`)

> [!NOTE]
> Scope boundary: Pure-script 2D/3D creative studio, 2D anime, and motion workflows. See [YAMANAKA-3D-WORKFLOW.md](YAMANAKA-3D-WORKFLOW.md) for headless Forma 3D mesh synthesis and watertight Manifold-3D construction (zero Blender).

---

## Quick Start (Presets, CLI & Web Studio)

Most 2D scenes and 3D assets start directly from one style preset and a single plain-English prompt (`src/workflow/yamanaka/presets.ts`). Pick any style card below or override `--mode`.

### Five Curated Presets

| Preset ID | Default Mode | Quality & Resolution | Plain-Language Purpose |
|---|---|---|---|
| `product_shot` | `3d` | `high`, 2048px, 35k polys | Studio product render with calibrated PBR materials and close framing |
| `character` | `3d` | `high`, 2048px, 35k polys | Organic character sculpt or anime protagonist rig (`1080x1080`) |
| `room` | `3d` | `normal`, 2048px, 24k polys | Interior workshop or room scene with warm bounce lighting |
| `logo_3d` | `3d` | `high`, 2048px, 25k polys | Beveled emblem or geometric mark with brushed metallic finish |
| `cinematic` | `2d` | `ultra`, 4096px, 85k polys | Widescreen `1920x1080` anime storyboard reel at 30 fps (6 s) |

### CLI (`konoha yamanaka`)

```bash
konoha yamanaka --list-presets
konoha yamanaka "Floating celestial torii shrine under comet rain" --output-type 2d_image --style makoto_shinkai --run
konoha yamanaka "Cyberpunk neon rain alley with parallax drone glide" --output-type 2d_video --style cyberpunk_noir --run
konoha yamanaka "Rain-slick Konoha rooftops lit by warm lanterns" --preset cinematic --mode 2d --json
```

Pass `--output-type 2d_image|2d_video|3d_image|3d_video --style <profile> --run` to execute the unlocked Pure-Script Creative Studio (`src/workflow/yamanaka/creative_studio.ts`) with 7 cinematic art profiles (`makoto_shinkai`, `ghibli_painterly`, `cyberpunk_noir`, `ukiyo_e_ink`, `dark_fantasy_cel`, `synthwave_vector`, `surrealist_dreamscape`) and expanded 256 KB SVG fidelity (`llm_2d_art_synthesizer.ts`).

### Preset-First & Pure-Script Web Studio (`/yamanaka`)

Start the console with `konoha ui start` and open `http://127.0.0.1:1404/yamanaka`. Use **Pure-Script 2D & 3D Creative Studio** (`PureScriptStudioCard.svelte`, backed by `/api/v1/yamanaka/creative/*`) to generate pure-script `2d_image`, `2d_video`, `3d_image`, or `3d_video` with live PNG/SVG/MP4 preview and downloadable `creative_script.json`, or use the Storyboard & Anime Studio deck (`GET /api/v1/yamanaka/presets`) to build multi-shot anime reels.

---

## 1. Architecture Overview

Yamanaka's 2D production stack separates deterministic planning from browser/FFmpeg media execution. Pure workflow modules under `src/workflow/yamanaka/anime_story/` and `src/workflow/yamanaka/five_role_film/` contain zero `src/mcp` imports; external search, audio mastering, and visual rendering enter strictly through injected adapter hooks (`compilePrompt`, `discoverAssets`, `masterAudio`, `renderVisual`, `checkpointDir`).

Four complementary 2D subsystems exist in the repository:

| Subsystem | Entrypoint | Role |
|---|---|---|
| **Pure-Script 2D/3D Creative Studio** | `src/workflow/yamanaka/creative_studio.ts` (`runYamanakaCreativeStudio`) | Unlocked pure-script generator for `2d_image`, `2d_video`, `3d_image`, and `3d_video` across 7 cinematic art profiles (`@napi-rs/canvas`, SVG up to 256 KB, FFmpeg H.264, headless Forma 3D, zero Blender) |
| **Anime Story Graph (Primary)** | `src/workflow/yamanaka/anime_story/graph.ts` (`buildAnimeStoryGraph`) | 11-node LangGraph `StateGraph` with prompt-to-`AnimeStorySpec` compilation, Chunin asset discovery, parallel story/rig prep, 4-stem audio mastering, Threlte rendering, and per-shot remediation |
| **Yamanaka Studio Web API** | `packages/adapters/src/http/web/controllers/yamanaka_studio_controller.ts` & `yamanaka_creative_routes.ts` | Loopback HTTP & SSE controller for pure-script 2D/3D generation, capability probing, storyboard preview generation, async Threlte episode renders, live progress streaming, and HTTP Range MP4 playback |
| **Five-Role Film Graph (Legacy)** | `src/workflow/yamanaka/five_role_film/graph.ts` (`buildFiveRoleFilmGraph`) | 10-node 5-role predecessor without `chunin_reference_search`; resolves the external runner entry via `resolveFilmPipelineEntry` |
| **Arena Combat & Motion Primitives** | `src/workflow/yamanaka/arena_combat/pipeline.ts` & `packages/motion/` | Deterministic SVG frame + 4-stem WAV planner and zero-dependency timing/camera rules (see [ARENA-COMBAT-RENDERER.md](architecture/ARENA-COMBAT-RENDERER.md) and [MOTION-PIPELINE.md](architecture/MOTION-PIPELINE.md)) |

---

## 2. Anime Story LangGraph Workflow (11 Nodes, 5 Conditional Routers)

`buildAnimeStoryGraph` (`src/workflow/yamanaka/anime_story/graph.ts`) compiles a `@langchain/langgraph` `StateGraph` backed by `MemorySaver` plus optional JSON stage checkpoints (`adapters.checkpointDir`).

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'fontFamily': 'Inter, system-ui, sans-serif'}, 'flowchart': {'wrappingWidth': 360}}}%%
flowchart TD
    Start((START)) --> Intake["yamanaka_intake<br/>prompt_to_spec + AnimeStorySpec validation"]
    Intake -->|"errorClass = invalid_input"| Fail["yamanaka_fail<br/>failed_invalid_input /<br/>failed_invalid_reference /<br/>failed_qa_budget_exhausted"]
    Intake -->|"valid input"| Chunin["chunin_reference_search<br/>Openverse, Wikimedia, Archive,<br/>PolyHaven, Freesound + license gate"]

    Chunin -->|"invalid_reference_license"| Fail
    Chunin -->|"skipImagePrep = false"| Ino["ino_image_prep<br/>Deterministic SVG &amp; biome SHA-256 lock<br/>(vision_api_allowed: false)"]
    Chunin -->|"always on pass"| Inoichi["inoichi_story_plan<br/>Verify contiguous [a, b) shots,<br/>speakers &amp; camera rails"]

    Ino --> Coord["yamanaka_coordinate<br/>Join &amp; dispatch to Sai"]
    Inoichi --> Coord

    Coord -->|"errorClass set"| Fail
    Coord -->|"ready"| Audio["sai_audio_master<br/>4-stem FFmpeg mix, sidechain duck,<br/>EBU R128 loudness norm"]
    Audio --> Render["sai_visual_render<br/>Playwright Chromium + Threlte WebGL2<br/>+ FFmpeg h264_nvenc / libx264"]
    Render --> QA["inojin_qa_review<br/>Evidence QA gate &amp; shot targeting"]

    QA -->|"qaPassed = true"| Deliver["yamanaka_delivery<br/>delivered_pending_human_signoff"]
    QA -->|"qaPassed = false &amp;<br/>attempts &lt; 2"| Remediate["targeted_remediation<br/>Increment remediationAttempts<br/>(MAX = 2)"]
    QA -->|"budget exhausted"| Fail

    Remediate -->|"audio / subtitle"| Audio
    Remediate -->|"choreography / story_spec"| Inoichi
    Remediate -->|"visual / shot defect"| Render

    Deliver --> End((END))
    Fail --> End
```

### Node Responsibilities & State Transitions

| # | Node | Sub-Soul | Source Module | Key State Outputs |
|---|---|---|---|---|
| 1 | `yamanaka_intake` | `yamanaka` | `anime_story/graph.ts`, `anime_story/prompt_to_spec.ts`, `anime_story/story_schema.ts` | Compiles `prompt` to `AnimeStorySpec` (`StoryShotSpec`, `StoryCharacterSpec`, `StoryDialogueCue`, `StoryMotionCue`, `StoryBackdropPlateSpec`, `StoryAudioLanguage`, `StoryDubLanguage`) if absent, extracts `StoryAssetQuerySpec` items (`assetQueries`), validates `soundLanguage` (`ja`/`en`/`id`), `translateTo` (`id`/`en`/`ja`/`none`), and `AnimeStorySpec` continuity |
| 2 | `chunin_reference_search` | `yamanaka:chunin` | `anime_story/chunin_reference_search.ts`, `anime_story/reference_contract.ts` | Runs `adapters.discoverAssets`, enforces CC0/CC-BY editable license rules on visual references, and bypasses license gating for `audio` and `voice` stems |
| 3 | `inoichi_story_plan` | `yamanaka:inoichi` | `anime_story/graph.ts`, `anime_story/story_schema.ts` | Re-validates contiguous `[a, b)` shot boundaries, multi-speaker dialogue cues, and camera rails |
| 4 | `ino_image_prep` | `yamanaka:ino` | `anime_story/graph.ts`, `anime_story/souls.ts` | Deterministic procedural SVG rig and biome hash verification with `vision_api_allowed: false` |
| 5 | `yamanaka_coordinate` | `yamanaka` | `anime_story/graph.ts` | Synchronizes parallel prep branches, writes checkpoint, and hands off to Sai |
| 6 | `sai_audio_master` | `yamanaka:sai` | `anime_story/audio_master.ts`, `stem_audio_master.ts`, `arena_combat/audio.ts` | Synthesizes multi-speaker TTS cues (`edge-tts` / `piper`), translates optional dub dialogue tracks, mixes via FFmpeg `adelay` + `amix`, and normalizes to EBU R128 (`mix.wav` + optional `dub_<lang>.wav`) |
| 7 | `sai_visual_render` | `yamanaka:sai` | `src/mcp/three_asset/threlte_video_renderer.ts`, `threlte_video_server.ts` | Drives Playwright Chromium WebGL2 stage (`__renderFrame`), integrates `@konoha/motion` hyperframe primitives, validates PNG headers, and muxes MP4 via `h264_nvenc` or `libx264` |
| 8 | `inojin_qa_review` | `yamanaka:inojin` | `anime_story/graph.ts` | Evaluates render, contact frames, and audio evidence; returns `qaPassed`, `affectedStage`, and `targetShot` |
| 9 | `targeted_remediation` | `yamanaka` | `anime_story/routing.ts` | Increments `remediationAttempts` up to `MAX_REMEDIATION_ATTEMPTS = 2` and routes strictly to the defective stage |
| 10 | `yamanaka_delivery` | `yamanaka` | `anime_story/graph.ts` | Sets `deliveryStatus = 'delivered_pending_human_signoff'` |
| 11 | `yamanaka_fail` | `yamanaka` | `anime_story/graph.ts` | Terminates cleanly with `failed_invalid_input`, `failed_invalid_reference`, or `failed_qa_budget_exhausted` |

### Conditional Routers (`src/workflow/yamanaka/anime_story/routing.ts`)
- `routeAfterStoryIntake`: routes `errorClass === 'invalid_input'` to `yamanaka_fail`; otherwise enters `chunin_reference_search`.
- `routeAfterReferenceSearch`: routes any `errorClass` to `yamanaka_fail`; otherwise fans out to `['inoichi_story_plan']` when `skipImagePrep` is `true`, or `['inoichi_story_plan', 'ino_image_prep']` in parallel.
- `routeAfterStoryCoord`: routes any `errorClass` to `yamanaka_fail`; otherwise enters `sai_audio_master`.
- `routeAfterQualityReview`: routes `qaPassed === true` to `yamanaka_delivery`; if failed with `remediationAttempts < 2`, enters `targeted_remediation`; otherwise terminates at `yamanaka_fail`.
- `routeAfterStoryRemediation`: routes `audio` or `subtitle` to `sai_audio_master`, `choreography` or `story_spec` to `inoichi_story_plan`, and all other defects to `sai_visual_render`.

---

## 3. Studio HTTP/SSE API, Audio Mastering & Threlte Render Dataflow

When triggered through Konoha's local Web UI, `yamanaka_studio_controller.ts` orchestrates prompt compilation, async rendering, Server-Sent Events (SSE) progress updates, and path-confined MP4 delivery:

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'fontFamily': 'Inter, system-ui, sans-serif'}, 'flowchart': {'wrappingWidth': 360}}}%%
flowchart LR
    Client["Web UI / API Caller"] -->|"GET /api/v1/yamanaka/capabilities"| Caps["compute_selector +<br/>FFmpeg &amp; Chromium Probes"]
    Client -->|"POST /api/v1/yamanaka/storyboard/generate"| Spec["compilePromptToStorySpec<br/>+ buildStoryboardPanels"]
    Client -->|"POST /api/v1/yamanaka/anime/generate"| JobMgr["StudioRuntimeState<br/>Async Job Queue (cap 100)"]

    JobMgr -->|"runAnimeStoryWorkflow<br/>(sai_audio_master + renderVisual)"| Threlte["audio_master.ts + threlte_video_renderer.ts<br/>TTS + FFmpeg Mix + WebGL2 -> MP4"]
    Threlte --> Disk["~/.konoha/3d-output/anime-studio/<jobId>/<br/>job.json + mix.wav + episode.mp4"]

    JobMgr -->|"SSE: job_started, graph_stage, audio_*<br/>render_progress, job_completed, job_failed"| Stream["GET /api/v1/yamanaka/anime/:jobId/stream"]
    Disk -->|"HTTP 200 / 206 Range"| Audio["GET /api/v1/yamanaka/anime/:jobId/audio"]
    Disk -->|"HTTP 200 / 206 Range"| Video["GET /api/v1/yamanaka/anime/:jobId/video"]
    Stream --> Client
    Audio --> Client
    Video --> Client
```

> [!NOTE]
> `dispatchAnimeRender()` in `yamanaka_studio_controller.ts` runs `runAnimeStoryWorkflow()` (`buildAnimeStoryGraph`), executing `sai_audio_master` (`anime_story/audio_master.ts` + `edge-tts`/`piper` + FFmpeg `adelay`/`amix`/`loudnorm`) before muxing `mix.wav` inside `sai_visual_render`.

### Studio HTTP Endpoints (`packages/adapters/src/http/web/controllers/yamanaka_studio_controller.ts`)

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/v1/yamanaka/presets` | Returns the five curated 2D/3D studio presets (`product_shot`, `character`, `room`, `logo_3d`, `cinematic`) with default mode, resolution, quality, and frame settings |
| `GET` | `/api/v1/yamanaka/capabilities` | Returns detected GPU/iGPU/CPU hardware, `render_configs` (`auto`, `gpu`, `igpu`, `cpu`), FFmpeg/Chromium availability, biomes, scene types, lighting presets, VFX themes, and audio languages/engines |
| `POST` | `/api/v1/yamanaka/storyboard/generate` | Compiles a prompt (and optional `preset` / `mode` override) into a validated `AnimeStorySpec` plus panel previews via `compilePromptToStorySpec` and `buildStoryboardPanels` |
| `POST` | `/api/v1/yamanaka/anime/generate` | Validates options (plus optional `audioLanguage`, `dubLanguage`, `voiceMap`, `audioEngine`, `preset` / `mode`), spawns an async story audio + `renderEpisodeWithThrelte` job under `~/.konoha/3d-output/anime-studio/<jobId>/` |
| `GET` | `/api/v1/yamanaka/anime/jobs` | Lists active and persisted 2D anime render jobs |
| `GET` | `/api/v1/yamanaka/anime/:jobId/stream` | Streams live SSE events (`job_started`, `graph_stage`, `audio_cue_synthesized`, `audio_mix_ready`, `audio_dub_ready`, `render_progress`, `job_completed`, `job_failed`) |
| `GET` | `/api/v1/yamanaka/anime/:jobId/audio` | Streams `mix.wav` (`?track=mix`) or `dub_<lang>.wav` (`?track=dub`) with realpath confinement and HTTP byte-range (`206 Partial Content`) support |
| `GET` | `/api/v1/yamanaka/anime/:jobId/video` | Streams `episode.mp4` with realpath confinement and HTTP byte-range (`206 Partial Content`) support |

### Rendering & Audio Invariants
- **GPU-aware Chromium flags & `@konoha/motion` integration**: `threlte_video_renderer.ts` deliberately avoids `src/workflow/tokubetsu-scribe/chromium_utils.ts` (which passes `--disable-gpu`). It selects `GPU_CHROMIUM_ARGS`, `IGPU_CHROMIUM_ARGS`, or `SWIFTSHADER_CHROMIUM_ARGS` via `resolveStageCompute`, chooses `h264_nvenc` or `libx264`, and integrates `@konoha/motion` hyperframe primitives (`buildEpisodeContactSheetPlan`, `buildEpisodeCameraTrack`, `evaluateEpisodeCameraPose`, `validateEpisodeMotion`).
- **Threlte web 3D viewports & previews**: Web UI 3D viewports and preview stages (`IslandPlatform.svelte`, `ThrelteGlbPreviewScene.svelte`, `ThreeViewportScene.svelte`) run inside Threlte (`@threlte/core`) and load GLB models through `@threlte/extras` `useGltf()`, replacing raw `GLTFLoader` and imperative Three.js renderers.
- **4-stem audio mastering**: `stem_audio_master.ts` mixes `voices`, `combat_sfx`, `ambient_sfx`, and `bgm` with `[bgm][voices]` sidechain ducking and EBU R128 loudness normalization, falling back to synthesized stems from `arena_combat/audio.ts` when external WAVs are missing.
- **License boundary**: `reference_contract.ts` strictly enforces editable CC0/CC-BY metadata on visual assets (`skybox`, `backdrop`, `prop`, `character`) while exempting `audio` and `voice` assets from license gating.
- **Deterministic motion rules**: `@konoha/motion` enforces `MOTION_LIMITS.maxStaticHoldFrames = 4`, `maxCueLeadFrames = 3`, and `defaultFps = 24` with zero non-deterministic timing sources.

### Scene Controls, `stage: 'art' | 'sprite'`, and Layered Character Motion
- **`2/4/6 Scenes` & extended limits (`apps/web/src/lib/features/yamanaka/YamanakaPresetDeck.svelte`)**: The preset-first composer defaults `selectedShotCount` to `4` scenes (`2`, `4`, or `6` quick buttons via `yamanaka-scenes-2`, `yamanaka-scenes-4`, and `yamanaka-scenes-6`), and supports up to `40` uploaded source images (uploaded sequentially, one per `POST /api/v1/yamanaka/source-images` request — `max 5 MB per image` under a `10 MiB` JSON body cap). Advanced Storyboard and Anime controls accept `2–40` shots (`validateSpecCompileOptions` in `yamanaka_studio_helpers.ts` accepts integers `1–60`) and `4–180 s` duration (`YAMANAKA_MAX_STUDIO_DURATION_SECONDS = 180` across UI, controller, and `prompt_to_spec.ts`).
- **`stage: 'art' | 'sprite'` routing (`src/workflow/yamanaka/anime_story/prompt_to_spec.ts`)**: `AnimeStorySpec.stage` (`StoryStageKind = 'sprite' | 'art'`) is resolved by `resolveStageKind` and echoed by `shouldUseNinjaSpriteStage` (`apps/web/src/lib/features/studio3d/promptArtAnalyzer.ts`). Art-focused presets (`product_shot`, `room`, `logo_3d`) and general prompts default to `'art'`; `'sprite'` activates only when `stage: 'sprite'` is explicitly requested or explicit ninja/shinobi terms match `SPRITE_EXPLICIT_RE`.
- **`animeCharacterArtRenderer` and 4-plane parallax (`apps/web/src/lib/features/studio3d/`)**: In `'art'` mode, `Canvas2DArtStage.svelte` and `AnimeCanvasFallbackStage.svelte` dispatch through `renderPromptArtToCanvas` (`promptArtRenderer.ts`) and `animeLayeredMotion.ts` (`extractSvgDepthLayers` for `bg`/`mid`/`hero`/`fg` overscanned planes, `computeAnimeCameraMotionPlan` for camera push, Dutch tilt, whip-pans, and trauma shake, plus `isLowDetailPrimitiveSvg` guardrails). Character prompts without uploaded photos or multi-layer SVGs render articulated cel-shaded anime characters across parallax backgrounds via `renderAnimeCharacterScene` (`animeCharacterArtRenderer.ts`) rather than static sprite fallbacks.

---

## 4. How to Use (Step-by-Step)

### Option A: Web UI (`/yamanaka` — Pure-Script 2D & 3D Creative Studio + 2D Anime)
1. Start the local Web Console in the foreground and sign in at `http://127.0.0.1:1404`:
   ```bash
   konoha ui start
   ```
2. Open `http://127.0.0.1:1404/yamanaka`. This page hosts the **Pure-Script 2D & 3D Creative Studio** (`2d_image`, `2d_video`, `3d_image`, `3d_video`) plus **2D Storyboard + 2D Anime** production (interactive 3D Mesh Maker and Headless Forma 3D Setup live at `/3d/maker` and `/3d/setup`).
3. Verify detected hardware (`auto`, `gpu`, `igpu`, `cpu`), FFmpeg, and Chromium availability populated from `GET /api/v1/yamanaka/capabilities`.
4. **Storyboard mode**: Enter a story prompt, choose `soundLanguage` (`ja` | `en` | `id`) and `translateTo` (`id` | `en` | `ja` | `none`), and generate validated `AnimeStorySpec` panels via `POST /api/v1/yamanaka/storyboard/generate`.
5. **2D Anime Render mode**: Select compute mode (`auto`, `gpu`, `igpu`, or `cpu`) and even frame dimensions (`width`, `height`), then trigger `POST /api/v1/yamanaka/anime/generate`.
6. Watch live frame/mux progress over SSE (`GET /api/v1/yamanaka/anime/:jobId/stream`) and play or download the finished MP4 from `GET /api/v1/yamanaka/anime/:jobId/video` (stored on disk at `~/.konoha/3d-output/anime-studio/<jobId>/episode.mp4` alongside `job.json`, overridable via `KONOHA_3D_OUTPUT_DIR`).

### Option B: Authenticated REST & SSE API (`/api/v1/yamanaka/*`)
Mutating `POST` requests require an authenticated Web UI session cookie plus the CSRF header `X-Konoha-Web-Token` (obtained from `GET /api/v1/csrf`).

1. **Probe capabilities and compute presets**:
   ```bash
   curl -s -b cookies.txt http://127.0.0.1:1404/api/v1/yamanaka/capabilities
   ```
2. **Compile a storyboard preview**:
   ```bash
   curl -s -b cookies.txt -H "Content-Type: application/json" -H "X-Konoha-Web-Token: $CSRF" \
     -d '{"prompt":"Two shinobi clash on a rain-slick rooftop at dusk","soundLanguage":"ja","translateTo":"en"}' \
     http://127.0.0.1:1404/api/v1/yamanaka/storyboard/generate
   ```
3. **Start an async 2D anime render** (accepts either `prompt` or a validated `storySpec`; optional `storySpec.audioMixPath` is confined within the `anime-studio` directory):
   ```bash
   curl -s -b cookies.txt -H "Content-Type: application/json" -H "X-Konoha-Web-Token: $CSRF" \
     -d '{"prompt":"Two shinobi clash on a rain-slick rooftop at dusk","computeMode":"auto","width":1280,"height":720}' \
     http://127.0.0.1:1404/api/v1/yamanaka/anime/generate
   ```
4. **Stream SSE progress & fetch the rendered MP4**:
   ```bash
   curl -N -b cookies.txt http://127.0.0.1:1404/api/v1/yamanaka/anime/<jobId>/stream
   curl -b cookies.txt -o episode.mp4 http://127.0.0.1:1404/api/v1/yamanaka/anime/<jobId>/video
   ```

### Option C: MCP Tool & Programmatic Invocation Note
- The canonical `konoha.yamanaka` MCP tool (`src/mcp_tool_manifest.json`) accepts optional `preset` (`product_shot`, `character`, `room`, `logo_3d`, `cinematic`) and `mode` (`"2d"` | `"3d"`) parameters alongside `source_mode` (`"text_to_3d"` | `"image_to_3d"`).
- To invoke the 11-node 2D Anime Story LangGraph directly from TypeScript/Node code, import `buildAnimeStoryGraph` from `src/workflow/yamanaka/anime_story/graph.ts` and pass the injected workflow adapters (`compilePrompt`, `discoverAssets`, `masterAudio`, `renderVisual`, `checkpointDir`).

---

## 5. Source Inventory & Verification Tests

### 2D Source Modules
- `src/workflow/yamanaka/anime_story/`: `graph.ts`, `routing.ts`, `souls.ts`, `story_schema.ts`, `prompt_to_spec.ts`, `reference_contract.ts`, `chunin_reference_search.ts`, `audio_master.ts`, `index.ts`
- `src/workflow/yamanaka/stem_audio_master.ts`
- `src/workflow/yamanaka/five_role_film/`: `graph.ts`, `routing.ts`, `souls.ts`, `index.ts`
- `src/workflow/yamanaka/arena_combat/`: `pipeline.ts`, `schema.ts`, `svg.ts`, `audio.ts`, `write.ts`, `index.ts`, `examples/jinwoo-vs-naruto-90s.json`
- `src/mcp/three_asset/`: `threlte_video_renderer.ts`, `threlte_video_server.ts`, `yamanaka_asset_cache.ts`, `compute_selector.ts`
- `packages/adapters/src/http/web/controllers/`: `yamanaka_studio_controller.ts`, `yamanaka_studio_helpers.ts`
- `apps/web/src/lib/features/activity/`: `IslandPlatform.svelte`
- `apps/web/src/lib/features/yamanaka/`: `YamanakaPresetDeck.svelte`, `Canvas2DArtStage.svelte`
- `apps/web/src/lib/features/studio3d/`: `AnimeCanvasFallbackStage.svelte`, `ThrelteGlbPreviewScene.svelte`, `ThreeViewportScene.svelte`, `promptArtAnalyzer.ts`, `promptArtRenderer.ts`, `animeCharacterArtRenderer.ts`, `animeLayeredMotion.ts`
- `packages/motion/` (documented in [MOTION-PIPELINE.md](architecture/MOTION-PIPELINE.md))

### Automated Test Suites
- `tests/test_yamanaka_anime_story.ts` — Anime Story graph intake, prompt compilation, license gating, parallel fan-out, and selective remediation
- `tests/test_yamanaka_audio_master.ts` — Multi-speaker `edge-tts` / `piper` synthesis, LLM cue translation, and FFmpeg `adelay` / `amix` / `loudnorm` mastering
- `tests/test_yamanaka_five_role_film.ts` — Legacy 5-role film StateGraph transitions and checkpoints
- `tests/test_studio_anime_graph_streaming_and_soul.ts` — Anime Story studio SSE streaming and soul handoff contracts
- `tests/test_yamanaka_threlte_video_renderer.ts` — Compute mode config, Playwright stage harness, PNG header validation, and FFmpeg mux options
- `tests/test_yamanaka_arena_combat.ts` — Arena combat spec validation, SVG frames, contact sheet, and 4-stem WAV synthesis
- `tests/test_yamanaka_asset_cache_and_audio.ts` — Asset cache behavior and 4-stem FFmpeg mastering filtergraphs
- `tests/test_motion_package.ts` — Pure `@konoha/motion` glide, cue lead, viseme, and contact-sheet invariants
