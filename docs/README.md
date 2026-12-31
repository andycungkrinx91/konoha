# Konoha Documentation Map

Use this map to find the right guide for your task. Follow the four stages in order if you are new to Konoha. Each topic has one live document. Frozen dated snapshots live in `docs/archive/` and are not authoritative; see [archive/README.md](archive/README.md).

## 1. Start Here

Start with the full manual for a complete walkthrough, or pick a setup guide to get running fast.

| Topic key | Document | Answers |
|---|---|---|
| `manual/operators` | [MANUAL.md](MANUAL.md) and [MANUAL.pdf](MANUAL.pdf) | The whole product for 2.2.45 in reading order: install, first run, CLI, TUI, Vault, Web UI, Telegram, harnesses, architecture, agents, token economy, diagnostics, troubleshooting, security, appendix |
| `setup/clients-matrix` | [SETUP-MCP-CLIENTS.md](SETUP-MCP-CLIENTS.md) | Choose your AI coding client, view auto-setup config paths, and verify MCP tools |
| `setup/antigravity-cli` | [SETUP-CLI.md](SETUP-CLI.md) | Install the `konoha` CLI on Linux, macOS, or Windows and configure Antigravity CLI (`agy`) |
| `setup/web-ui` | [SETUP-WEB-UI.md](SETUP-WEB-UI.md) | Open and use the local web dashboard on `127.0.0.1:1404` |
| `ops/troubleshooting` | [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | First-run checks and symptom-to-cause-to-fix recovery steps |

## 2. Learn

Read these guides after setup to understand workflows, custom skills, creative tools, and diagrams.

| Topic key | Document | Answers |
|---|---|---|
| `workflows/diagrams` | [ALL-WORKFLOW-DIAGRAMS.md](ALL-WORKFLOW-DIAGRAMS.md) | End-to-end Mermaid diagrams for every Konoha workflow |
| `skills/authoring` | [ADDING-SKILLS.md](ADDING-SKILLS.md) | Import skills from `skills.sh`, GitHub repos, Claude skill trees, Hermes folders, and bare skill folders |
| `skills/language-policy` | [SKILL-LANGUAGE-POLICY.md](SKILL-LANGUAGE-POLICY.md) | English-first skill writing policy, language contract rules, and verified skill inventory |
| `workflows/yamanaka-2d` | [YAMANAKA-2D-WORKFLOW.md](YAMANAKA-2D-WORKFLOW.md) | Yamanaka pure-script 2D/3D creative studio and 2D anime motion workflow (`/yamanaka`, `/api/v1/yamanaka/*`) |
| `workflows/yamanaka-3d` | [YAMANAKA-3D-WORKFLOW.md](YAMANAKA-3D-WORKFLOW.md) | Yamanaka 3D generative asset and headless Forma 3D workflow without Blender (`/3d/maker`, `/3d/setup`, `/api/v1/3d/*`) |
| `diagrams/editable` | [diagrams/README.md](diagrams/README.md) | Which Draw.io diagram file to open and how diagram sync checks work |

## 3. Configure and Operate

Use these guides to wire individual editors, secure secrets, add integrations, deploy on a server, and run QA.

| Topic key | Document | Answers |
|---|---|---|
| `setup/antigravity-ide` | [SETUP-IDE.md](SETUP-IDE.md) | Antigravity IDE install and global workspace rules |
| `setup/cursor` | [SETUP-CURSOR.md](SETUP-CURSOR.md) | Cursor IDE and Cursor CLI setup with Konoha MCP |
| `templates/claude-code-mcp` | [templates/claude-code.mcp.yaml](templates/claude-code.mcp.yaml) | Manual MCP server template to merge into global Claude Code config (`~/.claude.json`) |
| `setup/searxng` | [SETUP-SEARXNG.md](SETUP-SEARXNG.md) | Zero-key search chain and provider fallback order |
| `security/vault` | [VAULT-GUIDE.md](VAULT-GUIDE.md) | Zero-Leakage Credential Vault, Web UI `/vault`, `konoha vault run` CLI, and agent recipes |
| `integration/telegram` | [TELEGRAM_INTEGRATION_GUIDE.md](TELEGRAM_INTEGRATION_GUIDE.md) | Dual-mode Telegram bot setup and inbound prompting |
| `integration/llm-bridge` | [LLM-BRIDGE-GATEWAY.md](LLM-BRIDGE-GATEWAY.md) | Multi-provider local LLM proxy router on port `19999` |
| `deploy/vps` | [VPS-INSTALL.md](VPS-INSTALL.md) | Headless VPS install and OS service wiring |
| `qa/harness` | [QA-AUTOMATION.md](QA-AUTOMATION.md) | Token-efficient QA workflow and Playwright usage |
| `qa/test-matrix` | [QA-TEST-CHECKLIST.md](QA-TEST-CHECKLIST.md) | Subsystem verification checklist across the product |
| `ops/ci` | [CI.md](CI.md) | Cross-platform CI workflow, browser provisioning, and OS verification legs |

## 4. Advanced

These references cover system architecture, ADRs, security audits, benchmark datasets, and raw diagram sources.

### Architecture and Contracts

| Topic key | Document | Answers |
|---|---|---|
| `architecture/system` | [ARCHITECTURE.md](ARCHITECTURE.md) | How the orchestrator, archetypes, routing, and tool surface fit together |
| `architecture/scope` | [architecture/SCOPE.md](architecture/SCOPE.md) | Subsystem release tiers (`core`, `optional`, `experimental`), default gating, and CI coverage bounds |
| `architecture/canonical-api` | [architecture/CANONICAL-API.md](architecture/CANONICAL-API.md) | Authoritative exported API and MCP tool signatures |
| `architecture/canonical-cli` | [architecture/CANONICAL-CLI.md](architecture/CANONICAL-CLI.md) | Authoritative CLI command tree and flags |
| `architecture/canonical-naming` | [architecture/CANONICAL-NAMING.md](architecture/CANONICAL-NAMING.md) | Approved identifiers; blocks synonyms in code review |
| `architecture/capabilities` | [architecture/CAPABILITY-MAP.md](architecture/CAPABILITY-MAP.md) | Capability to file to tool mapping for v2.2.45 |
| `architecture/src-boundaries` | [architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md](architecture/SRC-BOUNDARY-AUDIT-2026-11-21.md) | Issue #25 `src/` dependency audit: inventory, cycles, hubs, and phased modularization plan |
| `architecture/adr-layer-rules` | [adr/ADR-0001-v3-layer-rules.md](adr/ADR-0001-v3-layer-rules.md) | Accepted: five layer rules and dependency directions enforced by `scripts/check_layers.ts` |
| `architecture/adr-contracts-package` | [adr/ADR-0002-contracts-package.md](adr/ADR-0002-contracts-package.md) | Accepted: why `packages/contracts` is separate, runtime-free, and TypeScript from day one |
| `architecture/motion-pipeline` | [architecture/MOTION-PIPELINE.md](architecture/MOTION-PIPELINE.md) | Deterministic motion timeline primitives in `packages/motion`: camera glide, word-timed cues, contact-sheet planning |
| `architecture/gaps` | [architecture/ARCHITECTURAL-GAPS.md](architecture/ARCHITECTURAL-GAPS.md) | Open architectural gaps and their remediation order |
| `architecture/issue-13-native-code-intelligence` | [architecture/ISSUE-13-GATE-1-NATIVE-CODE-INTELLIGENCE.md](architecture/ISSUE-13-GATE-1-NATIVE-CODE-INTELLIGENCE.md) | Gate 1 audit, initial schema v6 design, and native code intelligence (`web-tree-sitter` / 8 `code_*` tools; current DB schema v13) |
| `architecture/arena-combat-renderer` | [architecture/ARENA-COMBAT-RENDERER.md](architecture/ARENA-COMBAT-RENDERER.md) | 90-second arena renderer: spec validation, procedural SVG frames, stems, and storyboard authority |
| `architecture/token-baseline` | [architecture/TOKEN-BASELINE.md](architecture/TOKEN-BASELINE.md) | Measured token footprints; Section 11.4 is the evidence for the 60 to 90% context-saving claim |
| `architecture/generative-ui-dsl` | [architecture/GENERATIVE-UI-DSL.md](architecture/GENERATIVE-UI-DSL.md) | Opt-in runtime KUI-1 streaming UI DSL, Zod/XSS/URL guards, and 4-framework parity |
| `data/erd` | [DATABASE-ERD.md](DATABASE-ERD.md) | SQLite tables, relations, and lifecycle rules |
| `release/v2.2.25` | [release/V2.2.25-RELEASE-PLAN.md](release/V2.2.25-RELEASE-PLAN.md) | Release scope for `v2.2.25`: every issue, fix commit, guarding test, and gate state |

### Security and Compliance

| Topic key | Document | Answers |
|---|---|---|
| `security/architecture` | [SECURITY.md](SECURITY.md) | v2.2.45 ingress, auth, Telegram, and queue security controls |
| `security/database-isolation` | [security/DATABASE-ISOLATION-INVENTORY.md](security/DATABASE-ISOLATION-INVENTORY.md) | Which database each lab and skill may touch |
| `security/kali-tools-provenance` | [security/DB-KALI-TOOLS-PROVENANCE.md](security/DB-KALI-TOOLS-PROVENANCE.md) | Provenance and disposition of every `kali_tools` row |
| `security/red-skill-inventory` | [security/RED-SKILL-INVENTORY.md](security/RED-SKILL-INVENTORY.md) | Opt-in red pack contents and authorization model |
| `security/skill-authz` | [security/SKILL-AUTHZ-AND-LAB-DB-ISOLATION-2026-11-09.md](security/SKILL-AUTHZ-AND-LAB-DB-ISOLATION-2026-11-09.md) | Enforced skill authorization rules and lab DB isolation |
| `security/schema-audit` | [security/DATABASE-SCHEMA-AUDIT-2026-11-09.md](security/DATABASE-SCHEMA-AUDIT-2026-11-09.md) | Live-vs-source schema consistency evidence for `2.2.22` |
| `compliance/current` | [SecurityCompliance/security_compliance_report_2.2.23_2026-11-17.md](SecurityCompliance/security_compliance_report_2.2.23_2026-11-17.md) | External compliance audit baseline (`2.2.23`); older audits are in the archive |
| `security/socket-v2.2.35-investigation` | [SecurityCompliance/socket_investigation_2.2.35_2026-12-15.md](SecurityCompliance/socket_investigation_2.2.35_2026-12-15.md) | Issue #70 (open, inconclusive): published npm tarball diff (`2.2.34` vs `2.2.35`), pnpm-vs-npm patch gap, and Socket.dev Quality 96 check |
| `security/supply-chain-parity-2.2.37` | [SecurityCompliance/supply_chain_parity_2.2.37_2026-12-16.md](SecurityCompliance/supply_chain_parity_2.2.37_2026-12-16.md) | Issues #73 and #74: published-consumer tarball parity (`npm`, `pnpm`, `npx`) and `ONNXRUNTIME_NODE_INSTALL=skip` runtime EP probing |
| `docs/audit-2.2.38` | [SecurityCompliance/docs_audit_2.2.38_2026-12-18.md](SecurityCompliance/docs_audit_2.2.38_2026-12-18.md) | Issue #84: repository-wide live documentation audit against shipped source |
| `security/socket-remediation-2.2.40` | [SecurityCompliance/socket_remediation_2.2.40_2026-12-19.md](SecurityCompliance/socket_remediation_2.2.40_2026-12-19.md) | `feat/v2.2.40` Socket.dev remediation: zero `postinstall`/`bundleDependencies`, `js-tiktoken@1.0.21`, and renderer hardening |
| `compliance/v2.2.42` | [SecurityCompliance/security_compliance_report_2.2.42_2026-12-24.md](SecurityCompliance/security_compliance_report_2.2.42_2026-12-24.md) | `v2.2.42` release security compliance report covering Issue #90, Issue #91, tarball posture, and CI verification |
| `compliance/v2.2.43` | [SecurityCompliance/security_compliance_report_2.2.43_2026-12-26.md](SecurityCompliance/security_compliance_report_2.2.43_2026-12-26.md) | `v2.2.43` release security compliance report covering Issues #93, #94, and #95, tarball posture, and verification evidence |
| `compliance/v2.2.44` | [SecurityCompliance/security_compliance_report_2.2.44_2026-12-26.md](SecurityCompliance/security_compliance_report_2.2.44_2026-12-26.md) | `v2.2.44` release security compliance report covering Issues #97 to #101, Gate 1 diagnostic fix, tarball posture, and verification evidence |
| `compliance/v2.2.45` | [SecurityCompliance/security_compliance_report_2.2.45_2026-12-31.md](SecurityCompliance/security_compliance_report_2.2.45_2026-12-31.md) | `v2.2.45` release security compliance report covering Issues #105, #102, #106, and #104, fail-closed redaction, isolated CVE store, and verification evidence |

### Benchmarks and Measurements

| Topic key | Document | Answers |
|---|---|---|
| `metrics/benchmark` | [BENCHMARK.md](BENCHMARK.md) | Generated token-savings report; edit only via `scripts/generate_benchmark.ts` |
| `metrics/ts-migration` | [benchmarks/ts-migration.json](benchmarks/ts-migration.json) | Cold-require and dispatch measurements for the TypeScript migration |
| `metrics/trust-benchmark` | [benchmarks/trust-benchmark.json](benchmarks/trust-benchmark.json) | Paired provider-reported token, per-turn delegate, and accuracy measurements |
| `metrics/token-optimization-ablation` | [benchmarks/token-optimization-ablation.json](benchmarks/token-optimization-ablation.json) | Isolated schema, fast-path, and bound ablations plus failed route probes |
| `metrics/lazy-optin-ablation` | [benchmarks/lazy-optin-ablation.json](benchmarks/lazy-optin-ablation.json) | Lazy tool surface on ordinary turns versus the full `/konoha` workflow |
| `metrics/lazy-optin-aislop-ablation` | [benchmarks/lazy-optin-aislop-ablation.json](benchmarks/lazy-optin-aislop-ablation.json) | Paired ordinary-turn totals with both MCP servers installed and gated |
| `metrics/goals-benchmark` | [benchmarks/konoha-goals-benchmark.json](benchmarks/konoha-goals-benchmark.json) | 17-goal `v2.2.45` benchmark artifact generated by `scripts/bench_goals.ts` |

### Editable Diagram Sources

| Topic key | File | Answers |
|---|---|---|
| `diagrams/architecture` | [diagrams/konoha-architecture.drawio](diagrams/konoha-architecture.drawio) | Editable Draw.io architecture source |
| `diagrams/infrastructure` | [diagrams/konoha-infrastructure-architecture.drawio](diagrams/konoha-infrastructure-architecture.drawio) | Editable Draw.io infrastructure source |
| `diagrams/architecture-mermaid` | [diagrams/konoha-architecture.mmd](diagrams/konoha-architecture.mmd) | Mermaid architecture diagram generated from the shared model JSON |
| `diagrams/architecture-model` | [diagrams/konoha-architecture.model.json](diagrams/konoha-architecture.model.json) | Node and edge model shared by both architecture diagram outputs |
| `diagrams/yamanaka-2d` | [diagrams/yamanaka-2d-workflow.drawio](diagrams/yamanaka-2d-workflow.drawio) | Editable Draw.io source for the Yamanaka 2D anime and motion workflow |
| `diagrams/yamanaka-3d` | [diagrams/yamanaka-3d-workflow.drawio](diagrams/yamanaka-3d-workflow.drawio) | Editable Draw.io source for the Yamanaka 3D generative asset and headless Forma 3D workflow |

### Documentation Conventions

- Keep live documents in `docs/`. Move dated audit reports, superseded guides, and completed reviews to `docs/archive/`.
- Keep files at or under 700 lines. Recorded exceptions are `ALL-WORKFLOW-DIAGRAMS.md`, `QA-TEST-CHECKLIST.md`, `ARCHITECTURE.md`, `TROUBLESHOOTING.md`, `CI.md`, and `MANUAL.md`.
- Every internal link must resolve on disk. Run `tests/test_docs_currency_and_ai_detector.ts` and `tests/test_docs_freshness_and_index.ts` to verify links and index coverage.
- Do not edit `BENCHMARK.md` by hand. Run `node scripts/generate_benchmark.ts --check` to verify it stays in sync.
- Avoid section-sign symbols in prose; write `Section 4` or link the heading directly.
