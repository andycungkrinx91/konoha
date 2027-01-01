# 🌐 Konoha Web Configuration UI Guide

The **Konoha Web Configuration UI** is a local browser-based management dashboard for Konoha, powered by **SvelteKit 3** (`@sveltejs/kit` `^3.4.1` + `@sveltejs/adapter-node` `^6.0.6`), **Svelte 5** (`^5.59.2`), **Vite 8/Rolldown** (`^8.4.0`), and **Tailwind CSS v4** (`^4.3.5`), served directly by an embedded lightweight Node.js API server.

It provides a modern visual interface for configuration and monitoring tasks that otherwise require interactive terminal wizards (`konoha bridge create`, `konoha agent skill`, `konoha savings`, `konoha doctor`, etc.), **without adding any new business logic**: the UI is a thin visual layer over the exact same functions the CLI and SQLite database already use.

<p align="center">
  <img src="../assets/demo-web.webp" alt="Konoha SvelteKit 3 Web Configuration UI Demo" width="100%">
</p>

---

## 🚀 Quick Start (Optional Web UI)

The Web UI is **completely optional**. Konoha functions 100% independently from CLI and MCP tools without the UI running. `konoha ui` exposes exactly two subcommands: `start` and `build`.

### Foreground Mode

```bash
# Run in the foreground; the terminal is blocked until Ctrl+C
konoha ui start

# Custom port, headless (no browser popup)
konoha ui start --port 1404 --no-open

# Rebuild the SvelteKit bundle into apps/web/build
konoha ui build
```

### Single Instance

A second `konoha ui start` on a port that is already listening exits 1 with `Konoha Web UI is already running on …`.
Press Ctrl+C in the owning terminal before starting another. There is no background mode to race with: the only
persistent surface is the OS service below.

### Optional Boot-Time Service

```bash
konoha service install     # systemd --user on Linux, launchd on macOS
konoha service status
konoha service uninstall
```

`konoha service install` registers a `systemd --user` unit (`konoha-ui.service`) or a `launchd` LaunchAgent
(`com.konoha.ui.plist`) so the dashboard survives logout and restarts on failure.

### Lifecycle Notes

- **Port 1404 binds to loopback only.** Use `--port=<num>` to pick a different port.
- **The server holds the SvelteKit handler in memory**, so it keeps serving the build it loaded at startup. After
  `konoha ui build` (or an upgrade), Ctrl+C and `konoha ui start` again to serve the new bundle.
- **Stopping**: the terminal owns the process; Ctrl+C. If the terminal is gone, find the listener with `lsof -i :1404` and stop it, or run `konoha init --force`.

---

## 🛡️ Architecture & Security Model

