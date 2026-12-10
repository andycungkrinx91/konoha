# Yamanaka 3D Generative Asset & Headless Forma 3D Workflow

**Konoha MCP Version:** v2.2.31  
**Scope:** Generative 3D asset synthesis (`text_to_3d`, `image_to_3d`, `dsl_direct`, `refine_mode`), Stage-1 & Stage-2 headless Forma 3D (`forma-3d` / `forma-mcp`, `wrong-nebula/forma`) watertight geometry and zero-GPU studio preview construction (with Three.js + Manifold-3D fallback), pure-script `3d_image` / `3d_video` turntable rendering (`src/workflow/yamanaka/creative_studio.ts`), and 3D storage promotion — **zero Blender dependency**  
**Editable Diagram Source:** [yamanaka-3d-workflow.drawio](diagrams/yamanaka-3d-workflow.drawio)  
**Primary Modules:** `src/workflow/yamanaka/graph.ts`, `src/workflow/yamanaka/creative_studio.ts`, `src/workflow/yamanaka/*_stage.ts`, `src/mcp/three_asset/*`  
**Web UI Routes:** `/3d/maker` (3D Studio Maker), `/3d/setup` (Headless Forma 3D Setup), and `/yamanaka` (Pure-Script 2D/3D Creative Studio + 2D Anime Studio)  
**Web Studio API:** `/api/v1/3d/*` (`packages/adapters/src/http/web/controllers/model_3d_controller.ts`, `model3d_refine_controller.ts`, `model3d_image_intake.ts`, `model3d_assets.ts`) and `/api/v1/yamanaka/creative/*` (`yamanaka_creative_routes.ts`)

> [!NOTE]
> Scope boundary: Headless Forma 3D mesh synthesis, refinement, and pure-script 3D image/video rendering (Blender and `dcc-mcp-blender` are retired in v2.2.31). See [YAMANAKA-2D-WORKFLOW.md](YAMANAKA-2D-WORKFLOW.md) for 2D cinematic pure-script image/video studio, 2D anime production, motion primitives, multi-stem audio mastering, and Threlte studio rendering.

---

## Quick Start (Presets, CLI & Web Studio)

Starting a 3D or 2D asset job needs just one style preset and a short prompt (`src/workflow/yamanaka/presets.ts`). Each preset populates polycount, texture resolution, PBR material profile, and compute defaults automatically while honoring explicit CLI or UI overrides.

### Five Curated Presets

| Preset ID | Default Mode | Target Polycount & Texture | Typical Subject |
|---|---|---|---|
| `product_shot` | `3d` | 35,000 polys, 2048px (`high`, `production_pbr`) | Studio props and hardware product renders |
| `character` | `3d` | 35,000 polys, 2048px (`high`, `premium_stylized`) | Stylized hero characters and articulated protagonists |
| `room` | `3d` | 24,000 polys, 2048px (`normal`, `realistic`) | Furnished interior workshop and environment layouts |
| `logo_3d` | `3d` | 25,000 polys, 2048px (`high`, `production_pbr`) | Beveled badges, crests, and geometric marks |
| `cinematic` | `2d` | 85,000 polys, 4096px (`ultra`, `realistic`) | High-detail storyboard reels (switches to 3D with `--mode 3d`) |

### CLI (`konoha yamanaka`)

```bash
konoha yamanaka --list-presets
konoha yamanaka "Weathered brass kunai pedestal" --preset product_shot --mode 3d --run
konoha yamanaka "Celestial crystal lantern" --output-type 3d_image --style makoto_shinkai --run
konoha yamanaka "Orbital cybernetic samurai helm" --output-type 3d_video --style cyberpunk_noir --run
konoha yamanaka "Glowing golden fox crest emblem" --preset logo_3d --quality ultra --json
```

