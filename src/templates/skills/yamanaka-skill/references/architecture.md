# Yamanaka 3D, 2D Anime & Motion Architecture

## Overview
The Yamanaka subsystem spans two explicit `@langchain/langgraph` workflows (`StateGraph`) plus deterministic motion primitives and Threlte web rendering:
1. **3D Asset & Blender Pipeline (`src/workflow/yamanaka/graph.ts`)**: `buildYamanaka3DGraph` backed by SQLite `STRICT` persistence (`KonohaCheckpointSaver`).
2. **2D Anime Story Pipeline (`src/workflow/yamanaka/anime_story/graph.ts`)**: `buildAnimeStoryGraph` (`runAnimeStoryWorkflow`) for storyboard compilation, Chunin CC0/CC-BY reference lookup, parallel prep, 4-stem audio mastering, and Threlte WebGL2 MP4 rendering.

---

## 3D Pipeline State Schema (`Yamanaka3DStateAnnotation`)
- `jobId`: Unique job identifier (`job_<timestamp>_<hex>`).
- `nonce`: Cryptographic nonce for staging isolation.
- `sourceMode`: `text_to_3d` | `image_to_3d` | `dsl_direct`.
- `status`: Multi-stage lifecycle (`synthesizing_spec`, `parsing_dsl`, `validating_base_mesh`, `refining_blender`, `validating_final_asset`, `promoting_asset`, `completed`, `failed`).
- `profile`: `production_pbr` | `realistic` | `premium_stylized` | `draft`.
- `qualityPreset`: `draft` | `standard` | `high` | `ultra`.
- `requestedComputeMode`: `auto` | `gpu` | `cpu`.
- `effectiveComputeMode`: `gpu` | `cpu` (with seamless automatic CPU fallback if physical GPU absent).
- `baseGlbPath`, `liveGlbPath`, `refinedGlbPath`, `previewPngPath`.
- `scoreSpecPre`, `scoreSpecPost`: Structured 11-row validation scores.
- `repairAttempts`: Bounded by `MAX_YAMANAKA_REPAIR_ATTEMPTS = 3`.
- `liveAgentSteps`: Telemetry stream of 6-step agentic actions.
- `inputTokens`, `outputTokens`, `totalTokens`, `estCostUsd`: Deterministic token/cost accounting.

## 3D Circuit Breakers
1. `yamanaka-llm-synthesis`: 3 failures in 60s window trips circuit to OPEN.
2. `yamanaka-dcc-mcp-blender`: 3 failures in 60s window trips circuit to OPEN and falls back to deterministic `three` + `manifold-3d` base mesh construction.
3. `MAX_YAMANAKA_REPAIR_ATTEMPTS`: Repair loop is capped at 3 iterations to prevent runaway token spend.

---

## 2D Anime Story & Motion Workflows

### Anime Story LangGraph (`src/workflow/yamanaka/anime_story/graph.ts`)
- **Entry & Spec Types (`story_schema.ts`, `prompt_to_spec.ts`)**: `buildAnimeStoryGraph` compiles `AnimeStorySpec` (`StoryShotSpec`, `StoryCharacterSpec`, `StoryDialogueCue`, `StoryMotionCue`, `StoryBackdropPlateSpec`, `StoryAssetQuerySpec`, `StoryAudioLanguage`, `StoryDubLanguage`) via `compilePromptToStorySpec` and validates continuity with `validateAnimeStorySpec`.
- **11 Nodes**: `yamanaka_intake` -> `chunin_reference_search` -> parallel (`inoichi_story_plan`, `ino_image_prep`) -> `yamanaka_coordinate` -> `sai_audio_master` -> `sai_visual_render` -> `inojin_qa_review` -> `yamanaka_delivery` | `targeted_remediation` | `yamanaka_fail`.
- **5 Conditional Routers (`anime_story/routing.ts`)**: `routeAfterStoryIntake`, `routeAfterReferenceSearch`, `routeAfterStoryCoord`, `routeAfterQualityReview`, `routeAfterStoryRemediation`, with `MAX_REMEDIATION_ATTEMPTS = 2`.
- **4-Stem Audio Mastering (`anime_story/audio_master.ts`, `stem_audio_master.ts`)**: Runs multi-speaker TTS (`edge-tts` / `piper`) with optional dialogue translation and FFmpeg `adelay` / `amix` / EBU R128 normalization into `mix.wav` and `dub_<lang>.wav`.

### Companion 2D Modules
- **Five-Role Film Graph (`src/workflow/yamanaka/five_role_film/graph.ts`)**: `buildFiveRoleFilmGraph`, the 10-node legacy 5-role predecessor without `chunin_reference_search`.
- **Arena Combat Renderer (`src/workflow/yamanaka/arena_combat/pipeline.ts`)**: Config-driven 90-second 2D duel (`ArenaCombatSpec`, JSON schema `version: "4.0"`) producing procedural SVG frames, 4-stem WAV audio (`voices`, `combat_sfx`, `energy_sfx`, `bgm`), and `render.sh`.

### `@konoha/motion` & Threlte Rendering (`threlte_video_renderer.ts` + Web UI)
`packages/motion/` stays dependency-free in `primitives` (`MOTION_LIMITS`: `maxStaticHoldFrames = 4`, `maxCueLeadFrames = 3`, `defaultFps = 24`, no random or wall-clock calls).

The video renderer (`src/mcp/three_asset/threlte_video_renderer.ts`) integrates `@konoha/motion` into `renderEpisodeWithThrelte`. It calls `buildEpisodeContactSheetPlan`, `buildEpisodeCameraTrack`, `evaluateEpisodeCameraPose`, and `validateEpisodeMotion` before driving Playwright Chromium WebGL2 (`__renderFrame`) capture and FFmpeg MP4 muxing (`h264_nvenc` or `libx264`), while Web UI viewports (`IslandPlatform.svelte`, `ThrelteGlbPreviewScene.svelte`, `ThreeViewportScene.svelte`, `AnimeEpisodeScene.svelte`) use `@threlte/core` and `@threlte/extras` `useGltf()` instead of raw `GLTFLoader` or imperative Three.js renderers.
