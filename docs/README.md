# Konoha Documentation Index

Single entry point for every live document. One topic, one source of truth. `docs/archive/` holds frozen dated snapshots and is never authoritative; see [archive/README.md](archive/README.md).

## Architecture

| Topic key | Document | Answers |
|---|---|---|
| `architecture/system` | [ARCHITECTURE.md](ARCHITECTURE.md) | How the orchestrator, archetypes, routing, and tool surface fit together |
| `architecture/scope` | [architecture/SCOPE.md](architecture/SCOPE.md) | Subsystem release tiers (`core`, `optional`, `experimental`), default gating, and CI coverage bounds |
| `release/v2.2.25` | [release/V2.2.25-RELEASE-PLAN.md](release/V2.2.25-RELEASE-PLAN.md) | Release scope for v2.2.25: every issue, its fix commit, its guarding test, and the gate state |
| `architecture/canonical-api` | [architecture/CANONICAL-API.md](architecture/CANONICAL-API.md) | Authoritative exported API and MCP tool signatures |
| `architecture/canonical-cli` | [architecture/CANONICAL-CLI.md](architecture/CANONICAL-CLI.md) | Authoritative CLI command tree and flags |
| `architecture/canonical-naming` | [architecture/CANONICAL-NAMING.md](architecture/CANONICAL-NAMING.md) | Approved identifiers; blocks synonyms in code review |
| `architecture/capabilities` | [architecture/CAPABILITY-MAP.md](architecture/CAPABILITY-MAP.md) | Capability to file to tool mapping for v2.2.42 |
| `architecture/src-boundaries` | [architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md](architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md) | Issue #25 `src/` dependency audit: inventory, cycles, hubs, and the phased modularization plan |
| `architecture/adr-layer-rules` | [adr/ADR-0001-v3-layer-rules.md](adr/ADR-0001-v3-layer-rules.md) | Accepted: the five layer rules and the direction dependencies may point, enforced by `scripts/check_layers.ts` |
| `architecture/adr-contracts-package` | [adr/ADR-0002-contracts-package.md](adr/ADR-0002-contracts-package.md) | Accepted: why `packages/contracts` is separate, runtime-free, and TypeScript from day one |
| `architecture/motion-pipeline` | [architecture/MOTION-PIPELINE.md](architecture/MOTION-PIPELINE.md) | The deterministic motion timeline primitives in `packages/motion`: camera glide, word-timed cues, contact-sheet planning |
| `architecture/gaps` | [architecture/ARCHITECTURAL-GAPS.md](architecture/ARCHITECTURAL-GAPS.md) | Open architectural gaps and their remediation order |
| `architecture/issue-13-native-code-intelligence` | [architecture/ISSUE-13-GATE-1-NATIVE-CODE-INTELLIGENCE.md](architecture/ISSUE-13-GATE-1-NATIVE-CODE-INTELLIGENCE.md) | Gate 1 audit, initial schema v6 design, and native code intelligence (`web-tree-sitter` / 8 `code_*` tools; current DB schema v12) |
| `architecture/arena-combat-renderer` | [architecture/ARENA-COMBAT-RENDERER.md](architecture/ARENA-COMBAT-RENDERER.md) | The 90-second arena renderer: spec validation, procedural SVG frames, stems and storyboard authority |
| `architecture/token-baseline` | [architecture/TOKEN-BASELINE.md](architecture/TOKEN-BASELINE.md) | Measured token footprints; Section 11.4 is the evidence for the 60 to 90% context-saving claim |
| `workflows/diagrams` | [ALL-WORKFLOW-DIAGRAMS.md](ALL-WORKFLOW-DIAGRAMS.md) | End-to-end Mermaid flows for every workflow |
| `workflows/yamanaka-2d` | [YAMANAKA-2D-WORKFLOW.md](YAMANAKA-2D-WORKFLOW.md) | Yamanaka pure-script 2D/3D creative studio, 2D anime & motion workflow (`/yamanaka`, `/api/v1/yamanaka/*`) |
| `workflows/yamanaka-3d` | [YAMANAKA-3D-WORKFLOW.md](YAMANAKA-3D-WORKFLOW.md) | Yamanaka 3D generative asset & headless Forma 3D workflow (`/3d/maker`, `/3d/setup`, `/api/v1/3d/*`, zero Blender) |
| `architecture/generative-ui-dsl` | [architecture/GENERATIVE-UI-DSL.md](architecture/GENERATIVE-UI-DSL.md) | Opt-in runtime KUI-1 streaming UI DSL, Zod/XSS/URL guards, and 4-framework parity |

## Security

