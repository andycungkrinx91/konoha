# Konoha Severity-Based Bug Triage Standard (v2.2.43; introduced v2.2.35, Issue #66)

Every confirmed defect discovered during implementation, code review, manual QA, full regression (`tests/run_all.ts`), or cross-platform CI enters severity triage before remediation or deferral. Unclassified bug notes do not ship.

This policy lives exclusively inside `.agents/dev-skills/konoha-maintenance/` and stays excluded from `src/templates/skills/`, `.agents/skills/`, and `packages/skills/`.

---

## 1. Mandatory Severity Levels

Classify every verified finding using one of four concrete priorities — or `Needs Investigation` when impact remains unverified:

| Priority | Label | Criteria & Release Impact |
|---|---|---|
| `P0` | **Critical** | Crash, data loss, secret or credential exposure, security boundary bypass, broken core install/upgrade/CLI/MCP startup, or CI-wide release gate failure with no safe workaround. |
| `P1` | **High** | Major functional break in a required capability, wrong or corrupted tool output, broken HITL gate or subagent routing, or failing OS leg on required behavior. |
| `P2` | **Medium** | Partial or bounded defect, degraded secondary path, workflow/policy gap, or documentation/diagram drift with a safe workaround. |
| `P3` | **Low** | Minor cosmetic, ergonomic, or low-impact edge defect that leaves correctness, security, and release gates intact. |
| `Needs Investigation` | **Unestablished Impact** | Reproducible anomaly or suspicious failure whose blast radius, root cause, or severity cannot yet be established. |

**No Silent Downgrades.** Never silently ignore a finding or downgrade it to `P2` or `P3` for scheduling convenience. Assign `Needs Investigation` until logs, code paths, or reproduction evidence establish the true priority.

---

## 2. Required Evidence Record (7 Mandatory Fields)

Do not mark speculative observations as confirmed bugs without evidence. Every verified finding must capture all seven fields:

1. **Affected Subsystem & Capability:** Exact module, CLI command, MCP tool, Web UI route, or OS target (e.g., `packages/domain/src/code_intel/impact.ts` — `code_impact` BFS boundary).
2. **Concise Description & Impact:** One crisp failure statement plus concrete user, security, or CI blast radius.
3. **Reproduction Steps & Observed vs. Expected Behavior:** Deterministic commands, inputs, and exact mismatch between observed and expected output.
4. **Raw Diagnostic Evidence:** Captured logs, test output, exit code, stack trace, or HTTP payload.
5. **Reproducibility & Workaround Status:** State whether reproduction is deterministic or intermittent (`reproducible: yes/intermittent/env-bound`) and whether a safe workaround exists.
6. **Proposed Priority & Rationale:** `P0 — Critical`, `P1 — High`, `P2 — Medium`, `P3 — Low`, or `Needs Investigation`, paired with the specific impact reason.
7. **Regression-Test Recommendation & Acceptance Criteria:** Exact test file or gate to add/update plus measurable conditions that close the bug.

---

## 3. Scope-Control & Remediation Rules

Bug triage governs both *what blocks delivery* and *how fixes are written*:

1. **Active `P0` / `P1` Findings Block Acceptance:** Any `P0` or `P1` defect affecting the active task or required capabilities blocks completion and Kage sign-off until fixed, regression-tested, and re-verified.
2. **Unrelated `P0` / `P1` Findings Escalate Out of Band:** Escalate and track unrelated `P0`/`P1` defects separately (dedicated GitHub issue or triage report) without bloating or hijacking the active feature PR.
3. **Track `P2` / `P3` Without Derailing Active Delivery:** Record `P2` and `P3` findings as GitHub issues or backlog items using the 7-field evidence schema so they stay visible without stalling the active feature.
4. **Never Weaken Gates:** Never relax, skip, or disable full regression (`tests/run_all.ts`), 3-OS CI legs, layer boundaries (`pnpm check:layers`), `aislop` (`100/100`), or Kage (`>= 98%`) gates to make a failure disappear.
5. **Surgical Diffs Only:** Prefer the smallest targeted correction that eliminates the root cause while preserving verified behavior. Do not opportunistically rewrite, reformat, or refactor working unrelated code during a bugfix.
6. **Mandatory Post-Fix Verification Loop:** After fixing any defect, add or update a targeted regression test, run the affected test module(s), and re-run the full regression and release verification gates (`build:ts`, `build:web`, `lint`, `typecheck`, `check:layers`, `aislop`, and available 3-OS CI legs).
