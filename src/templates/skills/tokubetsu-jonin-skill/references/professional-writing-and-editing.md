---
name: tokubetsu-jonin-skill/professional-writing-and-editing
description: End-to-end engineering, operational, and executive writing SOP covering specs, RFCs, ADRs, PRDs, memos, updates, release notes, runbooks, postmortems, editing passes, verification, accessibility, localization, and epistemic labeling.
tags:
  - tokubetsu-jonin
  - technical-writing
  - editing
  - runbooks
  - postmortems
  - comms
---

# Professional Writing & Editing Discipline

> Upstream Pin: Selective adaptation from `riekelt/technical-writer` | Commit `d6c17be81adad54ee9b0fc90af54e3817846011d` (2026-12-01) | License `MIT` | `Copyright (c) 2026 riekelt` | https://github.com/riekelt/technical-writer
> Upstream Pin: Selective adaptation from `anthropics/skills` (`skills/internal-comms`) | Commit `c82f95bc9d46711013adb11f692bcd915f559ce0` (2026-12-04) | License `Apache-2.0` (per-skill `skills/internal-comms/LICENSE.txt`; repo has no root `LICENSE`) | `Anthropic` | https://github.com/anthropics/skills

`doc-coauthoring` is excluded. Its per-skill `LICENSE.txt` returned HTTP 404. Konoha's native Node.js document-engine invariants and Kage delivery gate govern every artifact listed below.

## 1. Epistemic Labeling (Fact vs Judgment)

Readers make irreversible choices from engineering prose. Never disguise an opinion or forecast as an observed result.

| Label | Definition | Required Marker / Example |
|---|---|---|
| **Fact** | Directly verified in source code, schema, test output, log, or cited primary source | Cite path/line, command exit code, or URL + date: "`pnpm lint` exited `0` (verified 2026-12-18)." |
| **Interpretation** | Analytical conclusion drawn from facts | Name the inference: "This indicates the timeout occurs before SQLite opens, based on zero lock warnings." |
| **Estimate** | Bounded numerical projection or range | State assumptions and error bars: "Estimated egress: 120–180 GB/month assuming 50 KB median payload." |
| **Recommendation** | Preferred option backed by explicit tradeoffs | Pair with runner-up and cost: "Recommend PostgreSQL over SQLite for multi-writer deploys; adds managed-DB ops cost." |
| **Proposal** | Draft change awaiting stakeholder or gate approval | Mark status clearly: "Proposal (not yet approved): split webhook ingestion into a dedicated worker." |

Note on `konoha.docs_ai_detector`: treat its `score`, `structure_score`, `writing_pattern_score`, and `flagged_paragraph_ratio` as a **local rule-based style and structure signal** (catching repetitive cadence, cliché density, generator metadata, and watermark markers) — **never** as a ZeroGPT score, proof of human authorship, or factual correctness. Fact-check every claim against primary sources separately.

## 2. Deliverable Playbook by Document Type

Lead with the conclusion, scope, and required action ("BLUF": bottom line up front). One fact gets one canonical home; link rather than duplicate.

| Deliverable | Primary Reader | Required Sections | Failure Mode to Avoid |
|---|---|---|---|
| **Technical / Operator Docs** | Engineers installing or running the system | Prerequisites, exact commands, expected output, config table, teardown | Missing version pins or unverified flags |
| **API / MCP Spec** | Integrators & SDK authors | Auth, endpoint/tool schema, request/response examples, error codes, idempotency, rate limits | Prose drifting from runtime schema |
| **Architecture Doc** | Architects & maintainers | System boundary, C4 views, data ownership, invariants, cross-links to ADRs | Stale diagram contradicting live imports |
| **Technical Spec / RFC** | Reviewers deciding build shape | Problem, goals/non-goals, proposed design, alternatives rejected, risks, rollout, open questions | Burying the decision under background lore |
| **ADR** | Future maintainers | Status, date, context, drivers, options, decision, negative consequences, rollback, review triggers | Rewriting an accepted ADR instead of superseding |
| **PRD** | Product, engineering, QA | User problem, scope/non-scope, acceptance criteria, success metrics, dependencies, launch risks | Vague criteria that QA cannot test |
| **Executive Summary** | Leaders approving spend/risk | Decision/ask in sentence 1, 3–5 quantified facts, risk & cost summary, concrete next milestone | Unanchored superlatives or implementation minutiae |
| **Decision Memo** | Decision owners | Question, options table, tradeoff matrix, recommendation, dissent/open risk, deadline | Hiding viable alternatives |
| **Project Update** | Cross-functional stakeholders | Status (`On Track` / `At Risk` / `Blocked`), progress since last update, next milestone, blockers with owners, asks | Activity lists without outcome or ETA |
| **Research Report** | Engineers & architects | Question, methodology/date, sourced findings table, confidence/gaps, citation list | Unsourced claims or stale version assumptions |
| **Release Notes / Changelog** | Users & operators | Highlighted behavior changes, breaking changes + upgrade step, fixes, security notes, exact tag/date | Internal refactor noise disguised as user value |
| **Public Article** | External technical audience | Concrete opening problem, verified example/code, measured tradeoff, limitations, concise close | Hype, unverified benchmarks, or generic intros |

## 3. Operational & Incident Documents

