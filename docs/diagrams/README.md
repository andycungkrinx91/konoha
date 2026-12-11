# Konoha diagrams

`konoha-architecture.drawio` is the canonical editable source for the repository architecture diagrams. It contains nineteen pages covering every logical diagram embedded in the README and documentation, including the 3D subsystem (Yamanaka pipeline), multi-agent orchestration, and production security gates. Each owner also keeps a synchronized Mermaid companion for native Markdown rendering and text review, except page 08 in the README, which embeds `assets/konoha-orchestration-flow.webp` — a Tokubetsu-template render of that page, not a projection of the drawio XML, so its labels are kept aligned by review rather than derived.

**Format policy:** Draw.io owns editable geometry, page layout, and presentation routing. Mermaid owns Markdown-native rendering. The two formats must keep the same semantic nodes, relationships, titles, and implementation anchors; their visual layouts may differ.

**Synchronization checklist:**

- Page title and scope match.
- Current component and client names match implementation.
- Directional relationships and important labels match.
- Canonical `genin-skill` naming is used; `deep-code-explorer` is never a current diagram node.
- Draw.io ports/waypoints and Mermaid layout both keep dense flows readable.
- Bridge ownership is explicit: embedded Konoha aggregate gateway `127.0.0.1:19999` for local model multiplexing.