Pass `--run` (or `--execute`) in `3d` mode to start `runYamanaka3DGraph`, or pass `--output-type 3d_image|3d_video --run` to invoke the pure-script headless Forma 3D creative studio (`dispatchYamanakaCreativeWorkflow`).

### Preset-First Web Studio (`/yamanaka` and `/3d/maker`)

Run `konoha ui start` and open `http://127.0.0.1:1404/yamanaka` (backed by `GET /api/v1/yamanaka/presets` and `GET /api/v1/yamanaka/creative/styles`). Use the **Pure-Script 2D & 3D Creative Studio** card (`PureScriptStudioCard.svelte`) to generate pure-script `2d_image`, `2d_video`, `3d_image`, or `3d_video` directly, or jump to `/3d/maker` for interactive headless Forma 3D mesh synthesis and refinement.

---

## 1. Architecture Overview

Yamanaka's 3D pipeline converts natural-language prompts, uploaded reference images, direct DSL specs, or refinement instructions into watertight `.glb` assets (with optional `.usdz`, `.obj`, `.stl`, and `.ply` exports) and studio preview `.png` renders.

Execution runs through a durable `@langchain/langgraph` `StateGraph` (`buildYamanaka3DGraph` in `src/workflow/yamanaka/graph.ts`) persisted via `KonohaCheckpointSaver` (with automatic `MemorySaver` fallback when no database handle is supplied) and bounded by `recursionLimit: 60` plus dual repair ceilings (`MAX_YAMANAKA_REPAIR_ATTEMPTS = 3` pre-Forma and `3` post-Forma).

### Supported Input Modes
- **`text_to_3d`**: Runs `image_search`, `asset_references`, `object_brief`, and `synthesize_dsl` before building the base mesh.
- **`image_to_3d`**: Reads an image uploaded to `POST /api/v1/3d/upload-image` (PNG, JPEG, or WebP up to 12 MB, verified by magic bytes) and runs vision and relief extractors (`vision_spec.ts`, `image_analysis.ts`, `image_relief.ts`) to derive geometry cues before DSL synthesis.
- **`dsl_direct`**: Passes an explicit `dsl` JSON payload straight in, keeping `scoreSpec` validation active.
- **`refine_mode` (Asset Fork)**: Forks an existing promoted asset through `POST /api/v1/3d/assets/:assetId/refine`, bypassing search and DSL synthesis so execution jumps from `init` to `refine_request` and `validate_pre`.

---

## 2. 3D LangGraph Workflow (16 Nodes, 7 Conditional Edges)