### Runbooks
Incident pressure breaks vague prose. Make every step copy-pasteable:
1. **Header**: Service, alert trigger, severity, owner, last verified date, required permissions.
2. **Pre-checks**: Read-only commands confirming the symptom first.
3. **Procedure**: Numbered commands paired with **expected output** after every mutating step so operators detect drift instantly.
4. **Rollback**: Stop condition, exact reversal command, and verification query.
5. **Escalation**: Next tier plus diagnostic bundle (zero secrets).

### Migration Guides
- State exact source -> target version, downtime window, and breaking changes.
- Three phases only. Run **Expand** (backward-compatible prep) before traffic shifts, execute **Switch** (cutover plus canary check), and defer **Contract** cleanup until the soak period finishes cleanly.
- Verify with one copy-pasteable command. Name the point of no return.

### Troubleshooting Guides
Use strict **Symptom -> Cause -> Verification -> Fix** entries. Quote exact error strings so search hits immediately. Never list speculative causes without telling the operator how to confirm or rule each one out.

### Incident Updates & Blameless Postmortems
- **Live incident update**: Impact (who/what is broken), current status (`Investigating` / `Identified` / `Monitoring` / `Resolved`), start timestamp (UTC ISO-8601), workaround, next update time.
- **Blameless postmortem**:
  1. Summary (duration, blast radius, severity, customer impact).
  2. Chronological timeline in UTC (detection, mitigation, resolution — cite logs/tickets).
  3. Contributing factors (systemic conditions, not named individuals at fault).
  4. What worked well / what slowed recovery.
  5. Action items with concrete **owner**, **priority**, **ticket/date**, and **verification criterion** (prevent/detect/mitigate).

## 4. Three-Pass Editing Workflow

Never edit structure, grammar, and facts in one blurry pass.

1. **Pass 1 — Structural edit**:
   - Move the core conclusion, decision, or action to the top.
   - Delete redundant preambles, off-topic detours, and duplicate facts (link to the canonical doc instead).
   - Check heading hierarchy (`H1 -> H2 -> H3`, never skipping levels) and verify every section serves the stated reader.
2. **Pass 2 — Copy edit**:
   - Tighten bloated sentences; cut hedge stacks ("might potentially consider") and throat-clearing ("It is important to note that").
   - Replace weak noun phrases with active verbs ("perform a validation of" -> "validate").
   - Fix parallel structure in bullet lists and table columns.
3. **Pass 3 — Plain-language edit**:
   - Prefer concrete words over jargon; define unavoidable acronyms on first use.
   - Limit procedures to **one action per numbered step**.
   - Keep conditionals **before** the action: "If staging returns `503`, roll back the canary" (not "Roll back the canary if staging returns `503`").

## 5. Fact, Source & Terminology Verification

- **Trace every claim**: Check versions against `package.json`, CLI flags against `bin/` source, MCP schemas against `src/mcp_tool_manifest.json`, licenses against upstream `LICENSE` files, and test claims against actual executed exit codes.
- **Zero fabrication**: Never invent metrics, commit SHAs, dates, benchmark deltas, or passing statuses. Mark gaps explicitly as `TODO (unverified)` or route to `@genin` / `@chunin`.
- **Historical integrity**: Never rewrite archived or dated reports to imply later fixes happened earlier; append a newer note or link a successor document.
- **Terminology consistency**: Pick one canonical name per concept and keep exact casing for CLI commands, file paths, API fields, and environment variables throughout the document (never alternate "skill pack", "plugin bundle", and "module set" for the same entity).

## 6. Reader Testing

Before publishing high-stakes docs (onboarding, migration, runbook, API guide):
1. Walk through every step in order on a clean context or dry-run fixture — flag any hidden prerequisite, missing flag, or ambiguous output.
2. Ask a reader unfamiliar with the change to summarize: **What changed? What must I do? How do I verify? How do I undo?**
3. Fix every hesitation point in the document itself; do not patch unclear writing with verbal side notes.

## 7. Accessibility

- Use semantic heading order (`H1` once per document, sequential `H2`/`H3`), real Markdown/HTML lists, and explicit table header rows.
- Write descriptive link text (`[Migration guide](docs/MIGRATION.md)`, never `click here`).
- Provide meaningful `alt` text for diagrams and screenshots summarizing the takeaway, not just "diagram".
- Never encode meaning through color alone; pair status colors with text labels (`PASS`, `BLOCKED`, `WARNING`).
- Preserve light-mode contrast and keyboard readability across exported PDF/PPTX/DOCX/HTML artifacts.

## 8. Localization-Aware Writing

Keep canonical technical specs in English (`en`) per `docs/SKILL-LANGUAGE-POLICY.md` while keeping prose easy to translate or pair bilingually:
- Keep CLI commands, code blocks, file paths, JSON keys, env vars, and API identifiers untranslated and exact.
- Avoid idioms, slang, sarcasm, culture-bound metaphors, and clipped ambiguous abbreviations.
- Use unambiguous ISO-8601 dates (`2026-12-18`) and UTC timestamps (`2026-12-18T08:35:00Z`).
- Write concise, complete sentences with clear antecedents ("Restart the worker process" rather than "Restart it").
- When authoring bilingual EN/ID references, use explicit `[English](#english) | [Bahasa Indonesia](#bahasa-indonesia)` anchors with matching code fences, symbols, and safety keywords.
