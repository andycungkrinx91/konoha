---
name: threlte-3d-virtual-office
description: Production architecture for 3D floating-island AI agent virtual offices in Svelte 5 + Threlte v8 + Three.js: multi-island staging, glowing Catmull-Rom spline arcs, holographic monoliths, 2.5D animated avatars, Operations/Performance glass HUD, radar minimap, and adaptive CPU/iGPU fallback.
tags:
  - jonin
  - threlte
  - threejs
  - 3d-web
  - virtual-office
  - hud
  - svelte5
---

# Threlte 3D Floating-Island Virtual Office

Use this skill when building or overhauling real-time 3D multi-agent command centers and virtual offices in Svelte 5 + Threlte v8 + Three.js (zero extra runtime dependencies; all primitives come from `three`, `@threlte/core`, and `@threlte/extras`).

## 1. Spatial Staging & Zoom-Out Composition
- **Multi-Island Divisional Hierarchy**: Arrange 4 distinct floating rocky/tech island platforms in a dark celestial void:
  - **Command Center** `(0, 0, 0)`: Central holographic monolith, council desks, rotating runic ring.
  - **Engineering & Labs** `(-56, 8, -36)`: Workstations, glowing monitors, holo-screen.
  - **Intel & Scout Courtyard** `(56, 5, -36)`: Archives, watchtower, glowing lanterns, hovering scout landmark.
  - **Security & Gate Perimeter** `(0, -10, 56)`: Barrier gate, sealing obelisks, braziers.
- **Zoom-Out Default View**: Frame all 4 floating islands, orbital arcs, and central monolith simultaneously in one panoramic shot. Clicking any island or agent smoothly flies the camera in via damped `useTask` interpolation; clicking background or `Overview` zooms smoothly back out.
- **Glowing Spline Connectors**: Connect Command Center to outer islands with `THREE.CatmullRomCurve3` + `TubeGeometry` using additive-blended GLSL flow shaders, plus `THREE.InstancedMesh` chakra pulse particles triggered by live backend handoffs and tool dispatches.
- **Living 2.5D Agent Avatars**: Render existing `/ninjas/*.webp` sprites on 3D pedestals with continuous foot-anchored breathing, status ground rings (`working` emerald pulse, `waiting_for_user` amber seal, `needs_look` crimson alert, `standby` dim blue), and crisp floating nameplates + active tool chips.

## 2. HUD, Minimap & Navigation Overlays
- **Top Status Bar**: Village title, live SSE connection state, active ninja count, and instant view switcher (`3D Village` | `2D Village` | `Table`).
- **Left Glass HUD Panel** (Tailwind v4 `@theme` glass tokens, WCAG AA contrast):
  - **Operations**: `Working`, `Waiting for you`, `Needs a look`, `Standby`, `Team load X/Y`.
  - **Performance**: Live browser `FPS`, `Render per frame (ms)`, `Stutters (10s)`, `3D load (draw calls · triangles)`, `Browser memory`, plus live backend `Server CPU (%)`, `Server delay (ms)`, and `Server memory (MB)`.
- **Top-Right Circular Radar Minimap**: Top-down 2D projection of all 4 islands, live colored agent dots, and camera heading; clicking an island dot focuses the 3D camera.
- **Bottom Division Quick-Jump Bar**: Compact cards for each island division plus an `Overview (Zoom Out)` button.

## 3. Adaptive Render Budget & CPU/iGPU Fallback
- **Budget Targets**: `<= 20` draw calls, `<= 35,000` triangles, `< 4ms` frame time on discrete GPUs. Merge static island rocks/props via `BufferGeometryUtils.mergeGeometries` and dispose all geometries, materials, and textures on destroy.
- **Adaptive DPR**: Monitor 60-frame sliding window in `useTask` and scale DPR dynamically (`2.0` if `<10ms`, `1.5` if `10–14ms`, `1.0` if `14–18ms`, `0.75` if `>18ms`), capped by `renderCapabilities.ts`.
- **Graceful Fallback**: When WebGL is unavailable, CPU mode is selected, or `prefers-reduced-motion` is enabled, disable heavy bloom/particles and allow seamless fallback to the 2D Canvas/SVG village without console errors.

## 4. Modularity & Verification
- Keep every `.svelte` and `.ts` file `<= 700` lines (aim for `120–300` lines per focused scene/HUD module).
- Never instantiate raw `new THREE.WebGLRenderer()` manually; always use Threlte `<Canvas>` and `useThrelte()`.
- Verify with `pnpm --dir apps/web run check`, `pnpm --dir apps/web run test:unit`, `pnpm build:web`, `node scripts/lint.ts`, `npx aislop scan --changes`, and Playwright E2E tests (0 console/page errors).