All 16 nodes and conditional transitions below map directly to `buildYamanaka3DGraph` (`src/workflow/yamanaka/graph.ts:456-512`) and `src/workflow/yamanaka/routing.ts`:

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'fontFamily': 'Inter, system-ui, sans-serif'}, 'flowchart': {'wrappingWidth': 360}}}%%
flowchart TD
    Start((START)) --> Init["init<br/>Create job, staging dirs &amp;<br/>compute selection"]

    Init -->|"refineMode = true"| RefineReq["refine_request<br/>Apply refineInstruction to parent spec<br/>&amp; record refineDiff"]
    Init -->|"refineMode = false"| ImgSearch["image_search<br/>DuckDuckGo share-license refs"]

    RefineReq -->|"errorCode set"| SettleFail["settle_refine_failure<br/>Mark fork job failed"]
    SettleFail --> End((END))
    RefineReq -->|"edited spec ok"| ValPre

    ImgSearch --> AssetRefs["asset_references<br/>Resolve refs &amp; image relief"]
    AssetRefs --> Brief["object_brief<br/>Archetype policy &amp; target brief"]
    Brief --> Synth["synthesize_dsl<br/>LLM/procedural DSL synthesis"]
    Synth --> ValPre["validate_pre<br/>11-row scoreSpec (pre_forma_base)"]

    ValPre -->|"passed OR<br/>repairAttempts &gt;= 3"| BuildBase["build_base (Stage 1)<br/>Forma (forma-3d / forma-mcp) -&gt; base.glb + forma_preview.png<br/>(Three.js + Manifold fallback) + live.glb SSE"]
    ValPre -->|"failed &amp; attempts &lt; 3"| Repair["repair<br/>Repair DSL / geometry spec"]

    Repair -->|"repairFromPostGate = false"| BuildBase
    Repair -->|"repairFromPostGate = true"| ValPost

    BuildBase --> RefineForma["refine_forma (Stage 2 Headless Forma 3D)<br/>forma-3d / forma-mcp PBR + studio lighting + watertight pass<br/>(zero Blender; deterministic three + manifold fallback)"]
    RefineForma --> Inspect["inspect<br/>Multi-view silhouette &amp; ratio check"]

    Inspect -->|"inspectShouldStop = false"| Fix["fix<br/>Compute pendingPatch"]
    Inspect -->|"inspectShouldStop = true"| ValPost["validate_post<br/>Post-Forma scoreSpec &amp;<br/>watertight manifold gate"]

    Fix -->|"pendingPatch non-empty"| BuildBase
    Fix -->|"no patch"| ValPost

    ValPost -->|"passed OR<br/>postRepairAttempts &gt;= 3"| Promote["promote<br/>Move staging GLB/PNG to permanent<br/>storage &amp; mark completed"]
    ValPost -->|"failed &amp; postAttempts &lt; 3"| RepairPost["repair_post<br/>Set repairFromPostGate = true &amp;<br/>increment postRepairAttempts"]
    RepairPost --> Repair

    Promote --> End
