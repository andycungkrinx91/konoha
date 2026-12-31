# Konoha Documentation Maintenance Standard (v2.2.45)

Guidelines and verification rules for authoring, updating, and syncing Konoha `v2.2.45` documentation, compliance reports, Draw.io diagrams, skill references, and visual assets.

---

## Documentation Architecture & Directory Structure

Every topic owns exactly one live document. Open `docs/README.md` first and follow the row for your topic instead of guessing file paths.
- `README.md`: General multi-agent MCP orchestrator entry point (8-section IA per Issue #106), quick start (`konoha init --client=<name>`), 9-agent roster (`@sannin` router + 8 specialists), **61 canonical MCP tools**, TypeScript + `@konoha/contracts` + SvelteKit 3 architecture, LangGraph + Gate 1/2 HITL architecture, fail-closed credential redaction (#105), Zero-Leakage Credential Vault, and optional Native CVE Intelligence (#102).
- `CHANGELOG.md`: Chronological release notes following Keep a Changelog format.
- `docs/README.md`: Live index of every active document grouped by topic (architecture, security, setup, data, assets, conventions). Only enumerate the document set here so counts never drift elsewhere.
- `docs/ARCHITECTURE.md`: ASD-STE100 technical specification covering TypeScript workspace layering, LangGraph StateGraph orchestration, Real-Time Idle `@advisor` (`<= 8,192 tokens/turn`), per-agent Git Worktree isolation, MCP transports, fail-closed redaction (#105), Native CVE Intelligence (#102), and dynamic website builder rules.
- `docs/SECURITY.md`: Active security architecture, ingress controls, Vault perimeter, Post-Quantum TLS/session/vault platform posture (Issue #90), plan-only user-managed PQC infrastructure boundary (Issues #94 and #101), autonomous pentester Blue-Team posture (Issues #91, #93, and #100), fail-closed cross-client redaction & 8-harness capability matrix (Issue #105), Native CVE isolation (Issue #102), and auth model for `v2.2.45`.
- `docs/VAULT-GUIDE.md`: Zero-Leakage Credential Vault operator, agent (`vault_list`/`vault_run`), `/vault` Web UI HITL, Vault vs fail-closed sanitizer separation, 8-harness capability matrix, and external DevOps tool guide (`terraform`, `ansible-playbook`, `kubectl`, `helm`, `aws`, `gcloud`, `gh`, `ssh`, `psql`, `docker`).
- `docs/ALL-WORKFLOW-DIAGRAMS.md`: Mermaid diagram catalog of core system workflows.
- `docs/QA-TEST-CHECKLIST.md`: QA testing matrices, manual verification steps, and release checklists.
- `docs/MANUAL.md` + `docs/MANUAL.pdf`: Operator's manual written in plain-language ASD-STE100 prose. Generate `MANUAL.pdf` via `node scripts/build_manual_pdf.ts` (never edit it by hand), and keep it newer than `MANUAL.md` (`tests/test_manual_book.ts`).
- `docs/SETUP-CLI.md` + `docs/SETUP-MCP-CLIENTS.md`: ASD-STE100 installation and 8-client MCP setup guides.
- `docs/CI.md`: Cross-platform workflow, `act` and Windows-VM local mirrors, browser provisioning, and engine capability split. Put platform-specific defects here as reproduction steps rather than changelog prose.
- `docs/TROUBLESHOOTING.md`: Plain-language ASD-STE100 symptom -> cause -> fix guide with OS-specific sections. Add newly observed QA failure modes here, not in `CHANGELOG.md`.
- `docs/SecurityCompliance/`: Active compliance and audit reports, including the mandatory per-release report (`docs/SecurityCompliance/security_compliance_report_2.2.45_2026-12-31.md` for `v2.2.45`, enforced fail-closed by `scripts/bump_version.ts --check` and `tests/test_version_consistency.ts`, and indexed in `docs/README.md`). Older reports belong in `docs/archive/security-compliance/`.
- `docs/archive/`: Frozen dated reports and completed reviews, organized one folder per topic. `docs/archive/README.md` indexes them and states the keep-or-archive rule. Live documents must never link into `docs/archive/`.
- `docs/adr/`: Accepted Architecture Decision Records (`ADR-0001-v3-layer-rules.md`, `ADR-0002-contracts-package.md`).
- `docs/architecture/`: Canonical specifications (`CANONICAL-API.md`, `CANONICAL-CLI.md`, `CANONICAL-NAMING.md`, `CAPABILITY-MAP.md`, `SCOPE.md`, `GENERATIVE-UI-DSL.md`, `ARCHITECTURAL-GAPS.md`, `SRC-BOUNDARY-AUDIT-2026-11-21.md`, `TOKEN-BASELINE.md`).
- `docs/security/`: Database isolation, schema, red-skill, and skill-authz inventories.
- `docs/diagrams/`: Draw.io XML sources (`konoha-architecture.drawio` with 21 pages, `konoha-infrastructure-architecture.drawio` with 20 pages, 0 geometric collisions).
- `docs/templates/`: Client configuration templates (`claude-code.mcp.yaml`).
- `src/templates/skills/`: Canonical shipped skill corpus (**729 verified files** under `rtk node scripts/audit_skill_languages.ts --strict`, including **39** Blue-Team reference documents under `akatsuki-skill/references/blue-team/`). Sync to `.agents/skills/` and `packages/skills/` strictly via `pnpm sync:skills`.
- `assets/`: Production animated WebP diagrams and demo walkthroughs (zero legacy `.gif` files). `tests/test_all_assets_webp.ts` owns the canonical **36-asset** list; always read the count from that test.

---

## ASD-STE100 Plain-Language, Anti-Slop & Zero-AI Standard (Issue #95)

Issue #95 overhauled all 8 primary user-facing guides (`README.md`, `docs/README.md`, `docs/MANUAL.md`, `docs/SETUP-CLI.md`, `docs/SETUP-MCP-CLIENTS.md`, `docs/SECURITY.md`, `docs/ARCHITECTURE.md`, `docs/TROUBLESHOOTING.md`) to plain-language, user-first ASD-STE100 prose. Every new or updated document authored by Konoha subagents (especially `@tokubetsu-jonin`) must follow these rules:
1. **ASD-STE100 Plain-Language User-First Structure**: Open with what the user wants to accomplish and the exact command or decision path. Use active voice, short imperative steps, one concrete action per step, and consistent technical terms without jargon inflation.
2. **Zero Conversational Filler & Zero Prose Em/En Dashes**: Strip filler phrases (`"hmmmm"`, `"let me"`, `"wait - but"`) and avoid prose em/en dashes (`—`/`–`); use colons, commas, parentheses, or short separate sentences instead.
3. **High Perplexity & Natural Burstiness**: Mix short and medium declarative sentences backed by exact file paths, command outputs, and verified counts instead of vague claims.
4. **No Legacy IPC or Obsolete Stack References**: Active docs must never recommend retired file-based IPC (`prompt.md`, `report.md`, `delegate.md`, `result.md`), retired MCP tool aliases (including `semble`), `agent-browser`, or `konoha ui daemon`. All delegation uses structured MCP parameters and isolated `task_dir` state (`status.json`, `plan.md`, `walkthrough_todos.json`, `final_report.md`), matching the TypeScript workspace packages, `packages/adapters/src/http/` server, and Svelte 5 / SvelteKit 3 frontend.
5. **Neutral Local Document Heuristic Gate (Issue #99)**: Shipped guides, compliance reports, Blue-Team dossiers, and architectural specs should pass `konoha.docs_ai_detector` with `NO_PATTERN_FLAGS` (`< 3.0` heuristic penalty, `< 3.0%` flagged paragraph ratio, separated `structure_findings` and `writing_pattern_findings`). Treat the scanner strictly as a local style/structure signal, not an external ZeroGPT score or proof of human authorship.

---

## Verification Commands

- Verify version synchronization across all **27** managed targets + active discovered claims: `rtk node tests/test_version_consistency.ts`
- Verify skill corpus (`729` files) and language hygiene: `rtk node scripts/audit_skill_languages.ts --strict`
- Verify documentation symbol currency (`61` canonical tools) & `SCOPE.md` counts: `rtk node tests/test_docs_currency_and_ai_detector.ts && rtk node tests/test_scope_doc_sync.ts`
- Verify the live index covers every live document and zero archived ones: `rtk node tests/test_docs_freshness_and_index.ts`
- Verify `MANUAL.md` / `MANUAL.pdf` parity: `rtk node tests/test_manual_book.ts`
- Verify Draw.io zero collisions across all 21 architecture + 20 infrastructure pages: `rtk node tests/test_diagram_sync.ts`
- Verify all 36 tracked animated WebP assets and active markdown embeds: `rtk node tests/test_all_assets_webp.ts`
