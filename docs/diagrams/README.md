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
| 01 System Architecture | Multi-client support (Antigravity CLI/IDE, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, OMP), orchestration, MCP (konoha, aislop), persistence, workspace | `docs/ARCHITECTURE.md` | `src/server.js`, `src/db.js`, `src/vector_search.js`, `src/agent_manager.js`, `bin/cli.js` |
| 02 Runtime Query Lifecycle | Prompt, skill retrieval, code search, delegation, synthesis | `docs/ARCHITECTURE.md` | `src/server.js`, `src/prompt_hook.js` |
| 03 MCP Tool and Skill Routing | `sannin` routing to 58 tools in manifest (56 canonical + 2 deprecated) and ninja agents with full manifest-driven MCP tool parity (`genin`, `kage`, `chunin`, `jonin`, `anbu`, `tokubetsu-jonin`, `akatsuki`, `yamanaka`; `jonin` embeds `taste-skill`; all official agents receive anti-slop guidelines; `references/i-have-adhd.md` embedded for ADHD shaping); includes 5 Document Engineering tools (`document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `animation_export` with canonical Animated WebP), `website_ai_detector` (AI-fingerprint scan, 0-20 = Human-Built, CLI `konoha detect-ai`) and `docs_ai_detector` (Document AI & 0%–1% ZeroGPT target defense, Web UI text paste mode, CLI `konoha detect-docs`, `POST /api/v1/detect-docs/text`) | `docs/ARCHITECTURE.md` | `src/server.js`, `src/templates/agents.yaml`, `src/mcp/memory_subagent_runner.js`, `src/workflow/tokubetsu-scribe/document_engine.js`, `src/workflow/jonin-builder/ai_detector.js`, `src/workflow/kage-reviewer/docs_ai_detector.js`, `src/mcp/ai_detector.js` |
| 04 LLM Bridge Gateway | Bridge selection, provider boundaries, sidecar protocol retries, and cross-platform port termination (:19999) | `docs/LLM-BRIDGE-GATEWAY.md` | `src/bridge/gateway.js`, `src/bridge/sidecar/`, `src/platform_utils.js:killProcessOnPort` |
| 05 Search Fallback Chain | SearXNG, DuckDuckGo, Startpage, Wikipedia fallback | `docs/SETUP-SEARXNG.md` | `src/server.js:web_search` |
| 06 Skill Registry Installation | Template/package sync, skills.sh registry proxy, Web UI 1-click install, multi-directory migration, SQLite FTS5 & IBM Granite 384d vector retrieval + MS MARCO MiniLM neural cross-encoder reranker for RAG with adaptive CPU duty-cycle throttling (<50% duty, zero 100% spikes) | `docs/ADDING-SKILLS.md` | `src/migrate.js`, `src/db.js`, `src/vector_search.js`, `bin/cli.js`, `src/skill_manager.js`, `src/web_server.js` |
| 07 Token Footprint Comparison | Folder loading versus bounded FTS5 retrieval, dynamic baseline telemetry, and transcript caching | `README.md` | `src/server.js`, `src/migrate.js`, `src/db_savings.js`, `src/tools_savings_logger.js` |
| 08 Orchestrator Task Artifact Flow | Structured delegation, isolated task dirs, Kage confidence gate, and synthesis | `README.md` | `src/server.js`, `src/agent_manager.js` |
| 09 Jonin Taste-Skill Frontend Engine | Anti-slop standards, Taste Dials, multi-framework targets (Next.js, SvelteKit, Nuxt, Angular) | `docs/ARCHITECTURE.md` | `src/server.js:build_from_source`, `src/server.js:build_from_text` |
| 10 Persistent Project Context & Auto-Compaction | Stack detection, project invariants, unified deterministic token-bounded prompts (< 8 KB, 100% prefix cacheability), on-demand skills via `konoha.get_skill` | `docs/ARCHITECTURE.md` | `src/persona_memory.js`, `src/mcp/memory_reporting.js`, `src/server.js` |
| 11 Kage Pre-Delivery Reviewer Workflow Gate | 8-phase orchestration state machine & LangGraph.js StateGraph (v2.2.18), Two-Stage HITL Gates (Gate 1: Plan Approval `pending_plan_approval`, Gate 2: Delivery Sign-Off `pending_human_signoff`), Native SDLC Governance (Definition-of-Readiness DoR pre-dispatch gate, cross-provider second opinion, SDLC task status block gate), Zero-AI-Slop Pre-Gate with `CircuitBreaker` fail-safe degrade (threshold=2, recovery=120s, SIGTERM) and dynamic mtime cache invalidation, Autonomous Kage → Anbu Remediation Loop, 98% Minimum Confidence Gate (≥ 98%), 100% task execution verification, clean evidence validation, security & CVE audit | `docs/ARCHITECTURE.md`, `docs/ALL-WORKFLOW-DIAGRAMS.md` | `src/mcp/langgraph/`, `src/mcp/workflow.js`, `src/workflow/kage-reviewer/sdlc_manager.js`, `src/circuit_breaker.js`, `tests/test_anti_slop_gate.js` |
| 12 CLI Upgrade & Progress Engine | 7-stage interactive upgrade pipeline, KonohaProgressBar with live pulse timers, animated braille spinner (startSpinner, TTY-only), non-destructive user skill & config preservation (zero pruning of pre-existing skills, additive-only sync, managed boundary injection, custom agent union-merge), in-process runtime sync, cross-client MCP auto-registration | `docs/ARCHITECTURE.md` | `bin/cli.js:cmdUpgrade`, `bin/cli.js:KonohaProgressBar`, `bin/cli.js:cmdInit`, `src/deploy_utils.js` |
| 13 QA Automation Workflow | Bounded token-preserving pipeline, Playwright scoped exploration, flow declaration (`tests/e2e/flows/*.json`), deterministic `qa_codify`, `qa_e2e_run` RED/GREEN loop, remediation fix branches (Anbu backend / Jonin UI), Zero-AI-Slop gate, Anbu QA evidence (`run_id`), Kage review gate | `docs/QA-AUTOMATION.md` | `src/workflow/qa-automation/qa_tools.js`, `src/file_tools_router.js`, `docs/QA-AUTOMATION.md`, `tests/e2e/` |
| 14 Remote Access & Telegram Inbound/Outbound | Zero-emoji task reporting, whitelisted long polling daemon (`/run`, `/status`, `/savings`, `/kage`), chat ID gating, dynamic OMP session detection, outbound webhook engine (`src/webhook_manager.js`) | `docs/TELEGRAM_INTEGRATION_GUIDE.md`, `docs/ALL-WORKFLOW-DIAGRAMS.md` | `src/telegram/notifier.js`, `src/telegram/poller.js`, `src/webhook_manager.js`, `bin/cli.js:cmdTelegram`, `bin/commands/webhook.js` |
| 15 Inbound Prompt Queue & Worker Pipeline | Argon2id encrypted password login with timing-safe verification, protected password reset with session invalidation, SQLite prompt queue & atomic inbox mirror, SvelteKit Remote Access dashboard | `docs/TELEGRAM_INTEGRATION_GUIDE.md`, `docs/ALL-WORKFLOW-DIAGRAMS.md` | `src/auth.js`, `src/queue/inbox.js`, `src/queue/worker.js`, `apps/web/src/components/RemoteAccess.svelte` |
| 16 Akatsuki Security Controls & Dual-Mode Lab Lifecycle | Dual-mode security engine (Blue defensive SAST / Red unprivileged sandbox with written RoE), unprivileged Docker/LXC lab container lifecycle, offensive tool execution (nmap, tshark, metasploit, zap, nuclei, ffuf, sqlmap, testssl, trivy, curl_probe), non-Akatsuki agent fail-closed persona firewall, Phase 8 security review gate | `docs/ALL-WORKFLOW-DIAGRAMS.md` | `src/workflow/akatsuki/config.js`, `src/workflow/akatsuki/lab.js`, `bin/commands/akatsuki.js`, `src/tools/akatsuki_tools.js` |
| 17 Yamanaka Image-to-3D Asset Pipeline | `build_from_source` / `build_from_text` prompt intake, prompt-aware archetype routing, spec synthesis with richness floor, Blender LTS headless build (the installer resolves the current LTS release at runtime) through weld / UV / finalize geometry quality, quality ladder (low 3,000 · normal 12,000 · high 35,000 · ultra 85,000 polygons), Three.js `RoomEnvironment` + `PMREMGenerator` IBL preview render, GLB + preview artifacts with measured byte and triangle labels, GPU telemetry and readiness gate. The LangGraph asset state machine (init → synthesize_dsl → validate_pre → build_base → refine_blender → validate_post → promote, with a repair loop) is drawn on page 18, not here. | `docs/ALL-WORKFLOW-DIAGRAMS.md`, `assets/konoha-yamanaka-3d-flow.webp` | `src/mcp/three_asset/index.js`, `src/mcp/three_asset/geometry_quality.js`, `src/mcp/three_asset/preview_renderer.js`, `src/workflow/yamanaka/graph.js`, `src/gpu_telemetry.js`, `src/doctor_3d.js` |
| 18 LangGraph.js Orchestration Runtime | `@langchain/langgraph` 1.6.0 `StateGraph` runtime: the 11-node orchestrator graph registered in `src/mcp/langgraph/index.js` — `node_classify` → `node_plan` → `node_brief` → `node_todo` → `node_dispatch` ↔ `node_execute` → `node_review` → `node_complete`, with the `node_remediate` → `node_dispatch` retry loop and terminal `node_budget_exceeded` / `node_error` states; the first nine nodes are wrapped by `wrapGuardedNode`, the two terminal ones are not; conditional routers live in `src/mcp/langgraph/edges/router.js`. Page also covers the 7-node Yamanaka asset graph (`init` → `synthesize_dsl` → `validate_pre` → `build_base` → `refine_blender` → `validate_post` → `promote` with a `repair` → `build_base` loop), checkpointed through `@langchain/langgraph-checkpoint` 1.2.2 over SQLite (`src/mcp/langgraph/checkpointer.js`) | `docs/ARCHITECTURE.md`, `assets/konoha-langgraph-flow.webp` | `src/mcp/langgraph/index.js`, `src/mcp/langgraph/edges/router.js`, `src/mcp/langgraph/{state,checkpointer}.js`, `src/workflow/yamanaka/graph.js`, `src/workflow/yamanaka/workflows.js` |
| 19 Guardrail Denial & Human-in-the-Loop Resolution | Fail-closed PreToolUse hook across 8 harnesses, denial codes with named Konoha alternatives, three-way HITL menu (block / accept with risk / cancel), scoped expiring exceptions in `.konoha/guardrail-exceptions.json`, append-only audit in `.konoha/guardrail-audit.jsonl` | `docs/SECURITY.md` | `src/project_konoha_mcp_guardrail.js`, `src/guardrail_hitl.js`, `scripts/konoha_project_mcp_guard.js` |

**Animated WebP projection:** every tab above has a rendered animated WebP. Fourteen are projected from Draw.io XML to 2400×1632 by `node scripts/generate_drawio_flow_webp.js` (`--list` to enumerate targets, `--only=<slug>` to re-render one, `--coverage` to re-assert topology equality), while six of the 20 tabs — the multi-card workflow diagrams, listed below with the seventh Tokubetsu-only asset that has no tab — are rendered via `node scripts/generate_tokubetsu_flow_webp.js`: `konoha-orchestration-flow.webp` at `2400×1350`, plus `konoha-jonin-flow.webp`, `konoha-kage-gate.webp`, `konoha-qa-flow.webp`, `konoha-telegram-flow.webp`, `konoha-akatsuki-flow.webp`, and `konoha-anbu-flow.webp` at `2400×1520`. `konoha-anbu-flow.webp` matches no tab, which is why `TOKUBETSU_OWNED_ASSETS` holds seven names while only six tabs route to it. A drawio edit on one of those six tabs does not reach the asset: update the matching template (`generateOrchestrationHtml`, `generateJoninHtml`, `generateKageHtml`, `generateQaHtml` in `scripts/lib/tokubetsu_flow_templates.js`; `generateTelegramHtml`, `generateAkatsukiHtml`, `generateAnbuHtml` in `scripts/lib/tokubetsu_flow_anbu.js`) and re-render with `--only=<slug>`. Nine published Draw.io names are frozen (`CANONICAL_NAMES` in `scripts/lib/drawio_flow_svg.js`), with `TOKUBETSU_OWNED_ASSETS` preserved during default Draw.io projections; the remaining Draw.io tabs derive `konoha-flow-NN-<slug>.webp` from the page name, and the Production ingress tab renders as `konoha-web-ingress-flow.webp`. Draw.io projection output is uniformly 2400×1632 (1200×816 CSS at `deviceScaleFactor 2`); each page is fitted with `fitScale = min(1200*(1-0.04)/pageWidth, 816*(1-0.04)/pageHeight)` — a 4% canvas margin, so a 1600×1000 or 1650×1000 tab letterboxes and no shape, label or connector touches the border. Visual grammar comes from the shipped Konoha QA kit rather than from drawio styling: white rounded cards with a hued top bar and soft shadow, dashed `flow-path` connectors over a soft `bg-track`, mono `◈ agent` tags, dotted paper and a brand wash. Drawio owns topology and positions; cards, lanes, diamonds and text stay **static at opacity 1** for the whole loop and only the connectors animate (travelling pulse phased by flow order + dash march). Each file carries 24 frames at 12 fps (`loop: 0`).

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
| 17 Yamanaka Image-to-3D Asset Pipeline | Headless Blender build queue, archetype routing, quality ladder, and IBL preview render with measured artifacts | AWS Batch, Step Functions, S3, CloudWatch | Image-to-3D Asset Pipeline |
| 18 LangGraph.js Orchestration Runtime | Durable StateGraph execution: guarded nodes, conditional routers, retry loops, and SQLite checkpointer resumption | AWS Step Functions, EventBridge, SQS, DynamoDB | LangGraph.js Runtime |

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
node tests/test_diagram_sync.js
node tests/test_documentation_diagrams.js
node tests/test_flow_diagram_style_lock.js
node tests/test_all_assets_webp.js
```

## Screenshot generators and their undeclared render stack

The two diagram generators declare everything they use: `scripts/generate_drawio_flow_webp.js` and `scripts/generate_tokubetsu_flow_webp.js` drive headless Chromium through the declared `playwright` dependency, shell out to an `ffmpeg` on `PATH` (it must carry `libwebp_anim`), and write every `assets/konoha-*.webp`.

The other six generators — `generate_screenshots.js`, `render_fullscreen_assets.js`, `render_uniform_core_screenshots.js`, `generate_all_command_screenshots.js`, `generate_real_demo_gifs.js`, and `generate_premium_flow_gifs.js` (through `lib/premium_gif.js`) — all reach `lib/shared.js`, which hard-requires `@napi-rs/canvas` and `gifenc`. Neither is in `package.json`, so on a clean checkout each of those six exits immediately:

```console
Error: Cannot find module '@napi-rs/canvas'
```

This is a known, scoped gap, not a broken build: the committed `demo-*.webp` assets are authoritative and the test suite verifies them, so nothing in CI or the release path needs those generators. They reproduce screenshots for a future asset refresh. To restore them, install the two packages as dev dependencies first:

```bash
npm i -D @napi-rs/canvas gifenc
```

`knip.jsonc` lists both under `ignoreDependencies` with the same reason, so the dead-dependency check stays quiet until the packages are actually added.