```

### Node Responsibilities

| # | Node | Source Module | Responsibility |
|---|---|---|---|
| 1 | `init` | `graph_nodes.ts`, `compute_selector.ts` | Initializes job staging/intermediate directories, selects GPU/CPU compute mode, and writes initial job state |
| 2 | `refine_request` | `refine_stage.ts`, `refine_dsl.ts` | Loads parent job/asset spec, applies `refineInstruction`, and outputs `refineDiff` (or `errorCode` on invalid fork) |
| 3 | `settle_refine_failure` | `graph_nodes.ts` | Persists failed status and error details when a refine fork aborts before geometry build |
| 4 | `image_search` | `image_search_stage.ts` | Queries DuckDuckGo share-license image references without routing through `web_search` or Chunin |
| 5 | `asset_references` | `asset_reference_stage.ts`, `vision_spec.ts`, `image_relief.ts` | Normalizes uploaded/fetched reference images and extracts dimensional cues |
| 6 | `object_brief` | `brief_stage.ts`, `spec_brief.ts`, `archetype_policy.ts` | Builds the object brief, silhouette targets, and archetype constraints |
| 7 | `synthesize_dsl` | `synthesize_stage.ts`, `model_router.ts`, `prompt_synthesizer.ts`, `creature_synthesizer.ts` | Synthesizes and validates the structured 3D DSL (`dsl_parser.ts`, `spec_schema.ts`, `part_library.ts`) |
| 8 | `validate_pre` | `graph.ts`, `style_profile.ts`, `db_3d_schema.ts` | Runs the 11-row `scoreSpec` check (Zero-Roblox PBR and proportion checks) and persists pre-refinement validation in SQLite |
| 9 | `repair` | `graph.ts` | Repairs failing specs; routes to `build_base` for pre-gate failures or `validate_post` when `repairFromPostGate` is set |
| 10 | `build_base` | `graph.ts`, `forma_engine.ts`, `scene_builder.ts`, `exporter.ts` | Stage-1 Forma (`forma-3d` / `forma-mcp`) compiles specs to `Forma-Pipe` (`scene.forma`), produces strict watertight `base.glb` + zero-GPU `forma_preview.png` (explicit fallback to Three.js + Manifold-3D on error), validates GLB header, publishes `live.glb`, and emits `base_mesh_ready` SSE |
| 11 | `refine_forma` | `graph.ts`, `forma_engine.ts` | Stage-2 Headless Forma 3D finisher: polishes PBR shaders, studio lighting, and watertight geometry (`forma_3d_headless` / `forma_3d_three_fallback`) with zero Blender dependency |
| 12 | `inspect` | `inspect_stage.ts`, `silhouette.ts`, `preview_stage.ts` | Inspects multi-view studio renders against silhouette height-to-width bounds and stops once clean or capped |
| 13 | `fix` | `inspect_stage.ts` | Generates `pendingPatch` adjustments; sends non-empty patches back to `build_base` (`rebuild`), otherwise proceeds to `validate_post` |
| 14 | `validate_post` | `graph.ts`, `db_3d_quality_ladder.ts` | Evaluates final post-Forma mesh metrics, manifold integrity, and 11-row `scoreSpec` |
| 15 | `repair_post` | `graph.ts` | Separates post-gate repair budget (`postRepairAttempts < 3`) from pre-gate attempts before entering `repair` |
| 16 | `promote` | `graph.ts`, `storage_manager.ts`, `db_3d_promotion.ts` | Promotes staging artifacts (`.glb`, `.png`, optional extra formats) to permanent asset storage and marks the job `completed` |

---

## 3. Headless Forma 3D Refinement & Studio Web API

During `refine_forma`, `src/workflow/yamanaka/graph.ts` drives `src/mcp/three_asset/forma_engine.ts` (`forma-3d` / `forma-mcp`) headlessly with zero GUI window or Blender dependency, streaming real-time `forma_agent_action` SSE events and staging snapshots to the Web UI:

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'fontFamily': 'Inter, system-ui, sans-serif'}, 'flowchart': {'wrappingWidth': 360}}}%%
flowchart LR
    API["Web UI / MCP Caller"] -->|"POST /api/v1/3d/upload-image<br/>POST /api/v1/3d/generate<br/>POST /api/v1/3d/assets/:id/refine<br/>POST /api/v1/yamanaka/creative/generate"| Ctrl["model_3d_controller.ts +<br/>model3d_refine_controller.ts +<br/>yamanaka_creative_routes.ts"]
    Ctrl --> Graph["runYamanaka3DGraph /<br/>runYamanakaCreativeStudio"]

    subgraph Forma["Headless Forma 3D Pipeline (zero Blender)"]
        direction TB
        S1["1. Compile scene.forma (Forma-Pipe DSL)"] --> S2["2. Evaluate watertight base.glb (forma-3d --strict)"]
        S2 --> S3["3. Headless PBR &amp; studio framing pass (refine_forma)"]
        S3 --> S4["4. Render studio PNG / 360° turntable MP4"]
        S4 --> S5["5. Three.js + Manifold-3D fallback if CLI absent"]
        S5 --> S6["6. Export GLB, USDZ, OBJ, STL, PLY"]
    end

    Graph --> Forma
    Forma -->|"live.glb &amp; live.png"| Staging["GET /api/v1/3d/staging/:jobId/live.glb<br/>GET /api/v1/3d/staging/:jobId/live.png"]
    Graph -->|"forma_agent_action SSE"| SSE["GET /api/v1/3d/generate/:jobId/stream"]
    Graph -->|"promote"| DB["SQLite 3D tables + Permanent Storage<br/>GET /api/v1/3d/assets/:id/download/:fmt"]
```

