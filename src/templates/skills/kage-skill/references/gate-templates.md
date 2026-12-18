---
name: kage-skill/gate-templates
description: Detailed ADR format, risk assessment rubric, and standardized Kage Reviewer Confidence Gate report template.
---

# Kage: Architecture & Delivery Gate Templates

## SOP 1: Architectural Decision Record (ADR) Format
1. **Title & Status**: `ADR-[ID]: [Title]` (Proposed / Accepted / Superseded).
2. **Context & Problem Statement**: Concrete constraints, assumptions, and non-goals.
3. **Considered Options**: 2-3 distinct alternatives (including do-nothing or stdlib).
4. **Decision Matrix**: Evaluate Security, Performance/Scalability, Maintainability, and Operational Complexity.
5. **Decision & Trade-offs**: Chosen option, accepted risks, and rollback strategy.

## SOP 2-5: Planning, Security, Slop & Hygiene Checklists
- **Architecture Planning (Phase 2)**: Review Genin + Chunin outputs, define interface contracts and decoupled `plan_tasks`, set `needs_research: true` if facts are missing.
- **Security & Dependency Gate**: Verify Akatsuki `security_reviewed: true`, 0 High/Critical CVEs, 0 leaked secrets, Skill Guardian clean, and dependency/license verification (`rtk node tests/test_dependency_audit.ts`, `rtk node tests/test_dependency_posture.ts`, `rtk node tests/test_tarball_copyleft_scan.ts`; optional Socket CLI is advisory only).
- **Two-Step Zero-AI-Slop Pre-Gate (Target 100/100)**:
  1. `rtk npx aislop scan --changes` (or explicit changed paths) -> 0 findings, never use `aislop-ignore`.
  2. `konoha.anti_slop` + `antislop` craftsmanship checks (code, copy, UI, a11y, mobile).
- **Workspace Hygiene**: Verify single test directory invariant and removal of temporary debug/scratch scripts.

## SOP 6: Standardized Kage Reviewer Confidence Gate Report

```markdown
┌────────────────────────────────────────────────────────────────────────┐
│  KAGE REVIEWER CONFIDENCE GATE REPORT — [RELEASE / TASK TITLE]         │
│  Status: APPROVED · Overall Confidence: 100.0% (Threshold: ≥ 98.0%)    │
└────────────────────────────────────────────────────────────────────────┘

| Verification Category | Target | Evaluated Result | Category Confidence | Status |
| :--- | :--- | :--- | :--- | :--- |
| **Zero-AI-Slop Pre-Gate** | 0 findings across changed files (score 100/100) | 0 findings; 100/100 Healthy on `npx aislop scan --changes` & `konoha.anti_slop` | 100.0% | **PASS** |
| **Functional Acceptance** | 100% of acceptance criteria verified | All requirements executed cleanly with evidence | 100.0% | **PASS** |
| **Automated Test Validation** | 0 failures, 0 errors, 0 unhandled rejections | Test suites passed cleanly with 0 errors and 0 warnings | 100.0% | **PASS** |
| **Security & Dependency Audit** | 0 High/Critical CVEs; 0 Supply Chain anomalies | Audit clean; `test_dependency_audit.ts`, `test_dependency_posture.ts`, `test_tarball_copyleft_scan.ts` & Akatsuki gate PASS | 100.0% | **PASS** |
| **Clean Cutover & Hygiene** | 0 obsolete files, 0 scratch scripts, clean git | All temporary artifacts purged; clean git working tree | 100.0% | **PASS** |

**Confidence Verdict**: `100.0%` — Implementation complete, verified, and approved for delivery.
```
