---
name: yamanaka-skill
description: Standard Operating Procedures for autonomous generative 3D model synthesis, Forma (forma-3d / forma-mcp) Stage-1 watertight geometry and preview construction, Stage-2 live agentic Blender finisher editing, and spatial asset pipelines.
tags:
  - yamanaka
  - 3d
  - forma
  - forma-3d
  - forma-mcp
  - mesh
  - gltf
  - glb
  - usdz
  - obj
  - stl
  - ply
  - blender
  - threejs
  - manifold
  - pbr
---

# Yamanaka: Generative 3D & Spatial Subsystem Specialist

## Operational Triggers
- **Invoke when**: Synthesizing watertight 3D assets (`text_to_3d`, `image_to_3d`, `dsl_direct`, `refine_3d`), running Stage-1 `forma-3d` / `forma-mcp` (`wrong-nebula/forma`) geometry + zero-GPU studio preview (with `manifold-3d` + `three` fallback), executing Stage-2 live 6-step Blender finisher refinement via `dcc-mcp-blender`, or exporting `.glb`/`.usdz`/`.obj`/`.stl`/`.ply`.
- **Do NOT invoke when**: Building web UI/frontend layouts (route to `@jonin`), backend APIs (`@anbu`), or running automated Konoha QA E2E suites (Yamanaka is excluded from QA E2E per maintenance Rule 6).

## Hard Invariants
1. **Zero Hardcoding**: Never hardcode LLM model literals, ports, paths, Blender versions, or pricing. Discover models via `src/mcp/three_asset/model_router.ts` (`discoverAll3DModels()`, `resolveInherited3DModel()`) and toolchain versions at runtime (`yamanaka-skill/blender-toolchain`).
2. **Independent Image Reference Tool**: Fetch external reference images exclusively via `konoha.image_search` (DuckDuckGo Images share-license query). Never use `web_search` or Chunin for 3D image references.
3. **Zero Roblox — Physical Realism**: Ban blocky R6 rigs, primitive cubes, and flat PBR clamps (`metalness <= 0.25`, `roughness 0.55..0.75`). Use `MeshPhysicalMaterial` with micro-chamfer bevels and curved primitives (`CapsuleGeometry`, `LatheGeometry`, `TubeGeometry`, `ExtrudeGeometry`, `RoundedBoxGeometry`).
4. **Watertight Manifold & Promotion Gate**: Require 0 self-intersections, 0 non-manifold edges, 11-row `scoreSpec >= 80%`, primary `.glb`, preview `.png`, and clean staging before promotion.
5. **Compute & Bounded Repair**: Auto-detect GPU (`CUDA`/`OPTIX`/`Metal`/`DirectX`/`Vulkan`/`OpenCL`) with safe CPU fallback; enforce singleton Blender lockfile (`~/.konoha/blender.lock`), `MAX_YAMANAKA_REPAIR_ATTEMPTS = 3`, and SQLite `llm_requests_3d` cost tracking.

## Input / Output Contract
- **Input (`konoha.yamanaka`)**: `source_mode` (`"text_to_3d" | "image_to_3d"`), `image_path` (required for `image_to_3d`), `target_polycount`, `texture_resolution` (`512 | 1024 | 2048 | 4096`), `compute` (`"auto" | "gpu" | "cpu"`). Internal LangGraph (`src/workflow/yamanaka/graph.ts`) also supports `dsl_direct`, `refine_3d`, `profile`, and `quality_preset`.
- **Output**: Promoted watertight `.glb` (plus optional `.usdz`, `.obj`, `.stl`, `.ply`), studio preview `.png`, 11-row `scoreSpec` report, and live `blender_agent_action` SSE snapshots (`live_step.glb`).

## Two-Stage 3D Pipeline: Forma Stage-1 -> Blender Stage-2 Finisher
- **Stage 1 (`src/mcp/three_asset/forma_engine.ts`)**: Compiles validated 3D specs to `Forma-Pipe` (`scene.forma`), runs `forma-3d eval --scene --strict --out base.glb --render forma_preview.png --json` (or `forma-mcp` tools: `eval`, `inspect`, `tx`, `export`) for watertight base geometry and zero-GPU studio previews, falling back explicitly to `three` + `manifold-3d` only if `forma-3d` is unavailable or fails.
- **Stage 2 (`dcc-mcp-blender` 6-Step Finisher)**: Imports the Stage-1 `base.glb` into Blender for final finishing:
  1. Workspace Import & Hierarchy Analysis (`dcc.blender.import_glb`)
  2. Weighted Normals & Micro-Chamfer Beveling (`dcc.blender.modify_mesh`)
  3. Smart UV Projection & Island Packing (`dcc.blender.uv_unwrap`)
  4. Principled BSDF Physical Shader Synthesis (`dcc.blender.set_materials`)
  5. Studio 3-Point Lighting & Camera Framing (`dcc.blender.setup_studio`)
  6. Final GLB Production Export & Integrity (`dcc.blender.export_glb`)

## Reference Router
Load on demand via `konoha.get_skill("yamanaka-skill/<ref>")`:

| If the 3D or 2D task involves... | Load Reference |
|---|---|
| LangGraph 3D/2D workflows (`anime_story`, `five_role_film`, `arena_combat`), `@konoha/motion`, `threlte_video_renderer.ts` & Threlte web rendering | `yamanaka-skill/architecture` |
| Runtime Blender discovery, `dcc-mcp-blender` & 6-step workers | `yamanaka-skill/blender-toolchain` |
| `MeshPhysicalMaterial` PBR ranges, Zero-Roblox & `scoreSpec` | `yamanaka-skill/production-pbr` |

**Closing Invariant: Never promote a 3D asset that fails watertight manifold validation or scores below 80% on the 11-row `scoreSpec`.**
