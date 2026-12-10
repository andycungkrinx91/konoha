# Yamanaka 3D, 2D Cinematic Art & Motion Architecture

## Overview
The Yamanaka subsystem spans two explicit `@langchain/langgraph` workflows (`StateGraph`), an unlocked pure-script 4-mode creative studio (`src/workflow/yamanaka/creative_studio.ts`), deterministic motion primitives (`@konoha/motion`), and Threlte web rendering — with **zero Blender dependency**:
1. **Pure-Script 2D/3D Creative Studio (`src/workflow/yamanaka/creative_studio.ts`)**: Generates `2d_image`, `2d_video`, `3d_image`, and `3d_video` from deterministic scripts across 7 artistic styles (`makoto_shinkai`, `ghibli_painterly`, `cyberpunk_noir`, `ukiyo_e_ink`, `dark_fantasy_cel`, `synthwave_vector`, `surrealist_dreamscape`), wired to Web UI `/yamanaka` (`PureScriptStudioCard.svelte`), CLI (`konoha yamanaka --output-type`), and MCP (`konoha.yamanaka`).
2. **Headless Forma 3D Asset Pipeline (`src/workflow/yamanaka/graph.ts`)**: `buildYamanaka3DGraph` backed by SQLite `STRICT` persistence (`KonohaCheckpointSaver`), using `forma-3d` / `forma-mcp` in `build_base` and `refine_forma` (with `three` + `manifold-3d` fallback).
3. **2D Anime Story Pipeline (`src/workflow/yamanaka/anime_story/graph.ts`)**: `buildAnimeStoryGraph` (`runAnimeStoryWorkflow`) for storyboard compilation, Chunin CC0/CC-BY reference lookup, parallel prep, 4-stem audio mastering, and Threlte WebGL2 MP4 rendering (`MAX_SVG_BYTES = 256_000` in `llm_2d_art_synthesizer.ts`).

---

## 3D Pipeline State Schema (`Yamanaka3DStateAnnotation`)
- `jobId`: Unique job identifier (`job_<timestamp>_<hex>`).
- `nonce`: Cryptographic nonce for staging isolation.
- `sourceMode`: `text_to_3d` | `image_to_3d` | `dsl_direct` | `refine_3d`.
- `status`: Multi-stage lifecycle (`synthesizing_spec`, `parsing_dsl`, `validating_base_mesh`, `refining_forma`, `validating_final_asset`, `promoting_asset`, `completed`, `failed`).
- `profile`: `production_pbr` | `realistic` | `premium_stylized` | `draft`.
- `qualityPreset`: `low` | `normal` | `high` | `ultra`.
- `requestedComputeMode`: `auto` | `gpu` | `cpu`.
- `effectiveComputeMode`: `gpu` | `cpu` (automatic CPU fallback if physical GPU is absent).
- `baseGlbPath`, `liveGlbPath`, `refinedGlbPath`, `previewPngPath`.
- `scoreSpecPre`, `scoreSpecPost`: Structured 11-row validation scores.
- `repairAttempts`: Bounded by `MAX_YAMANAKA_REPAIR_ATTEMPTS = 3`.
- `liveAgentSteps`: Telemetry stream of headless Forma 3D refinement actions (`forma_agent_action`).
- `inputTokens`, `outputTokens`, `totalTokens`, `estCostUsd`: Deterministic token/cost accounting.

## 3D Circuit Breakers
1. `yamanaka-llm-synthesis`: 3 failures in 60s window trips circuit to OPEN.
2. Headless Forma fallback: when `forma-3d` is unavailable or fails, `build_base` and `refine_forma` fall back cleanly to deterministic `three` + `manifold-3d` watertight geometry (`forma_3d_three_fallback`).
3. `MAX_YAMANAKA_REPAIR_ATTEMPTS`: Repair loop is capped at 3 iterations to prevent runaway token spend.

---

## 2D Anime Story & Motion Workflows

### Anime Story LangGraph (`src/workflow/yamanaka/anime_story/graph.ts`)
- **Entry & Spec Types (`story_schema.ts`, `prompt_to_spec.ts`)**: `buildAnimeStoryGraph` compiles `AnimeStorySpec` (`StoryShotSpec`, `StoryCharacterSpec`, `StoryDialogueCue`, `StoryMotionCue`, `StoryBackdropPlateSpec`, `StoryAssetQuerySpec`, `StoryAudioLanguage`, `StoryDubLanguage`) via `compilePromptToStorySpec` and validates continuity with `validateAnimeStorySpec`.
- **11 Nodes**: `yamanaka_intake` -> `chunin_reference_search` -> parallel (`inoichi_story_plan`, `ino_image_prep`) -> `yamanaka_coordinate` -> `sai_audio_master` -> `sai_visual_render` -> `inojin_qa_review` -> `yamanaka_delivery` | `targeted_remediation` | `yamanaka_fail`.
- **5 Conditional Routers (`anime_story/routing.ts`)**: `routeAfterStoryIntake`, `routeAfterReferenceSearch`, `routeAfterStoryCoord`, `routeAfterQualityReview`, `routeAfterStoryRemediation`, with `MAX_REMEDIATION_ATTEMPTS = 2`.
- **4-Stem Audio Mastering (`anime_story/audio_master.ts`, `stem_audio_master.ts`)**: Runs multi-speaker TTS (`edge-tts` / `piper`) with optional dialogue translation and FFmpeg `adelay` / `amix` / EBU R128 normalization into `mix.wav` and `dub_<lang>.wav`.

### Companion 2D Modules
- **Five-Role Film Graph (`src/workflow/yamanaka/five_role_film/graph.ts`)**: `buildFiveRoleFilmGraph`, the 10-node 5-role predecessor without `chunin_reference_search`.
- **Arena Combat Renderer (`src/workflow/yamanaka/arena_combat/pipeline.ts`)**: Config-driven 90-second 2D duel (`ArenaCombatSpec`, JSON schema `version: "4.0"`) producing procedural SVG frames, 4-stem WAV audio (`voices`, `combat_sfx`, `energy_sfx`, `bgm`), and `render.sh`.

### `@konoha/motion` & Threlte Rendering (`threlte_video_renderer.ts` + Web UI)
`packages/motion/` stays dependency-free in `primitives` (`MOTION_LIMITS`: `maxStaticHoldFrames = 4`, `maxCueLeadFrames = 3`, `defaultFps = 24`, no random or wall-clock calls).

The video renderer (`src/mcp/three_asset/threlte_video_renderer.ts`) integrates `@konoha/motion` into `renderEpisodeWithThrelte`. It calls `buildEpisodeContactSheetPlan`, `buildEpisodeCameraTrack`, `evaluateEpisodeCameraPose`, and `validateEpisodeMotion` before driving Playwright Chromium WebGL2 (`__renderFrame`) capture and FFmpeg MP4 muxing (`h264_nvenc` or `libx264`), while Web UI viewports (`IslandPlatform.svelte`, `ThrelteGlbPreviewScene.svelte`, `ThreeViewportScene.svelte`, `AnimeEpisodeScene.svelte`) use `@threlte/core` and `@threlte/extras` `useGltf()`.