| Topic key | Document | Answers |
|---|---|---|
| `security/architecture` | [SECURITY.md](SECURITY.md) | v2.2.42 ingress, auth, Telegram, and queue controls |
| `security/vault` | [VAULT-GUIDE.md](VAULT-GUIDE.md) | Zero-Leakage Credential Vault architecture, Web UI `/vault`, `konoha vault run` CLI, and DevOps/agent recipes |
| `security/database-isolation` | [security/DATABASE-ISOLATION-INVENTORY.md](security/DATABASE-ISOLATION-INVENTORY.md) | Which database every lab and skill may touch |
| `security/kali-tools-provenance` | [security/DB-KALI-TOOLS-PROVENANCE.md](security/DB-KALI-TOOLS-PROVENANCE.md) | Provenance and disposition of every `kali_tools` row |
| `security/red-skill-inventory` | [security/RED-SKILL-INVENTORY.md](security/RED-SKILL-INVENTORY.md) | Opt-in red pack contents and authorization model |
| `security/skill-authz` | [security/SKILL-AUTHZ-AND-LAB-DB-ISOLATION-2026-11-09.md](security/SKILL-AUTHZ-AND-LAB-DB-ISOLATION-2026-11-09.md) | Skill authorization rules and lab DB isolation as enforced |
| `security/schema-audit` | [security/DATABASE-SCHEMA-AUDIT-2026-11-09.md](security/DATABASE-SCHEMA-AUDIT-2026-11-09.md) | Live-vs-source schema consistency evidence for 2.2.22 |
| `compliance/current` | [SecurityCompliance/security_compliance_report_2.2.23_2026-11-17.md](SecurityCompliance/security_compliance_report_2.2.23_2026-11-17.md) | Newest external compliance audit; older audits are in the archive |
| `security/socket-v2.2.35-investigation` | [SecurityCompliance/socket_investigation_2.2.35_2026-12-15.md](SecurityCompliance/socket_investigation_2.2.35_2026-12-15.md) | Issue #70 (open, inconclusive): published npm tarball diff (`2.2.34` vs `2.2.35`), pnpm-vs-npm patch gap, and Socket.dev Quality 96 investigation (HTTP 403) |
| `security/supply-chain-parity-2.2.37` | [SecurityCompliance/supply_chain_parity_2.2.37_2026-12-16.md](SecurityCompliance/supply_chain_parity_2.2.37_2026-12-16.md) | Issues #73 & #74: published-consumer tarball parity (`npm`, `pnpm`, `npx`) and `ONNXRUNTIME_NODE_INSTALL=skip` runtime EP probing |
| `docs/audit-2.2.38` | [SecurityCompliance/docs_audit_2.2.38_2026-12-18.md](SecurityCompliance/docs_audit_2.2.38_2026-12-18.md) | Issue #84: repository-wide live documentation audit against shipped source (`NOTICE`, `MANUAL.md`, `QA-TEST-CHECKLIST.md`, lifecycle and bundle parity) |
| `security/socket-remediation-2.2.40` | [SecurityCompliance/socket_remediation_2.2.40_2026-12-19.md](SecurityCompliance/socket_remediation_2.2.40_2026-12-19.md) | `feat/v2.2.40` Socket.dev remediation: zero `postinstall`/`overrides`/`bundleDependencies`, `js-tiktoken@1.0.21`, Generative UI renderer hardening, and alert disposition matrix |
| `compliance/v2.2.42` | [SecurityCompliance/security_compliance_report_2.2.42_2026-12-24.md](SecurityCompliance/security_compliance_report_2.2.42_2026-12-24.md) | `v2.2.42` release security compliance report covering Issue #90 (Post-Quantum readiness), Issue #91 (autonomous-pentester Blue-Team defense), tarball posture, and CI verification |

## Setup per client

Per-client pages stay separate on purpose because each has different binaries, paths, and tool sets.

| Topic key | Document | Answers |
|---|---|---|
| `setup/clients-matrix` | [SETUP-MCP-CLIENTS.md](SETUP-MCP-CLIENTS.md) | Auto-detect, RTK deployment, and per-client config paths |
| `setup/antigravity-ide` | [SETUP-IDE.md](SETUP-IDE.md) | Antigravity IDE install and workspace rules |
| `setup/antigravity-cli` | [SETUP-CLI.md](SETUP-CLI.md) | Antigravity CLI (`agy`) plus cross-platform install |
| `setup/cursor` | [SETUP-CURSOR.md](SETUP-CURSOR.md) | Cursor IDE and Cursor CLI |
| `setup/web-ui` | [SETUP-WEB-UI.md](SETUP-WEB-UI.md) | Local web console on `127.0.0.1:1404` |
| `setup/searxng` | [SETUP-SEARXNG.md](SETUP-SEARXNG.md) | Zero-key search chain and fallback order |
| `deploy/vps` | [VPS-INSTALL.md](VPS-INSTALL.md) | Headless VPS install and service wiring |

## Data, integrations, quality, operations