### 3D & Pure-Script Creative Web API Endpoints (`packages/adapters/src/http/web/controllers/`)

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/v1/3d/setup/status` | Reports headless Forma 3D readiness (`blender_removed: true`), compute backend, and local 3D status |
| `POST` | `/api/v1/3d/setup/install` | Provisions headless Forma 3D (`ensureFormaInstalled`) |
| `GET` | `/api/v1/3d/setup/models` | Lists dynamically discovered 3D-capable models via `model_router.ts` |
| `POST` | `/api/v1/3d/setup/blender/{launch,close}` | Retired in v2.2.31 — returns HTTP `410 Gone` directing callers to headless Forma 3D |
| `GET` | `/api/v1/yamanaka/creative/styles` | Lists all 7 cinematic art styles and 4 pure-script output modes (`2d_image`, `2d_video`, `3d_image`, `3d_video`) |
| `POST` | `/api/v1/yamanaka/creative/generate` | Runs pure-script 2D/3D image or cinematic video synthesis (`blender_used: false`) |
| `GET` | `/api/v1/yamanaka/creative/:jobId/:kind` | Serves generated pure-script artifacts (`image`, `svg`, `video`, `script`) |
| `POST` | `/api/v1/3d/upload-image` | Uploads a reference image (PNG/JPEG/WebP, 12 MB limit, magic-byte checked) |
| `POST` | `/api/v1/3d/generate` | Starts a new `runYamanaka3DGraph` job and returns `stream_url`, `live_glb_url`, and `live_png_url` |
| `GET` | `/api/v1/3d/generate/:jobId/stream` | Streams live SSE generation and headless Forma 3D action events |
| `GET` | `/api/v1/3d/staging/:jobId/live.glb` | Serves the latest intermediate staging `.glb` mesh |
| `GET` | `/api/v1/3d/staging/:jobId/live.png` | Serves the latest intermediate staging studio `.png` preview |
| `POST` | `/api/v1/3d/assets/:assetId/refine` | Forks a new child job and asset from an existing promoted 3D asset |
| `GET` | `/api/v1/3d/assets/:assetId/refine/stream` | Streams live SSE progress for a refinement fork |
| `GET` | `/api/v1/3d/jobs` & `/api/v1/3d/jobs/:jobId` | Lists 3D jobs or inspects one job's telemetry and validation rows |
| `GET` | `/api/v1/3d/assets`, `/api/v1/3d/assets/:assetId` & `/api/v1/3d/assets/:assetId/download/:format` | Lists promoted 3D assets, returns single-asset detail (skips `/refine` paths so the refine-fork controller handles them), and downloads exported files (`.glb`, `.usdz`, `.obj`, `.stl`, `.ply`) |
| `GET` | `/api/v1/3d/telemetry` | Returns 3D LLM token and cost telemetry (`?period=today\|week\|month\|all`) |

### Hard 3D Invariants
- **Runtime discovery (zero Blender)**: `model_router.ts` discovers models dynamically (`discoverAll3DModels`, `resolveInherited3DModel`), `forma_engine.ts` discovers `forma-3d` / `forma-mcp` at runtime, and `compute_selector.ts` probes CUDA, OPTIX, Metal, DirectX, Vulkan, or OpenCL with automatic CPU fallback.
- **No blocky rigs**: `style_profile.ts` and `geometry_quality.ts` require `MeshPhysicalMaterial`, micro-chamfer bevels, and curved primitives (`CapsuleGeometry`, `LatheGeometry`, `TubeGeometry`, `ExtrudeGeometry`, `RoundedBoxGeometry`).
- **Threlte web viewports & previews**: Browser 3D previews and floating-island viewports (`ThreeViewportScene.svelte`, `ThrelteGlbPreviewScene.svelte`, `IslandPlatform.svelte`) render inside Threlte (`@threlte/core`) and load GLB assets via `@threlte/extras` `useGltf()`, replacing raw `GLTFLoader` and imperative Three.js renderers.
- **Canonical handoff manifest (`asset_handoff.ts`)**: `src/mcp/three_asset/asset_handoff.ts` emits a versioned `manifest.json` (`1.0.0`) containing GLB scale, bounding box, vertex/triangle/manifold geometry metrics, and PBR materials alongside promoted assets.
- **Recovery & telemetry**: On startup, `web_server.ts` calls `recoverOrphanedJobs` (`storage_manager.ts`); token usage logs to `llm_requests_3d` (`db_3d_schema.ts`).

---

## 4. How to Use (Step-by-Step)

### Option A: Web UI (`/3d/setup` and `/3d/maker` — 3D-Only Studio)
1. Start the local Web Console and sign in at `http://127.0.0.1:1404`:
   ```bash
   konoha ui start
   ```