| Page | Scope | Markdown owner | Implementation anchors |
|---|---|---|---|
| 01 System Architecture | Multi-client support (Antigravity CLI/IDE, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, OMP), orchestration, MCP (konoha, aislop), persistence, workspace | `docs/ARCHITECTURE.md` | `apps/mcp-server/`, `apps/cli/` (`bin/cli.ts`), `apps/web/`, `packages/{contracts,primitives,kernel,domain,adapters}/` |
| 02 Runtime Query Lifecycle | Prompt, skill retrieval, code search, delegation, synthesis | `docs/ARCHITECTURE.md` | `apps/mcp-server/`, `packages/domain/`, `packages/adapters/` |
| 03 MCP Tool and Skill Routing | `sannin` routing to 58 canonical tools in the manifest and ninja agents with manifest-driven MCP tool parity (`genin`, `kage`, `chunin`, `jonin`, `anbu`, `tokubetsu-jonin`, `akatsuki`, `yamanaka`; `jonin` embeds `taste-skill`; all official agents receive anti-slop guidelines; `references/i-have-adhd.md` is embedded for ADHD shaping); includes 6 Document Engineering tools (`document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `diagram_export`, `animation_export` with canonical Animated WebP), `website_ai_detector` (CLI `konoha detect-ai`) and `docs_ai_detector` (Web UI text paste mode, CLI `konoha detect-docs`, `POST /api/v1/detect-docs/text`) | `docs/ARCHITECTURE.md` | `apps/mcp-server/`, `src/mcp_tool_manifest.json`, `src/mcp/tool_dispatch.ts`, `src/templates/agents.yaml`, `packages/domain/`, `packages/adapters/` |
| 04 LLM Bridge Gateway | Bridge selection, provider boundaries, sidecar protocol retries, and cross-platform port termination (:19999) | `docs/LLM-BRIDGE-GATEWAY.md` | `packages/adapters/src/bridge/`, `packages/kernel/src/platform_utils.ts` |
| 05 Search Fallback Chain | SearXNG, DuckDuckGo, Startpage, Wikipedia fallback | `docs/SETUP-SEARXNG.md` | `apps/mcp-server/` (`src/server.ts`), `src/mcp/web_search.ts`, `packages/primitives/src/search_policy.ts` |
| 06 Skill Registry Installation | Template/package sync, skills.sh registry proxy, Web UI 1-click install, multi-directory migration, SQLite FTS5 and vector retrieval | `docs/ADDING-SKILLS.md` | `src/templates/skills/`, `packages/skills/`, `packages/domain/`, `packages/kernel/`, `packages/adapters/`, `apps/cli/` (`bin/cli.ts`) |
| 07 Token Footprint Comparison | Folder loading versus bounded FTS5 retrieval, dynamic baseline telemetry, and transcript caching | `README.md` | `packages/domain/`, `packages/kernel/`, `packages/adapters/` |
| 08 Orchestrator Task Artifact Flow | Structured delegation, isolated task dirs, Kage confidence gate, and synthesis | `README.md` | `apps/mcp-server/`, `packages/domain/`, `packages/adapters/` |
| 09 Jonin Taste-Skill Frontend Engine | Anti-slop standards, Taste Dials, multi-framework targets (Next.js, SvelteKit, Nuxt, Angular) | `docs/ARCHITECTURE.md` | `apps/mcp-server/` (`src/server.ts`), `src/mcp/build_spec*.ts`, `packages/domain/src/workflow/jonin-builder/` |
| 10 Persistent Project Context & Auto-Compaction | Stack detection, project invariants, hybrid FTS5 `rowid` + Granite vector recall with MiniLM cross-encoder reranking, U-curve zero-lost-in-the-middle memory ordering, atomic tool-call compaction, and unified deterministic token-bounded prompts (< 8 KB, 100% prefix cacheability) | `docs/ARCHITECTURE.md` | `packages/domain/src/memory_brain*.ts`, `packages/domain/src/persona_memory*.ts`, `packages/kernel/src/vector_*.ts`, `packages/adapters/src/bridge/request_budget.ts` |
| 11 Kage Pre-Delivery Reviewer Workflow Gate | 8-phase orchestration state machine & LangGraph.js StateGraph + `@langchain/core` specialist chains (v2.2.32), Two-Stage HITL Gates (Gate 1: Plan Approval `pending_plan_approval`, Gate 2: Delivery Sign-Off `pending_human_signoff`), Native SDLC Governance (Definition-of-Readiness DoR pre-dispatch gate, cross-provider second opinion, SDLC task status block gate), Zero-AI-Slop Pre-Gate with `CircuitBreaker` fail-safe degrade (threshold=2, recovery=120s, SIGTERM) and dynamic mtime cache invalidation, Autonomous Kage → Anbu Remediation Loop, 98% Minimum Confidence Gate (≥ 98%), 100% task execution verification, clean evidence validation, security & CVE audit | `docs/ARCHITECTURE.md`, `docs/ALL-WORKFLOW-DIAGRAMS.md` | `src/mcp/langgraph/`, `src/mcp/workflow.ts`, `packages/domain/src/workflow/kage-reviewer/sdlc_manager.ts`, `packages/kernel/src/circuit_breaker.ts`, `tests/test_anti_slop_gate.ts` |
| 12 CLI Upgrade & Progress Engine | 7-stage interactive upgrade pipeline with NVIDIA CUDA 12+ / CPU ONNX auto-detection (`ONNXRUNTIME_NODE_INSTALL=skip` fallback, Fixes #62), progress reporting, non-destructive user skill and config preservation, in-process runtime sync, cross-client MCP registration | `docs/ARCHITECTURE.md` | `packages/kernel/src/onnx_compute.ts`, `bin/commands/upgrade.ts`, `bin/lib/upgrade_pm.ts`, `bin/lib/upgrade_pm_error.ts`, `bin/lib/upgrade_registry.ts`, `bin/commands/init.ts`, `bin/lib/upgrade_verify.ts`, `bin/lib/runtime_install.ts` |
| 13 QA Automation Workflow | Bounded token-preserving pipeline, Playwright scoped exploration, flow declaration (`tests/e2e/flows/*.json`), deterministic `qa_codify`, `qa_e2e_run` RED/GREEN loop, remediation fix branches (Anbu backend / Jonin UI), Zero-AI-Slop gate, Anbu QA evidence (`run_id`), Kage review gate | `docs/QA-AUTOMATION.md` | `packages/domain/src/workflow/qa-automation/`, `packages/domain/src/workflow/jonin-builder/live_browser_monitor.ts`, `packages/adapters/src/`, `src/file_tools_router.ts`, `tests/e2e/` |
| 14 Remote Access & Telegram Inbound/Outbound | Zero-emoji task reporting, whitelisted long polling daemon (`/run`, `/status`, `/savings`, `/kage`), chat ID gating, dynamic OMP session detection, outbound webhook engine | `docs/TELEGRAM_INTEGRATION_GUIDE.md`, `docs/ALL-WORKFLOW-DIAGRAMS.md` | `packages/adapters/src/telegram/`, `packages/kernel/src/webhook_manager.ts`, `bin/commands/webhook.ts` |
| 15 Inbound Prompt Queue & Worker Pipeline | Argon2id encrypted password login with timing-safe verification, protected password reset with session invalidation, SQLite prompt queue and atomic inbox mirror, SvelteKit Remote Access dashboard | `docs/TELEGRAM_INTEGRATION_GUIDE.md`, `docs/ALL-WORKFLOW-DIAGRAMS.md` | `packages/adapters/src/http/`, `packages/domain/src/queue/`, `packages/kernel/src/`, `apps/web/src/` |
| 16 Akatsuki Security Controls & Dual-Mode Lab Lifecycle | Dual-mode security engine (Blue defensive SAST / Red unprivileged sandbox with written RoE), unprivileged Docker/LXC lab container lifecycle, offensive tool execution, non-Akatsuki agent fail-closed persona firewall, Phase 8 security review gate | `docs/ALL-WORKFLOW-DIAGRAMS.md` | `packages/domain/src/workflow/akatsuki/`, `bin/commands/akatsuki.ts` |
| 17 Yamanaka Image-to-3D Asset Pipeline | `build_from_source` / `build_from_text` prompt intake, prompt-aware archetype routing, spec synthesis with richness floor, Headless Forma 3D build & refinement (`forma-3d` / `forma-mcp`, zero Blender) through weld / UV / finalize geometry quality, quality ladder (low 3,000 · normal 12,000 · high 35,000 · ultra 85,000 polygons), Three.js `RoomEnvironment` + `PMREMGenerator` IBL preview render, GLB + preview artifacts with measured byte and triangle labels, GPU telemetry and readiness gate. The LangGraph asset state machine (init → synthesize_dsl → validate_pre → build_base → refine_forma → validate_post → promote, with a repair loop) is drawn on page 18, not here. | `docs/ALL-WORKFLOW-DIAGRAMS.md`, `assets/konoha-yamanaka-3d-flow.webp` | `src/mcp/three_asset/index.ts`, `src/mcp/three_asset/forma_engine.ts`, `src/mcp/three_asset/geometry_quality.ts`, `src/mcp/three_asset/preview_renderer.ts`, `src/workflow/yamanaka/graph.ts`, `src/workflow/yamanaka/creative_studio.ts`, `packages/kernel/src/gpu_telemetry.ts`, `src/doctor_3d.ts` |
| 18 LangGraph.js Orchestration Runtime | `@langchain/langgraph` StateGraph runtime: orchestrator nodes and retry loop, terminal budget/error states, guarded nodes and conditional routers. Page also covers the Yamanaka asset graph and SQLite checkpointing. | `docs/ARCHITECTURE.md`, `assets/konoha-langgraph-flow.webp` | `apps/mcp-server/`, `packages/domain/src/`, `packages/adapters/src/` |
| 19 Guardrail Denial & Human-in-the-Loop Resolution | Fail-closed PreToolUse, Stop/session_stop/agent_before_settle, and extension hooks across 8 harnesses (`~/.konoha/runtime/active_sessions.json` `spawn_pending` parent-write lock + child dispatch tracking), denial codes with named Konoha alternatives, three-way HITL menu (block / accept with risk / cancel), scoped expiring exceptions in `.konoha/guardrail-exceptions.json`, append-only audit in `.konoha/guardrail-audit.jsonl` | `docs/SECURITY.md` | `src/project_konoha_mcp_guardrail.ts`, `src/guardrail_hitl.ts`, `scripts/konoha_project_mcp_guard.ts`, `packages/domain/src/workflow/sannin-orchestrator/active_sessions.ts`, `packages/primitives/src/workflow_hook_snippet.ts` |

**Animated WebP projection:** every tab above has a rendered animated WebP. Fourteen are projected from Draw.io XML to 2400×1632 by `node scripts/generate_drawio_flow_webp.ts` (`--list` to enumerate targets, `--only=<slug>` to re-render one, `--coverage` to re-assert topology equality), while six of the 20 tabs — the multi-card workflow diagrams, listed below with the seventh Tokubetsu-only asset that has no tab — are rendered via `node scripts/generate_tokubetsu_flow_webp.ts`: `konoha-orchestration-flow.webp` at `2400×1350`, plus `konoha-jonin-flow.webp`, `konoha-kage-gate.webp`, `konoha-qa-flow.webp`, `konoha-telegram-flow.webp`, `konoha-akatsuki-flow.webp`, and `konoha-anbu-flow.webp` at `2400×1520`. `konoha-anbu-flow.webp` matches no tab, which is why `TOKUBETSU_OWNED_ASSETS` holds seven names while only six tabs route to it. A drawio edit on one of those six tabs does not reach the asset: update the matching template (`generateOrchestrationHtml`, `generateJoninHtml`, `generateKageHtml`, `generateQaHtml` in `scripts/lib/tokubetsu_flow_templates.ts`; `generateTelegramHtml`, `generateAkatsukiHtml`, `generateAnbuHtml` in `scripts/lib/tokubetsu_flow_anbu.ts`) and re-render with `--only=<slug>`. Nine published Draw.io names are frozen (`CANONICAL_NAMES` in `scripts/lib/drawio_flow_svg.ts`), with `TOKUBETSU_OWNED_ASSETS` preserved during default Draw.io projections; the remaining Draw.io tabs derive `konoha-flow-NN-<slug>.webp` from the page name, and the Production ingress tab renders as `konoha-web-ingress-flow.webp`. Draw.io projection output is uniformly 2400×1632 (1200×816 CSS at `deviceScaleFactor 2`); each page is fitted with `fitScale = min(1200*(1-0.04)/pageWidth, 816*(1-0.04)/pageHeight)` — a 4% canvas margin, so a 1600×1000 or 1650×1000 tab letterboxes and no shape, label or connector touches the border. Visual grammar comes from the shipped Konoha QA kit rather than from drawio styling: white rounded cards with a hued top bar and soft shadow, dashed `flow-path` connectors over a soft `bg-track`, mono `◈ agent` tags, dotted paper and a brand wash. Drawio owns topology and positions; cards, lanes, diamonds and text stay **static at opacity 1** for the whole loop and only the connectors animate (travelling pulse phased by flow order + dash march). Each file carries 24 frames at 12 fps (`loop: 0`).

## Cloud Architecture Diagrams (Official AWS / GCP / Azure Style)

> **Architectural Invariant:** Konoha is a 100% local, self-contained MCP orchestrator running on Node.js and local SQLite with zero AWS cloud dependencies. The full-infrastructure diagram (`konoha-infrastructure-architecture.drawio`) uses standard AWS/GCP stencils strictly as conceptual visual analogies for architecture reviews (e.g., representing local queue workers or SQLite tables with standard cloud iconography), not as deployed cloud infrastructure.

In addition to `konoha-architecture.drawio`, `konoha-infrastructure-architecture.drawio` provides a dedicated 18-page professional cloud architecture edition modeled in official industry cloud architecture styling (AWS 2024 / GCP / Azure official stencils and group containers). Seventeen tabs reuse the architecture edition's pages one-for-one; the eighteenth replaces its page 15 (`Inbound Prompt Queue & Worker Pipeline`) with `19 Authenticated Local Web UI & Ingress Queue`, so the shared 17 project to the same animated WebPs and only page 19 has its own render (`konoha-web-ingress-flow.webp`). Every tab is drawn with official cloud palettes, VPC and Security Group containers, and crisp orthogonal connectors:

| Page | Scope | Cloud Architecture Stencils | Systems Covered |
|---|---|---|---|
| 01 System Architecture | Multi-tier cloud topology across developer workstations, MCP API gateway, agent compute grid, DoR & Zero-AI-Slop security gates, and storage cluster | AWS Cloud, VPC, Corporate Data Center, API Gateway, Lambda, Database, S3 | Full Konoha Architecture |
| 02 Runtime Query Lifecycle | End-to-end prompt resolution, skill search, code indexing, agent dispatch, and final synthesis | AWS Workspaces, API Gateway, Step Functions, OpenSearch, S3 | Query Lifecycle |
| 03 MCP Tool and Skill Routing | Sannin MCP router, tool dispatch, Taste Dials, and specialized ninja agent execution | AWS API Gateway, Lambda Functions, EventBridge, CloudWatch | Tool & Skill Routing |
| 04 LLM Bridge Gateway | Local LLM bridge proxy, port 1313 and 19999 endpoints, provider failover, and health state store | AWS Transit Gateway, VPC Router, ElastiCache, Aurora DB | Bridge Gateway |
| 05 Search Fallback Chain | Multi-engine SearXNG ingress, DuckDuckGo, Startpage, and Wikipedia fallback chain | AWS API Gateway, Route 53, CloudFront, Lambda | Search Engine |
| 06 Skill Registry Installation | Registry proxy, CLI installer, migration engine, and SQLite FTS5 vector store | AWS CodeArtifact, S3, ECS, OpenSearch | Skill Registry |
| 07 Token Footprint Comparison | Raw context vs bounded MCP retrieval comparative telemetry | AWS Cost Explorer, CloudWatch Metrics, S3 | Token Telemetry |
| 08 Orchestrator Task Artifact Flow | Structured delegation, isolated task dirs, Kage confidence gate, and synthesis | AWS Step Functions, EventBridge, EFS, S3 | Task Artifact Flow |
| 09 Jonin Taste-Skill Frontend Engine | Taste Dials, anti-slop rules, and 4-framework builders (Next.js, SvelteKit, Nuxt, Angular) | AWS Amplify, Lambda, CloudFront, S3 | UI Builder Engine |
| 10 Persistent Project Context & Unified Token-Bounded Prompts | Tech stack detection, project invariants, and single deterministic token-bounded prompt architecture (< 8 KB) | AWS DynamoDB, Systems Manager Parameter Store, S3 | Context Memory Bank |
| 11 Kage Pre-Delivery Reviewer Workflow Gate | 8-phase SDLC state machine, DoR gate, Zero-AI-Slop gate, and 98% confidence firewall | AWS Shield, WAF, Audit Manager, Security Hub | SDLC Governance Gate |
| 12 CLI Upgrade & Progress Engine | 7-stage interactive upgrade pipeline, pulse timers, and atomic client sync | AWS Systems Manager, CodeDeploy, CloudWatch | CLI Upgrade Pipeline |
| 13 QA Automation Workflow | Bounded token QA pipeline, Playwright explorer and codifier, and RED/GREEN loop | AWS Systems Manager, Device Farm, Lambda, S3 | QA Automation Pipeline |
| 14 Remote Access & Telegram Inbound/Outbound | Zero-emoji task reporting, whitelisted long polling, bi-directional command ingress, and session switcher | AWS API Gateway, SQS, SNS, Lambda, DynamoDB | Telegram Remote Ingress |
| 19 Authenticated Local Web UI & Ingress Queue | Loopback Argon2id session gate on port 1404, Telegram long-poll ingress, atomic SQLite prompt-queue mirror, and the autonomous worker dispatch branch | AWS API Gateway, SQS, DynamoDB, S3, ECS, SNS | Local Web UI & Ingress Queue |
| 16 Akatsuki Security Controls & Dual-Mode Lab Lifecycle | Dual-mode security architecture, unprivileged sandbox provisioning, network isolation, and persona authorization firewall | AWS Security Hub, Inspector, GuardDuty, ECS Unprivileged Fargate, IAM Policies | Akatsuki Security Controls |
| 17 Yamanaka Image-to-3D Asset Pipeline | Headless Forma 3D build & refinement (zero Blender), archetype routing, quality ladder, and IBL preview render with measured artifacts | AWS Batch, Step Functions, S3, CloudWatch | Image-to-3D Asset Pipeline |
| 18 LangGraph.js Orchestration Runtime | Durable StateGraph execution: guarded nodes, `@langchain/core` specialist chains, conditional routers, retry loops, and SQLite checkpointer resumption | AWS Step Functions, EventBridge, SQS, DynamoDB | LangGraph.js Runtime |

## Dedicated Yamanaka workflow diagrams

Yamanaka maintains two separate single-page draw.io sources covering 2D cinematic art/anime/motion and headless Forma 3D mesh/video pipelines:

| Draw.io Source | Page | Markdown Owner | Implementation Anchors |
|---|---|---|---|
| `yamanaka-2d-workflow.drawio` | `Yamanaka 2D Anime Production Workflow` | `docs/YAMANAKA-2D-WORKFLOW.md` | `src/workflow/yamanaka/creative_studio.ts`, `src/workflow/yamanaka/anime_story/`, `five_role_film/`, `arena_combat/`, `stem_audio_master.ts`, `src/mcp/three_asset/threlte_video_renderer.ts`, `packages/adapters/src/http/web/controllers/yamanaka_studio_controller.ts`, `yamanaka_creative_routes.ts`, `packages/motion/` |
| `yamanaka-3d-workflow.drawio` | `Yamanaka 3D Asset & Headless Forma 3D Workflow` | `docs/YAMANAKA-3D-WORKFLOW.md` | `src/workflow/yamanaka/graph.ts`, `src/workflow/yamanaka/creative_studio.ts`, `src/workflow/yamanaka/*_stage.ts`, `src/mcp/three_asset/forma_engine.ts`, `packages/adapters/src/http/web/controllers/model_3d_controller.ts`, `model3d_refine_controller.ts` |

## Source policy

- Edit the `.drawio` source directly rather than duplicating a diagram definition in Markdown.
- Markdown pages link to the target page and source file for navigation.
- The diagram uses Draw.io-native XML with explicit page names, cell IDs, and labeled orthogonal edges, and all runtime terminology is verified against the implementation before any diagram change is accepted. Verified first.

## Export

The Draw.io desktop CLI is optional during repository maintenance. When available, export a clean preview and editable deliverables from the repository root:

```bash
drawio -x -f png --width 2000 -o docs/diagrams/konoha-architecture.png docs/diagrams/konoha-architecture.drawio
drawio -x -f svg -e -o docs/diagrams/konoha-architecture.svg docs/diagrams/konoha-architecture.drawio
drawio -x -f pdf -e -o docs/diagrams/konoha-architecture.pdf docs/diagrams/konoha-architecture.drawio
```

If the binary is named `draw.io`, substitute that name. Do not commit generated exports unless they are intentionally reviewed; the editable `.drawio` file remains canonical.

Validate the `.drawio` and animated WebP diagram suite with the repository test runners:

```bash
node tests/test_diagram_sync.ts
node tests/test_documentation_diagrams.ts
node tests/test_flow_diagram_style_lock.ts
node tests/test_all_assets_webp.ts
```

## Screenshot generators and their render stack

The two diagram generators (`scripts/generate_drawio_flow_webp.ts` and `scripts/generate_tokubetsu_flow_webp.ts`) drive headless Chromium through the declared `playwright` dependency, shell out to an `ffmpeg` on `PATH` with `libwebp_anim` support, and write every `assets/konoha-*.webp`.

The other six generators (`generate_screenshots.ts`, `render_fullscreen_assets.ts`, `render_uniform_core_screenshots.ts`, `generate_all_command_screenshots.ts`, `generate_real_demo_gifs.ts`, and `generate_premium_flow_gifs.ts` through `lib/premium_gif.ts`) reach `lib/shared.ts`, which requires `@napi-rs/canvas` (`^1.2.0`) and `gifenc` (`^1.0.3`). Both packages are declared in `package.json`, and the committed `demo-*.webp` assets remain authoritative and verified by `tests/test_all_assets_webp.ts`.