| Topic key | Document | Answers |
|---|---|---|
| `data/erd` | [DATABASE-ERD.md](DATABASE-ERD.md) | Tables, relations, and lifecycle rules |
| `integration/telegram` | [TELEGRAM_INTEGRATION_GUIDE.md](TELEGRAM_INTEGRATION_GUIDE.md) | Dual-mode bot setup and inbound prompting |
| `integration/llm-bridge` | [LLM-BRIDGE-GATEWAY.md](LLM-BRIDGE-GATEWAY.md) | Multi-provider proxy router on port 19999 |
| `skills/authoring` | [ADDING-SKILLS.md](ADDING-SKILLS.md) | Importing skills from skills.sh, GitHub repositories, Claude skill trees, Hermes directories, and bare skill folders |
| `skills/language-policy` | [SKILL-LANGUAGE-POLICY.md](SKILL-LANGUAGE-POLICY.md) | English-first skill corpus policy, language contract rules, and verified inventory |
| `qa/harness` | [QA-AUTOMATION.md](QA-AUTOMATION.md) | Token-efficient QA workflow and Playwright usage |
| `qa/test-matrix` | [QA-TEST-CHECKLIST.md](QA-TEST-CHECKLIST.md) | Verification checklist per subsystem |
| `metrics/benchmark` | [BENCHMARK.md](BENCHMARK.md) | Generated token-savings report; edit only via `scripts/generate_benchmark.ts` |
| `metrics/ts-migration` | [benchmarks/ts-migration.json](benchmarks/ts-migration.json) | Cold-require and dispatch measurements for the TypeScript migration |
| `metrics/trust-benchmark` | [benchmarks/trust-benchmark.json](benchmarks/trust-benchmark.json) | Paired provider-reported token, per-turn delegate, and accuracy measurements |
| `metrics/token-optimization-ablation` | [benchmarks/token-optimization-ablation.json](benchmarks/token-optimization-ablation.json) | Isolated schema, fast-path, and bound ablations plus failed route probes |
| `metrics/lazy-optin-ablation` | [benchmarks/lazy-optin-ablation.json](benchmarks/lazy-optin-ablation.json) | Lazy tool surface on ordinary turns versus the full `/konoha` workflow |
| `metrics/lazy-optin-aislop-ablation` | [benchmarks/lazy-optin-aislop-ablation.json](benchmarks/lazy-optin-aislop-ablation.json) | Paired ordinary-turn totals with both MCP servers installed and gated |
| `metrics/goals-benchmark` | [benchmarks/konoha-goals-benchmark.json](benchmarks/konoha-goals-benchmark.json) | 17-goal v2.2.42 benchmark artifact generated by `scripts/bench_goals.ts` |
| `ops/troubleshooting` | [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | Symptom to cause to fix |
| `ops/ci` | [CI.md](CI.md) | Cross-platform workflow, browser provisioning, engine capability split |
| `manual/operators` | [MANUAL.md](MANUAL.md) and [MANUAL.pdf](MANUAL.pdf) | The whole product for 2.2.42 in reading order: install, first run, CLI, TUI, Vault, Web UI, Telegram, harnesses, architecture, agents, token economy, diagnostics, troubleshooting, security, appendix |

## Assets

| Topic key | File | Answers |
|---|---|---|
| `diagrams/editable` | [diagrams/README.md](diagrams/README.md) | Which drawio file to open and how sync is validated |
| `diagrams/architecture` | [diagrams/konoha-architecture.drawio](diagrams/konoha-architecture.drawio) | Editable architecture source |
| `diagrams/infrastructure` | [diagrams/konoha-infrastructure-architecture.drawio](diagrams/konoha-infrastructure-architecture.drawio) | Editable infrastructure source |
| `diagrams/architecture-mermaid` | [diagrams/konoha-architecture.mmd](diagrams/konoha-architecture.mmd) | Mermaid rendering of the architecture, generated from the same model as the drawio source |
| `diagrams/architecture-model` | [diagrams/konoha-architecture.model.json](diagrams/konoha-architecture.model.json) | The node/edge model both diagram outputs are generated from |
| `diagrams/yamanaka-2d` | [diagrams/yamanaka-2d-workflow.drawio](diagrams/yamanaka-2d-workflow.drawio) | Editable Draw.io source for the dedicated Yamanaka 2D anime & motion production workflow |
| `diagrams/yamanaka-3d` | [diagrams/yamanaka-3d-workflow.drawio](diagrams/yamanaka-3d-workflow.drawio) | Editable Draw.io source for the dedicated Yamanaka 3D generative asset & headless Forma 3D workflow (zero Blender) |
| `templates/claude-code-mcp` | [templates/claude-code.mcp.yaml](templates/claude-code.mcp.yaml) | MCP server template merged into global Claude Code config (`~/.claude.json`) |

## Conventions

- Live documents only. Dated audit reports, superseded guides, and completed reviews live in `docs/archive/`.
- 700-line ceiling per file. Recorded exceptions: `ALL-WORKFLOW-DIAGRAMS.md` (1506), `QA-TEST-CHECKLIST.md` (1175), `ARCHITECTURE.md` (1141), `TROUBLESHOOTING.md` (1016), `CI.md` (1126), `MANUAL.md` (1865). These are catalogs, CI records, and checklists whose splitting would fragment embeds or break anchors, plus a manual whose chapter order is the render order of the PDF.
- Every internal link resolves; `tests/test_docs_currency_and_ai_detector.ts` walks `README.md` and `docs/**`, and `tests/test_docs_freshness_and_index.ts` asserts this index matches the filesystem.
- `BENCHMARK.md` is generated. `node scripts/generate_benchmark.ts --check` fails on manual edits.
- Generated output carries no section-sign glyph (`§`); write `Section 4` or link the heading. See rule 35 in the shared maintenance rules.