2. **Prepare the headless Forma 3D toolchain at `/3d/setup`**:
   - Inspect headless Forma 3D (`forma-3d` / `forma-mcp`), GPU/CPU compute hardware, and dynamically discovered 3D-capable models (`GET /api/v1/3d/setup/status`, `GET /api/v1/3d/setup/models`).
   - Run headless Forma 3D installation (`POST /api/v1/3d/setup/install`) — no external Blender GUI installation required.
3. **Generate or refine assets at `/3d/maker`**:
   - **Text-to-3D**: Enter a prompt, pick archetype (default `game-prop`), profile (`production_pbr`), quality preset, texture resolution (`512`–`4096`), and compute mode (`auto`, `gpu`, `igpu`, or `cpu`), then start generation (`POST /api/v1/3d/generate`).
   - **Image-to-3D**: Upload a PNG/JPEG/WebP reference (up to 12 MB) via `POST /api/v1/3d/upload-image` and generate with `source_mode: "image_to_3d"`.
   - **Live preview & fork refinement**: Monitor SSE stages (`GET /api/v1/3d/generate/:jobId/stream`) and live staging previews (`/api/v1/3d/staging/:jobId/live.glb` and `live.png`). Fork any promoted asset via `POST /api/v1/3d/assets/:assetId/refine` and download `.glb`, `.usdz`, `.obj`, `.stl`, or `.ply` from `~/.konoha/3d-output/`.

### Option B: MCP Tool (`konoha.yamanaka`)
From any connected MCP client (Antigravity, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, OMP), call `konoha.yamanaka` with schema-validated parameters (`src/mcp_tool_manifest.json`):
```json
{
  "task": "Generate a weathered brass kunai pedestal prop",
  "preset": "product_shot",
  "mode": "3d",
  "source_mode": "text_to_3d",
  "target_polycount": 25000,
  "texture_resolution": 2048,
  "compute": "auto",
  "project_path": "/absolute/path/to/repo"
}
```
Optional `preset` selects from `product_shot`, `character`, `room`, `logo_3d`, or `cinematic`, and optional `mode` accepts `"2d"` or `"3d"`. For image-to-3D via MCP, set `"source_mode": "image_to_3d"` and pass an absolute `"image_path"`. In the MCP tool schema, `source_mode` accepts only `"text_to_3d"` or `"image_to_3d"` (`dsl_direct` and `refine_mode` are internal graph and HTTP API modes, not MCP enum values), and `compute` accepts only `"auto"`, `"gpu"`, or `"cpu"` (no `"igpu"` value in the MCP enum; automatically falls back to CPU when no GPU is present).

### Option C: Authenticated REST & SSE API (`/api/v1/3d/*`)

Every `POST` call requires an authenticated Web UI session cookie plus `X-Konoha-Web-Token` from `GET /api/v1/csrf`. Run the three steps in order.
1. **Optional image upload (for `image_to_3d`)**:
   ```bash
   curl -s -b cookies.txt -H "X-Konoha-Web-Token: $CSRF" \
     -F "file=@reference.png" http://127.0.0.1:1404/api/v1/3d/upload-image
   ```
2. **Start a 3D generation job**:
   ```bash
   curl -s -b cookies.txt -H "Content-Type: application/json" -H "X-Konoha-Web-Token: $CSRF" \
     -d '{"prompt":"Weathered brass kunai pedestal","source_mode":"text_to_3d","archetype":"game-prop","profile":"production_pbr","requested_compute_mode":"auto","texture_resolution":2048}' \
     http://127.0.0.1:1404/api/v1/3d/generate
   ```
