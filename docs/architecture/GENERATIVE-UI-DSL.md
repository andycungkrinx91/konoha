# Konoha Generative UI Streaming DSL (`kui-1`)

Opt-in runtime UI streaming specification for `@jonin` (Issue #40 item 1). Build-time static scaffolding (`build_from_text`, `build_from_source`) remains independent and unchanged.

## 1. Transport & Chunk Format

`kui-1` uses newline-delimited JSON (**NDJSON**, UTF-8, one JSON frame per line). LLMs emit one compact object per line so the client decoder (`src/mcp/generative_ui/dsl.ts`) and `router_stream.ts` (`tryStreamTarget`) consume `onProgress.contentDelta` chunks progressively and validate and render components incrementally as tokens cross arbitrary chunk boundaries.

- **Control frames**:
  - `{"v":1,"type":"meta","title":"Ops Pulse","seed":"ops-pulse","theme":"dark"}`
  - `{"v":1,"type":"done"}`
- **Component frames**:
  - `{"v":1,"id":"hero-1","type":"hero","props":{...}}`
  - Optional `"parent":"sec-1"` attaches a child component inside a `section` container; top-level nodes omit `"parent"`.
- **Stream rules**:
  - Blank lines and surrounding markdown code-fence markers (` ```kui `, ` ```ndjson `, ` ```json `, ` ``` `) are ignored at frame boundaries.
  - Every completed line MUST pass strict `zod` schema validation (`src/mcp/generative_ui/schema.ts`) **before** entering the render tree.
  - Invalid lines emit a structured rejection (`UNKNOWN_COMPONENT`, `MALFORMED_PROPS`, `XSS_PAYLOAD`, `DISALLOWED_URL`, or `MALFORMED_CHUNK`) and are **never** rendered.

## 2. Component Vocabulary (10 Primitives)

| Type | Required Props | Optional Props | Notes |
|---|---|---|---|
| `hero` | `title`, `summary` | `eyebrow`, `slides` (array of `{title,subtitle?,badge?,imageUrl?}`), `primaryAction` (`{label,href}`) | 3D perspective glassmorphic hero (`>= 3` slides renders interactive stage metadata) |
| `section` | None | `title`, `subtitle`, `layout` (`"stack" \| "bento" \| "split"`), `columns` (`1 \| 2 \| 3`) | Groups child nodes referencing `parent` |
| `card` | `title` | `subtitle`, `badge`, `icon`, `href`, `ctaLabel`, `accent` (`1 \| 2 \| 3 \| 4`) | Frosted glassmorphic card (`kui-glass`) |
| `metric` | `label`, `value` | `delta`, `trend` (`"up" \| "down" \| "flat"`), `icon`, `accent` (`1 \| 2 \| 3 \| 4`) | Numeric KPI card |
| `media` | `src`, `alt` | `caption`, `aspect` (`"16/9" \| "4/3" \| "1/1"`) | Enforces media URL scheme allowlist |
| `badge` | `label` | `tone` (`"neutral" \| "accent" \| "success" \| "warn"`), `icon` | Compact pill indicator |
| `button` | `label` | `href`, `action`, `variant` (`"primary" \| "glass" \| "ghost"`), `icon` | Link pill when `href` is set; otherwise renders a `<button type="button" data-kui-action="...">` control (never an empty `href`) |
| `list` | `items` | `ordered` (`boolean`) | Renders items (`{title,detail?,icon?,href?}`) on both root nodes and `section` child nodes across all 4 targets |
| `table` | `columns`, `rows` | `caption` | Bounded tabular strings (`rows[i].length <= columns.length`), rendered with `<caption>`/`<thead>`/`<tbody>` across root and child nodes |
| `callout` | `title`, `body` | `tone` (`"info" \| "success" \| "warn"`), `icon` | Glassmorphic status notice |

Icons use a curated Phosphor icon allowlist (`sparkle`, `chart-line-up`, `lightning`, `shield-check`, `stack`, `compass`, `pulse`, `rocket`, `terminal-window`, `layers`, `check-circle`, `warning`, `info`, `arrow-right`, `globe`, `cube`, `sliders`, `eye`).

## 3. Security & URL Guards

- **XSS & HTML Injection Denial**: Text fields reject HTML tag syntax (`<script`, `</script`, `<iframe`, `<svg`, `<style`, `<img`, any `<tag>`), inline event handlers (`onclick=`, `onerror=`, `onload=`, `on*=`), `srcdoc=`, CSS `expression(...)`, and HTML-entity/control-character obfuscated equivalents (`XSS_PAYLOAD`).
- **URL Scheme Allowlist**:
  - `href` links allow `https:`, `http:`, `mailto:`, `#fragment`, and single-slash relative `/path` (rejecting protocol-relative `//host`).
  - `src` / `imageUrl` media URLs allow `https:`, `http:`, and single-slash relative `/path`.
  - `javascript:`, `data:`, `vbscript:`, `file:`, and `blob:` (including control-char or entity-encoded variants) are rejected with `DISALLOWED_URL`.
- **Output Escaping**: `src/mcp/generative_ui/renderer.ts` escapes all interpolated text and attribute values and never emits raw HTML directives (`dangerouslySetInnerHTML`, `{@html}`, `v-html`, `[innerHTML]`).

## 4. Model Router & 4-Framework Parity

- **Inference & Progressive Delta Streaming**: `src/mcp/generative_ui/router_stream.ts` routes inference exclusively through `src/mcp/three_asset/model_router.ts` (`resolveChatTargets` + `sendChatMessage` with `createTargetFailoverState`). External cloud UI gateways are prohibited. `tryStreamTarget` wires `onProgress.contentDelta` (`stream: true`) into `KuiStreamDecoder` and `StreamReducer` so component events fire before request completion, reconciling trailing text if `response.text` extends streamed chunks and falling back cleanly when a mock or non-streaming target omits deltas.
- **Design Tokens**: `src/mcp/generative_ui/tokens.ts` derives `--g1..--g4`, `--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas`, `--fg-primary`, `--fg-muted`, `--bg-glass`, `--border-hairline`, `--glass-blur` (`20px` light / `24px` dark), `--glass-highlight`, `--glass-specular`, `@supports not (backdrop-filter: blur(1px))` solid fallback, and `backdrop-filter: blur(var(--glass-blur, 20px)) saturate(180%)` from `src/mcp/build_spec_common.ts`.
- **Target Parity & Component Identifier Guard**: Validated trees compile uniformly across both root and `section`-child nodes to `nextjs`, `sveltekit`, `nuxt`, and `angular` bespoke components using Phosphor icons (`@phosphor-icons/react`, `@phosphor-icons/svelte`, `@phosphor-icons/vue`, `@phosphor-icons/web`) and `.kui-glass` surfaces, including per-type rendering for `list`, `table`, and `button` `action` controls. `resolveSafeComponentName` enforces valid JS identifier syntax (`VALID_COMPONENT_NAME_RE`) and rejects reserved keywords (`RESERVED_JS_IDENTIFIERS` such as `default`, `class`, `function`), falling back to `KonohaGenerativeView` (`KonohaGenerativeViewComponent` in Angular).
- **Verification**: `tests/test_generative_ui_stream.ts`.
