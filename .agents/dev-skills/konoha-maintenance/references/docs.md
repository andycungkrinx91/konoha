# 🍃 Konoha Documentation Maintenance Standard (v2.2.42)

Guidelines and requirements for authoring, updating, and synchronizing Konoha `v2.2.42` documentation, compliance records, Draw.io diagrams, and visual assets.

---

## 📁 Documentation Architecture & Directory Structure

Every topic has exactly one live document. `docs/README.md` is the live index: open it first and follow the row for the topic you need instead of guessing a filename.
- `README.md`: Executive entry point, quick start (`konoha init --client=<name>`), 9-agent roster (`@sannin` router + 8 specialists), **60 canonical MCP tools**, TypeScript + `@konoha/contracts` + SvelteKit 3 architecture, LangGraph + Real-Time Idle `@advisor` + Git Worktree architecture, Zero-Leakage Credential Vault, and security badges.
- `CHANGELOG.md`: Authoritative chronological release notes following Keep a Changelog format.
- `docs/README.md`: Live index of every current document, grouped by topic keys (architecture, security, setup, data, assets, conventions). It is the only place the document set is enumerated — never restate the count elsewhere, it drifts.
- `docs/ARCHITECTURE.md`: Technical architecture specification, TypeScript migration layout, LangGraph StateGraph engine, Real-Time Idle `@advisor` (`<= 8,192 tokens/turn`), Per-Agent Git Worktree isolation, MCP transports, and dynamic website builder specs.
- `docs/SECURITY.md`: Current security architecture, ingress controls, Vault perimeter, Post-Quantum TLS/session/vault posture (Issue #90), and auth model for `v2.2.42`.
- `docs/VAULT-GUIDE.md`: Zero-Leakage Credential Vault operator, agent (`vault_list`/`vault_run`), `/vault` Web UI HITL, and external DevOps tool guide (`terraform`, `ansible-playbook`, `kubectl`, `helm`, `aws`, `gcloud`, `gh`, `ssh`, `psql`, `docker`).
- `docs/ALL-WORKFLOW-DIAGRAMS.md`: Comprehensive Mermaid diagram catalog of all system workflows.
- `docs/QA-TEST-CHECKLIST.md`: Full QA testing matrices, manual verification procedures, and release verification checklists.
- `docs/MANUAL.md` + `docs/MANUAL.pdf`: The operator's manual. The PDF is generated (`node scripts/build_manual_pdf.ts`), never hand-edited, and must be newer than the Markdown it was built from (`tests/test_manual_book.ts`).
- `docs/CI.md`: Cross-platform workflow, `act` and Windows-VM local mirrors, browser provisioning, and the engine capability split. Platform-specific defects belong here as reproduction steps, not as prose in the changelog.
- `docs/TROUBLESHOOTING.md`: Symptom → cause → fix, with platform-specific sections. New failure modes observed in QA go here, not into `CHANGELOG.md`.
- `docs/SecurityCompliance/`: Holds 5 active compliance and audit records (`docs_audit_2.2.38_2026-12-18.md`, `security_compliance_report_2.2.23_2026-11-17.md`, `socket_investigation_2.2.35_2026-12-15.md`, `socket_remediation_2.2.40_2026-12-19.md`, and `supply_chain_parity_2.2.37_2026-12-16.md`). Earlier reports are archived under `docs/archive/security-compliance/`.
- `docs/archive/`: Frozen dated reports and finished reviews, one directory per topic. `docs/archive/README.md` indexes them and states the keep-or-archive rule. A live document never links into `docs/archive/`.
- `docs/adr/`: Accepted Architecture Decision Records (`ADR-0001-v3-layer-rules.md`, `ADR-0002-contracts-package.md`).
- `docs/architecture/`: Canonical specifications (`CANONICAL-API.md`, `CANONICAL-CLI.md`, `CANONICAL-NAMING.md`, `CAPABILITY-MAP.md`, `SCOPE.md`, `GENERATIVE-UI-DSL.md`, `ARCHITECTURAL-GAPS.md`, `SRC-BOUNDARY-AUDIT-2026-11-21.md`, `TOKEN-BASELINE.md`).
- `docs/security/`: Database isolation, schema, red-skill, and skill-authz inventories.
- `docs/diagrams/`: Draw.io XML source files (`konoha-architecture.drawio` — 20 pages, `konoha-infrastructure-architecture.drawio` — 19 pages, 0 geometric collisions).
- `docs/templates/`: Client configuration templates (`claude-code.mcp.yaml`).
- `assets/`: Production animated WebP diagrams and demo walkthroughs (zero legacy `.gif` files). `tests/test_all_assets_webp.ts` owns the canonical **35-asset** list — read the count from it, never from prose.

---

## 📝 Tone, Anti-Slop & Zero-AI Fingerprint Standard

All documentation authored or updated by Konoha subagents (especially `@tokubetsu-jonin`) must strictly adhere to Reader-First Craftsmanship standards:
1. **Zero Conversational Filler**: Never use conversational padding, artificial hesitation, or pleasantries (`"hmmmm"`, `"let me"`, `"wait - but"`).
2. **High Perplexity & Natural Burstiness**: Vary sentence length dynamically. Use active verbs, direct declarative statements, and concrete numbers over vague generalities.
3. **No Legacy IPC or Obsolete Stack References**: Active documentation must never instruct agents to use retired file-based IPC (`prompt.md`, `report.md`, `delegate.md`, `result.md`), retired MCP tool aliases (including `semble`), `agent-browser`, or `konoha ui daemon`. All delegation uses structured MCP arguments and isolated `task_dir` state (`status.json`, `plan.md`, `walkthrough_todos.json`, `final_report.md`), and live docs must accurately reflect the TypeScript workspace packages, app composition roots, `packages/adapters/src/http/` implementation, and Svelte 5 / SvelteKit 3 stack.
4. **Strict < 3.0% AI Detection Threshold**: Shipped engineering whitepapers, compliance audits, and architectural reports must score below 3.0% on `docs_ai_detector`.

---

## 🔄 Verification Commands

- Verify version synchronization across all **27** managed targets + **57** discovered claims: `rtk node tests/test_version_consistency.ts`
- Verify documentation symbol currency (`60` canonical tools) & `SCOPE.md` counts: `rtk node tests/test_docs_currency_and_ai_detector.ts` && `rtk node tests/test_scope_doc_sync.ts`
- Verify the live index covers every live document and no archived one: `rtk node tests/test_docs_freshness_and_index.ts`
- Verify `MANUAL.md` / `MANUAL.pdf` parity: `rtk node tests/test_manual_book.ts`
- Verify Draw.io zero collisions across all 20 architecture + 19 infrastructure pages: `rtk node tests/test_diagram_sync.ts`
- Verify all 35 animated WebP assets and active markdown embeds: `rtk node tests/test_all_assets_webp.ts`