3. **Stream progress and download promoted asset**:
   ```bash
   curl -N -b cookies.txt http://127.0.0.1:1404/api/v1/3d/generate/<jobId>/stream
   curl -b cookies.txt -o asset.glb http://127.0.0.1:1404/api/v1/3d/assets/<assetId>/download/glb
   ```

---

## 5. Source Inventory & Verification Tests

### 3D Source Modules
- `src/workflow/yamanaka/`: `graph.ts`, `graph_nodes.ts`, `state_annotation.ts`, `routing.ts`, `workflows.ts`, `brief_stage.ts`, `image_search_stage.ts`, `asset_reference_stage.ts`, `synthesize_stage.ts`, `refine_stage.ts`, `preview_stage.ts`, `inspect_stage.ts`
- `src/mcp/three_asset/`: `index.ts`, `asset_handoff.ts`, `model_router.ts`, `model_router_chat.ts`, `dsl_parser.ts`, `spec_schema.ts`, `spec_brief.ts`, `prompt_synthesizer.ts`, `creature_synthesizer.ts`, `vision_spec.ts`, `vision_spec_helpers.ts`, `image_analysis.ts`, `image_relief.ts`, `svg_extruder.ts`, `part_library.ts`, `scene_builder.ts`, `scene_csg.ts`, `geometry_quality.ts`, `archetype_policy.ts`, `style_profile.ts`, `silhouette.ts`, `quality_levels.ts`, `output_size.ts`, `compute_selector.ts`, `blender_installer.ts`, `blender_refiner.ts`, `blender_worker_log.ts`, `blender_live_worker.py`, `blender_worker_compute.py`, `blender_worker_gpu_failover.py`, `blender_worker_materials.py`, `blender_worker_views.py`, `preview_renderer.ts`, `exporter.ts`, `storage_manager.ts`, `db_3d_schema.ts`, `db_3d_queries.ts`, `db_3d_promotion.ts`, `db_3d_quality_ladder.ts`, `refine_dsl.ts`, `profile_vocabulary_migration.ts`, `headless_shim.ts`, `dep_loader.ts`, `raster_decoder.ts`
- `packages/adapters/src/http/web/controllers/`: `model_3d_controller.ts`, `model3d_refine_controller.ts`, `model3d_image_intake.ts`, `model3d_assets.ts`

### Automated Test Suites
- `tests/test_yamanaka_langgraph_pipeline.ts` — Full 3D LangGraph execution, repair gates, and promotion
- `tests/test_yamanaka_refine_fork.ts` — Refine-fork branch (`refine_request`, `settle_refine_failure`, parent-child lineage)
- `tests/test_yamanaka_web_api.ts` — `/api/v1/3d/*` HTTP endpoints, upload validation, SSE streams, and asset downloads
- `tests/test_yamanaka_compute_and_installer.ts` — GPU/CPU compute selector and Blender installer/session handling
- `tests/test_yamanaka_image_search.ts` & `tests/test_yamanaka_asset_references.ts` — Reference image search and visual cue stages
- `tests/test_yamanaka_asset_handoff.ts` & `tests/test_blender_materials_and_lighting.py` — Canonical `manifest.json` handoff extraction, geometry validation, and Blender worker PBR/lighting unit specs (`test_yamanaka_*.ts` withheld from `tests/run_all.ts` via `UNRELEASED_PREFIXES`; Python suite runs outside `run_all.ts`)
- `tests/test_yamanaka_db_check_before_apply.ts` & `tests/test_agent_yamanaka_exposure.ts` — DB safety checks and agent exposure
- `tests/e2e/yamanaka_3d_studio.spec.ts` — Playwright 3D Studio end-to-end suite (note: per Konoha Maintenance Rule 6 and [CI.md](CI.md), Yamanaka suites are held out of standard automated QA gates)