```
konoha ui start
   │
   ├── Embedded API Server (`src/web_server.ts` facade → `packages/adapters/src/http/web/controllers/*.ts` compiled to `dist/`)
   │     ├── Bound to 127.0.0.1:1404 (Localhost only)
   │     ├── Password-only authentication via Argon2id encryption with timing-safe verification (packages/kernel/src/auth.ts)
   │     ├── Bootstrap credential ('konohagakure') with mandatory password change enforcement
   │     ├── Serves session token via HttpOnly cookie; exposes CSRF token via GET /api/v1/csrf
   │     ├── Requires X-Konoha-Web-Token on POST / PATCH / DELETE
   │     ├── Realtime updates via Server-Sent Events (/api/v1/events) with automatic background data refresh
   │     ├── Outbound Webhook Integration engine (Bearer, API Key, JWT, Custom Headers)
   │     └── Serves JSON API (/api/v1/*) over existing Konoha core functions
   │
   └── Frontend (apps/web/build/)
         ├── Built with SvelteKit 3 + Svelte 5 + Vite 8
         ├── Cyberpunk 3D Login Page with Procedural Three.js Rasengan, static chakra fallback & 3,000 ms auth timeline
         └── Theme Picker: 10 four-stop palettes grouped by category × explicit Light/Dark appearance,
             2,000 ms procedural 3D WebGL Rasengan transition
```

### Security & Authentication Hardening
- **Localhost Bound**: The server binds strictly to `127.0.0.1` by default.
- **Argon2id Password Encryption**: Passwords are encrypted server-side using Argon2id (`$argon2id$v=19$m=65536,p=4,t=3$...`) for maximum resistance to offline cracking, with timing-safe comparison and backward compatibility for existing salted scrypt hashes. Plaintext passwords are never stored or logged, and password arguments are passed via stdin rather than argv to prevent process inspection leaks.
- **Bootstrap Password Gating**: On first run `packages/kernel/src/auth.ts` provisions the bootstrap credential `konohagakure` (provisioning input only; never compared in the browser or echoed by the API) and persists only its encrypted verifier to `~/.konoha/web_auth.json` (mode `0600`). While `GET /api/v1/auth/status` reports `is_bootstrap: true` the login page renders only the two-field set-new-password form; the sign-in form is not shown and the default value is never displayed. `POST /api/v1/auth/setup-password` is reachable from the browser only with the required `X-Konoha-Web-Token` CSRF header and returns `403` once `is_bootstrap` is false. Sessions created from the bootstrap credential are gated (`403 requires_password_change`) until the password change is persisted; `/api/v1/auth/change-password` requires the current password and clears the flag only after the new verifier is durably written (in place + `fsync`, mode `0600`). Failed changes never clear the flag.
- **Credential Store Fail-Closed**: A present-but-unreadable or malformed `web_auth.json` never silently reinstalls the bootstrap credential; login returns `401`/`500`-class failures without leaking internals.
- **Authorized Password Reset & Session Invalidation**: Changing passwords or resetting to default from `/settings` requires valid current password authentication. Upon password update or reset, all active sessions are immediately invalidated (`destroyAllSessions()`) and the user is securely returned to the login screen.
- **Emergency CLI Password Reset**: If locked out, `konoha auth reset` atomically restores `web_auth.json` to the default bootstrap credential (`konohagakure`) with `is_bootstrap: true` and purges existing sessions without requiring an active web session.
- **SSE-Driven Data Refresh**: Upon successful authentication updates, the server broadcasts `auth_state_changed` over Server-Sent Events, enabling the web console to re-synchronize metrics in the background without manual browser refreshes.
- **Rate-Limiting Protection**: Repeated invalid login attempts trigger IP-based throttling (HTTP 429 lockout after repeated failures) to protect against brute-force attacks.
- **CSRF Token Invariant**: Every session generates a secure random token passed via the `X-Konoha-Web-Token` header for all state-changing mutations (`POST`, `PUT`, `PATCH`, `DELETE`). Requests missing or with an invalid token are rejected with HTTP 403 Forbidden.
- **Zero Raw Secrets Rendered**: API keys entered for local LLM bridges are write-only and never echoed back in plaintext.

---

## 📱 Features & Screens

### 1. 📊 System Dashboard & Live Agent Activity Spider (`Dashboard.svelte` & `AgentActivity.svelte`)

- Real-time CPU, RAM, disk mount metrics, active daemon statuses, and a **CVE Intelligence Status Card** summarizing indexed CVE counts, KEV count, last sync state, and direct link to `/cve`.
- **Live GPU Telemetry Card**: Hardware probe via `packages/kernel/src/gpu_telemetry.ts` (10 s TTL) reporting GPU model name, utilization percentage, VRAM usage/capacity, and temperature across NVIDIA (`nvidia-smi`), AMD ROCm (`rocm-smi`), Apple Silicon (`system_profiler`), or Windows WMI; displays `CPU compute only` (`no_data`) when no GPU probe responds.
- **Live Agent Activity & Spider Network (`/activity` under `Overview`)**:
  - Powered by `GET /api/v1/activity/live` (`packages/adapters/src/http/web/controllers/activity_controller.ts`) and real-time Server-Sent Events (`/api/v1/events`).
  - Interactive neural spider topology mapping connected client harnesses (8), active ninja agents, SDLC task boundaries, and MCP tool invocations.
  - **180-Degree Chakra Inversion Flip**: Clicking the kinetic spider core or the `Flip Spider` toolbar control triggers a smooth 180-degree spring flip animation while preserving all graph state and resuming autonomous patrol afterward.
  - **Viewport & Inspection Controls**: Smooth zoom (`50%` to `260%`), drag pan, `Reset View`, node inspection drawer with live token savings and query telemetry, and an **Accessible Table** view for `prefers-reduced-motion` and screen readers.
- **Interactive Command Bottom Dock (`BottomDock.svelte`)**:
  - Floating bottom dock with Gaussian spring magnification, active route pill transitions, and one-tap navigation across `Dashboard`, `Agent Activity`, `Ninja Agents`, `Skills & Vectors`, `SDLC Tasks`, `Token Savings`, and `Client IDEs`.
- **Yamanaka Creative Studio Navigation & `2.2.*` Test Gating (`navConfig.ts`, `BottomDock.svelte`, `Agents.svelte`)**:
  - `Yamanaka Studio` (`/yamanaka` 2D Studio and `/3d/maker` 3D Studio) appears in sidebar/bottom navigation with `Beta` badges (`apps/web/src/lib/shared/ui/navConfig.ts`, `apps/web/src/components/BottomDock.svelte`) and `SHOW_YAMANAKA_AGENT = true` in `Agents.svelte`, while `/3d/setup` and `/3d/maker` backend APIs remain optional/experimental in `v2.2.*` and automated `tests/test_yamanaka_*.ts` plus `tests/e2e/yamanaka_3d_studio.spec.ts` skip automatically when version matches `/^2\.2\./`.
  - `POST /api/v1/3d/setup/install` (replacing the legacy `/api/3d/install-tools` route) checks the managed headless Forma 3D (`forma-3d` / `forma-mcp`) toolchain via `ensureFormaInstalled()` and returns `{ success, engine: 'forma_3d_headless', components, updated_status, errors, logs }`. Any installer warning is returned as a string in `errors[]`, and `success` is `true` when either the install succeeds or `updated_status.ready` is `true` (Forma 3D available or Three.js/Manifold-3D fallback present). Blender and `dcc-mcp-blender` were retired in `v2.2.31`; `POST /api/v1/3d/setup/blender/launch` and `POST /api/v1/3d/setup/blender/close` both return HTTP `410 Gone`.

### 2. 🌉 Bridges Screen (`Bridges.svelte`)

- View all configured local LLM proxy bridges and gateway ports.
- Live status indicator and telemetry for the Konoha Bridge Router (port `19999`) and Bridge Sidecar (port `1313`).
- Daemon lifecycle controls: Start, Stop, and Restart the Bridge Gateway daemon directly from the UI.
- Interactive Served Models Browser (`/api/v1/bridges/models`): Inspect all served LLM models across active bridges.
- One-click toggle switch to enable/disable bridges without restarts.
- Create new bridges with provider presets (`openai`, `openai-compatible`, `anthropic`, `gemini`).
- Safe deletion with modal confirmation.
### 3. 👤 Subagents Screen (`Agents.svelte`)

- Manage the 9 official Naruto Ninja Ranks:
  - `✧ Sannin` (MCP Router & Orchestrator)
  - `⚑ Genin` (Codebase Exploration Scout)
  - `◎ Kage` (Village Leader & Architecture/Security Audits)
  - `▫ Chunin` (Intel & Web Research)
  - `♦ Jonin` (Elite UI/Frontend Builder)
  - `♠ Anbu` (Backend, DevOps & Bug Fixing)
  - `⬡ Tokubetsu-jonin` (Technical Writing & Scribe)
  - `🛡️ Akatsuki` (Red-Team Pentest & Blue-Team Security Gate, BlackOps Security Successor)
  - `❖ Yamanaka` (Generative 3D & Spatial Subsystem)
- Interactive embedded skill checkboxes: toggling instantly syncs `~/.agents/agents.yaml` and `konoha.db`. Primary dedicated skills (`kage-skill`, `jonin-skill`, etc.) are strictly preserved at priority index 0.
- **Official & Embedded Skills Visibility**: Cards accurately render all active embedded and official ninja subagent skills (`sannin-skill`, `genin-skill`, `kage-skill`, `chunin-skill`, `jonin-skill`, `anbu-skill`, `tokubetsu-jonin-skill`, `akatsuki-skill`, `yamanaka-skill`, `konoha`) with active status badges and smooth inside-card scrolling (`max-h-56 overflow-y-auto`).

### 4. 📚 Skills Management Screen (`Skills.svelte`)

- **3-Mode Search Switcher**:
  - `🔤 Local FTS5`: Instant full-text search with BM25 ranking across all local skills and references.
  - `⚡ Neural Vector`: 384-dimensional cosine similarity semantic search powered by IBM Granite Multilingual ONNX embeddings.
  - `🌐 skills.sh Registry`: Real-time global query against `skills.sh/api/skills` with exact parity to `konoha skill search <query>`, displaying rank, install count, GitHub author/repo source, and descriptions.
- **1-Click Skill Installation**:
  - Install any skill from `skills.sh` or Git repositories directly from the UI (`POST /api/v1/skills/install`) with non-interactive piped execution, automatic GitHub URL normalization, and instant SQLite FTS5 + Granite vector embedding migration.
- **Interactive Vector & Chunks Inspector & Re-Embedding**:
  - Skill detail modal includes a dedicated **Vector Embeddings & Chunks** tab displaying 384-dim Float32 vector samples (`vector_sample`), chunk index, and tokenized chunk text.
  - Vector status badge showing model (`IBM Granite Multilingual 384-dim`), indexed chunks, and RRF reranking metrics.
  - **On-Demand Neural Vector Re-Embedding**: Dedicated "Re-embed Vectors" 3D button in the action toolbar and skill card triggering `POST /api/v1/skills/reembed` to dynamically compute IBM Granite 384d ONNX embeddings for all skills with live feedback and SSE event synchronization.
- Create new skills directly in the browser with custom name, description, tags, and YAML frontmatter.
- Embed / Unembed skills to official ninja subagents with one click.
- Safe skill deletion with cascading foreign-key protection for chunk tables.
- One-click database re-indexing (`/api/v1/skills/reindex`).
- Click any skill to open an interactive modal with full markdown preview.

### 5. 📊 Token Savings Screen (`Savings.svelte`)

- **Unified Live Token Savings Metric**: Visual Savings (Tokens & Thought Reasoning) relative to the measured corpus baseline, computed from Konoha MCP tool-call telemetry. Fragmented Client Provider Breakdown has been removed for a clean, unified counter across all 8 supported clients. Percentages are data-derived; when no measurement exists the UI shows `no_data` (`—`) instead of a floor.
- Real-time token reduction telemetry:
  - Today Bytes Saved
  - Last 7 Days Bytes Saved
  - All-Time Bytes & Quota Saved (relative to measured corpus baseline; 60 to 90% reference benchmark, or no-data when unrecorded)
- Visual breakdown by MCP tool with interactive progress bars.
- **Interactive Savings by Tool Operation Dropdown**: Expandable accordion detailing exact byte reductions and invocation counts per tool operation matching `konoha savings` TUI.

### 6. 🧠 Persona Memory Screen (`Persona.svelte`)

- Visual management of episodic persona memories (`/persona`):
  - Filter and search memories across all 9 ninja agents.
  - Add new episodic memories with importance ratings (1 to 10).
  - Edit or delete memories with real-time SQLite persistence.
  - 100% parity with `konoha data memory` CLI.

### 7. 💾 Project Context Memory Screen (`Context.svelte`)

- Per-project context memory explorer (`/context`):
  - View persistent project tech stack (`framework`, `styling`, `package_manager`) with monorepo-aware stack detection (eliminating `Unknown` and `Standard CSS` fallback defaults).
  - Inspect verified architectural invariants and episodic learnings.
  - Edit project notes directly in the browser matching `konoha project` CLI.

### 8. ❖ Yamanaka 3D Model Maker Screen (`Model3DDesign.svelte`)

- Full-featured studio for spatial asset generation (`/3d/maker`):
  - **Text-to-3D & Image-to-3D Modes**: Synthesize 3D models from text prompts or reference images.
  - **Secure Image Upload**: Dedicated route `POST /api/v1/3d/upload-image` (12 MB cap, magic-byte MIME sniffing for PNG/JPEG/WebP, strict basename sanitization).
  - **Interactive Headless Forma 3D Pipeline Graph**: Animated 6-stage SVG visualization (`Intake` → `Build Mesh` → `PBR Shading` → `Refine Forma` → `Validate` → `Promote`) tracking real-time pipeline execution over Server-Sent Events (`GET /api/v1/3d/generate/:jobId/stream`).
  - **Multi-Stage Toolchain**: Prompt/image intake → watertight Manifold geometry base → PBR shading → headless Forma 3D refinement (`nodeRefineForma`, zero Blender) → GLB/PNG asset export.
  - **Output Knobs & Telemetry**: Configurable polycount budgets (5k/10k/30k/50k), texture resolutions (1k/2k/4k), PBR material toggles, recent 3D assets gallery, and live 3D token telemetry cards.
- **Yamanaka 2D Studio (`/yamanaka`)**: Pure-script 2D/3D Creative Studio (`2d_image`, `2d_video`, `3d_image`, `3d_video`) plus storyboard and 2D anime production (`/api/v1/yamanaka/*`).
- **Zero-Leakage Credential Vault (`/vault`)**: Manage encrypted credential aliases (`ak_sk`, `ssh_key`, `token`, `api_key`, `username_password`, `kubeconfig`, `secret`), import SSH/kubeconfig/AWS configs, edit host/tool/HITL policies, lock/unlock passphrase mode, inspect redacted `vault_audit` rows, and approve or reject live `VAULT_HITL` prompts (see [VAULT-GUIDE.md](VAULT-GUIDE.md)).
### 9. 🔍 SearXNG Web Search Screen (`Search.svelte`)

- Dedicated web search interface powered by a local SearXNG instance (`/search`), providing zero-API-key search across upstream providers without tracking.
- Instant search results with title, URL, snippet, and category badges.
- Full parity with `konoha search` CLI. Done.

### 10. 🎨 10 Refined Presets & Explicit Light / Dark Mode System

- **Default Appearance: Light Mode**: Default out-of-the-box appearance is strictly Light Mode, with Byakugan Deep Ocean as the active default preset.
- **Explicit Appearance Mode Selector**: Independently toggle between Light Mode and Dark Mode inside the Theme Picker (`themeState.setMode('light' | 'dark')`) with persistent storage across sessions. Switching appearance mode preserves the active preset, and switching presets preserves the chosen mode.
- **10 Visually Distinct Presets Across 3 Categories**:
  - *Cyberpunk*: Children of Midnight Violet, Byakugan Deep Ocean, Konoha Forest Aurora, Rasengan Cosmic Magenta
  - *Hacker*: Sharingan Royal Indigo, Hokage Crimson Flame, Anbu Abyssal Emerald, Sage Mode Nebula Orchid
  - *General UI*: Sound Imperial Bronze, Akatsuki Jade Matrix
- **Canonical 4-Gradient Theme System**: Every theme defines a calibrated 4-color gradient array (`--gradient-1` through `4`, `--gradient`, `--theme-grad-1` through `4`, `--theme-gradient`, `--theme-4gradient`, `--theme-4gradient-bar`, `--theme-4gradient-subtle`, `--theme-glow`), displayed with visual 4-stop swatch previews in `ThemeSwitcher.svelte` and a top accent bar.
- **Semantic Theme Contract**: `themeState.applyTheme()` writes the full contract for the active palette *and* appearance mode: `--theme-bg`, `--theme-surface`, `--theme-surface-raised`, `--theme-surface-hover`, `--theme-surface-active`, `--theme-overlay`, `--theme-text`, `--theme-text-secondary`, `--theme-muted`, `--theme-text-disabled`, `--theme-text-inverse`, `--theme-border`, `--theme-border-strong`, `--theme-border-subtle`, `--theme-border-hover`, `--theme-text-muted`, `--theme-focus`, `--theme-link`, `--theme-selection`, `--theme-success`, `--theme-warning`, `--theme-danger`, `--theme-info` (accent choices are luminance-checked against the surface) plus mode-aware `--shadow-3d`, `--shadow-3d-hover`, `--glass-edge`, and `--glass-highlight`.  Form controls, placeholders, and `:focus-visible` outlines in `app.css` read these tokens instead of browser defaults; status helpers (`badge-status-*`, `bg-status-*-soft`, `text-status-*`, `bg-status-*`, `bg-action-primary`) and the `/settings` password card also use them, so no fixed Tailwind status hue or `dark:` override remains in components.
- **Collapsible Submenu Accordion**: Sidebar navigation sections (`Overview`, `Clients & Finance`, `Tools & Integrations`, `Configuration`, `Operations`, `Resources`) feature interactive collapsible accordions that reveal sub-menus on click with smooth transitions and animated chevron indicators.
- **Collapsible Sidebar (Open/Close Toggle)**: Dedicated desktop sidebar toggle button (`[ ⇤ ]` / `[ ◨ ]`) in both sidebar brand header and top main header, allowing the central content stage to expand to 100% full screen width for maximum center workspace.
- **Mobile Bottom Dock & `More` Navigation Popover**: In mobile view (`< lg`), the top header omits any duplicate hamburger toggle while `BottomDock.svelte` anchors primary tabs at the bottom (`data-testid="konoha-bottom-dock"`) and a `More` button (`data-testid="dock-item-more"`) opens an accessible `role="dialog"` popover (`data-testid="konoha-dock-more-menu"`) providing access across all remaining routes and lock controls.
- **Footer Author Attribution Link**: The sidebar status footer embeds a permanent author attribution: `Created by Andy Setiyawan` with a high-contrast link to `https://www.linkedin.com/in/andy-setiyawan-452396170/` directly under the SQLite FTS5 status metrics.
- **Universal 5px Card Border-Radius Invariant**: Strict 5px border-radius (`border-radius: 5px !important`) enforced across ALL cards (`.glass-card-3d`, `.theme-card`, `.card`, `[class*="card"]`, modals, and metric tiles).
- **Enhanced Glassmorphism**: Amplified glassmorphism with 28px backdrop blur, 195% saturation, enhanced specular highlight edges (`--glass-edge`, `--glass-highlight`), and deep layered 3D shadows adapted to both Light Mode and Dark Mode.
- **Authentic Rasengan Theme Switcher FAB**: Universal floating circular FAB button in the bottom-right corner (`fixed bottom-6 right-6 z-[100]`) featuring an authentic spinning SVG Rasengan with orbiting electric lightning bolts outside the rasengan orb, multi-stop radial gradient chakra containment orb, rapid clockwise and counter-clockwise swirling spiral filaments, and a pulsing energy core (all palette-driven via `var(--color-primary)` / `var(--color-accent)`).
- **Refined Theme Picker Dialog**: The picker is a focus-trapped `role="dialog"` (`aria-modal`, `aria-labelledby`, `aria-describedby`) grouped by category (Cyberpunk / Hacker / General UI), with `aria-pressed` palette selection, visible "Active" marker, Escape/backdrop close, a quick Light/Dark toggle beside the FAB, and a polite live region announcing palette/mode changes. Palette names and four-stop gradients are unchanged.
- **2-Second Procedural 3D WebGL Rasengan Theme Transition**: Selecting any of the 10 themes triggers an epic 2-second procedural 3D Three.js Rasengan transition with dynamic theme palette, optical shatter flash (`animate-shatter-flash`), and ambient vignette that cleanly transitions the entire UI into the chosen palette without wall distortion, screen shaking, or countdown timers.
- **Unified 3D Button Theme Consistency**: Interactive buttons throughout all dashboard and telemetry views use 3D tactile depth (`.btn-3d`, `.btn-3d-primary`, `.btn-3d-secondary`) powered dynamically by the active theme's CSS variables (`--theme-4gradient`, `--color-surface`, `--color-border`), strictly eliminating un-themed hardcoded dark backgrounds in light mode.
- **Hardware-Accelerated 3D Motion**: Perspective tilt and hover animations (`scene-3d`, `tilt-3d`, `rise-3d`) with zero Chrome GPU lag and full `prefers-reduced-motion` support.
- **Accessible Typography & Modals**: Custom Svelte 5 runes modern animated ToastHost, ConfirmModal, and FormDialogModal dialogs with body scroll-lock and Escape/backdrop close.

### 11. 🩺 Environment Doctor Screen (`Doctor.svelte`)

- Comprehensive diagnostic audit and self-repair for all 8 supported coding clients (`Antigravity`, `Cursor`, `Claude Code`, `OpenCode`, `Command Code`, `Codex`, `Pi`, `OMP`), the 3D toolchain (headless Forma 3D, Three.js, Manifold-3D; zero Blender), the Credential Vault permissions (`konoha vault doctor`), Node.js, SQLite, and MCP integrations.
- Status badges: `HEALTHY`, `REPAIRED`, `ACTIVE`, `WARNING`, `FAILED`.
- "Run Auto-Repair" button at top to automatically resolve any missing or outdated integration templates.

### 12. 🔌 Coding Clients Screen (`Clients.svelte`)

- Status indicators for all 8 supported coding clients:
  - Antigravity IDE / CLI (`~/.gemini/config/mcp_config.json`)
  - Cursor IDE / CLI (`~/.cursor/mcp.json`)
  - Claude Code CLI (`~/.claude.json`)
  - OpenCode IDE (`~/.config/opencode/opencode.json`)
  - Command Code CLI (`~/.commandcode/mcp.json`)
  - Codex IDE / CLI (`~/.codex/config.toml`)
  - Pi (pi.dev) CLI (`~/.pi/agent/mcp.json`)
  - OMP Agent (`~/.omp/agent/mcp.json`)
- One-click Setup and Disconnect buttons.
- This screen reports MCP registration only. Slash-command deployment (`/konoha` prompt files) and parked agent-profile
  conflicts are surfaced by `konoha doctor` under *Slash Command (/konoha)*, *Slash Command Coverage*, and *Agent
  Profile Conflicts*, not here.

### 13. 📋 SDLC Tasks & Governance Screen (`Tasks.svelte`)

- Full visual dashboard for the Native SDLC Governance Layer (`/tasks`):
  - **Task Registry & Audit Trail**: Real-time listing of recorded tasks from the `sdlc_tasks` SQLite WAL table (`GET /api/v1/sdlc/tasks`), showing task status (`pending`, `in_progress`, `completed`, `blocked`), target files, implementing and reviewer subagents, and timestamps.
  - **Task Detail & Evidence Modal**: Inspect granular task evidence (`GET /api/v1/sdlc/tasks/:id` and `GET /api/v1/tasks/:id`), including full Definition-of-Readiness (DoR) diagnostics, validation output, and anti-slop audit history. The same payload returns `workflow` (`phase`, `plan`, `plan_path`, `brief`, `tasks`, `workflow_error`) for inline plan/brief/todo visibility (`TaskWorkflowDetailsPanel`), top-level `workflow_error` if `status.json` or `PLAN.md` fails to load, and `gate` for pending approvals: Gate 1 exposes `plan`, `plan_path`, `plan_sections`, `plan_source` and parsed `tasks`; Gate 2 exposes `completed_work`, `modified_files`, `validation_evidence`, `risks`, `confidence` and `report_path`. `POST /api/v1/sdlc/tasks/:id/approve` accepts `{ action, refinement }` (`approve`, `reject`/`regenerate`, `refine`, `remediation`) and returns `gate_result`.
  - **Interactive Definition-of-Readiness (DoR) Tester**: Test any task string and project path interactively (`POST /api/v1/sdlc/check-readiness`) to evaluate substance, keyword alignment, file existence, and placeholder detection before dispatch.
  - **Governance Configuration Toggles**: Manage project-level governance modes (`GET/PATCH /api/v1/sdlc/config`):
    - *DoR Mode*: Toggle between `advisory` (diagnostic warnings only) and `enforced` (strict dispatch blocking).
    - *Review Independence Mode*: Configure cross-provider second-opinion enforcement (`independent`, `same_bridge`, `relaxed`).

---

### 14. 🧭 Code Intelligence Screen (`CodeIntel.svelte`)

- Native code search over a repository path (`/code`), served by the in-process engine in `src/code_intel/` with no external MCP server, no Python, and no network call.
- `GET /api/v1/code/status` lists every indexed root with its file, symbol, and chunk counts plus `fts_available`; `POST /api/v1/code/search` runs one query and returns ranked snippets carrying `path`, `lines`, `language`, and `score`.
- Results come from the FTS5 index in `~/.konoha/konoha.db`, so a repository must be indexed once (`code_index`) before it is searchable; the page surfaces `degraded` when the runtime's SQLite lacks FTS5.
- 100% parity with the `code_status` and `code_search` MCP tools.

### 15. 🛡️ Native CVE Intelligence Screen (`/cve`, `CveIntelligence.svelte`)

- Local, isolated CVE triage and indexer console (`/cve`, `apps/web/src/routes/cve/+page.svelte`) backed by SQLite schema `v13` (`cve_*` tables) and `packages/adapters/src/http/web/controllers/cve_controller.ts`.
- **Dashboard Overview Card**: Surfaces total indexed CVEs, severity breakdown, CISA KEV count, and indexer health directly on `/` with one-click navigation into `/cve`.
- **Search, Severity Filter & Detail Inspector**: Browse CVEs by severity (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`), KEV flag, EPSS score, ecosystem/package, or free-text FTS5/hybrid search, and inspect CVSS vectors, affected packages, and authoritative references (`cve_v5`, `nvd`, `cisa_kev`, `first_epss`, `osv`).
- **Operator Indexer Controls**: View per-source checkpoints and job history, and trigger `Sync`, `Rebuild`, or `Retry` actions with automatic CPU fallback when no GPU/vector provider is loaded.
- **Authenticated API Surface & CSRF Enforcement**: All `/api/v1/cve/*` endpoints require an authenticated loopback Web UI session (`HttpOnly`, `SameSite: Strict` cookie), and all mutating `POST` routes enforce the CSRF token (`X-Konoha-Web-Token` / `X-CSRF-Token`) and 1 MiB body cap:
  - `GET /api/v1/cve/status` — aggregate counts, severity distribution, and KEV summary
  - `GET /api/v1/cve/search` — filtered severity, KEV, package, and hybrid/FTS5 search
  - `GET /api/v1/cve/:id` — full normalized CVE record, CVSS metrics, affected ranges, and references
  - `GET /api/v1/cve/indexer/status` — source checkpoints, embedding/FTS5 readiness, and recent jobs
  - `POST /api/v1/cve/indexer/sync` — trigger incremental sync across selected or all authoritative sources
  - `POST /api/v1/cve/indexer/rebuild` — rebuild FTS5 and chunk/vector indices from stored CVE records
  - `POST /api/v1/cve/indexer/retry` — retry failed or incomplete indexer jobs

## 🛠️ Development & Building

To modify or rebuild the web frontend:

```bash
# Install frontend dependencies
pnpm --dir apps/web install

# Run Vite dev server with hot reload
pnpm --dir apps/web run dev

# Build production distribution bundle (also writes apps/web/build/build-meta.json)
pnpm run build:web
```

`pnpm --dir apps/web run build` runs `vite build && node write-build-meta.ts` (executing `apps/web/scripts/write-build-meta.ts`), which stamps `apps/web/build/build-meta.json` with `{ "version": "<apps/web/package.json version>", "builtAt": "<ISO>" }`.

A build directory counts as a source only when it holds **all three** of `handler.js`, `build-meta.json`, and a `version` string inside that metadata equal to the CLI version. `apps/web/package.json` is copied into the build by `vite`, so its `version` field proves nothing: it is the manifest of the *source*, not a record of the build. `readBuildMeta(dir)` is the single reader for this rule:

| State | `resolveWebBuildSource` result | `shouldBuildWebUiOnDemand` reason |
|---|---|---|
| `handler.js` + metadata, version matches | accepted, `Web UI build accepted: … (v<x>)` | `verified` (no rebuild) |
| `handler.js` + metadata, version differs | `Skipping stale Web UI build <v> at <dir>` | `stale` (rebuild) |
| `handler.js`, no metadata | `Skipping unverified Web UI build at <dir>: missing build-meta.json` | `provenance-missing` (rebuild) |
| `handler.js`, metadata without `version` | rejected: `build-meta.json has no version` | `provenance-no-version` (rebuild) |
| metadata unparseable | rejected: `build-meta.json is not valid JSON` | `provenance-invalid` (rebuild) |
| no `handler.js` | rejected: `missing handler.js` | `no-handler` (rebuild) |

When every candidate is rejected, `resolveWebBuildSource` returns `null` and `installWebUiRuntime` builds on demand instead of copying an unverified tree. The install then reports one of two lines and nothing in between:

- `Web UI v<version> verified at <dest>`
- `ERROR: Web UI at <dest> is unverified (<reason>); reported version <version> is not claimed. Run \`pnpm run build:web\` and re-run \`konoha init\`.`

`_syncWebBuildOutput` validates the source metadata *before* touching the destination, stamps the destination `package.json` from that metadata, re-reads `dest/build-meta.json` after copying, and removes the destination build directory if the verification fails, so a failed sync leaves no build rather than a lying one.

### 15. 🖥️ Headed QA & Provenance-Aware Memory Behavior

- **Headed QA runs on the host**:
  - `qa_e2e_run({ headed: true })` launches the project's own Chromium with a visible window; `CI=1` drops the flag. No container, viewer process, or second browser is involved, so nothing new appears on the network.
  - `GET /api/v1/activity/live` (`packages/adapters/src/http/web/controllers/activity_controller.ts`) keeps its existing graph payload and introduces no REST route for browser sessions.
- **Provenance-Aware Memory API Compatibility (`/api/v1/persona`)**:
  - Existing `/api/v1/persona` routes (`packages/adapters/src/http/web/controllers/skills_controller.ts`) delegate cleanly to `packages/domain/src/persona_memory.ts` / `packages/domain/src/memory_brain.ts` (returning provenance metadata on `GET`, filtering active records by default, and supporting optional `action: 'correct'` or provenance fields on `POST /api/v1/persona` without expanding REST route surface).
