# Konoha Architectural Gap Analysis

**Document Version:** 1.1.0 (Konoha v2.2.40)  
**Date:** 2026-11-08  
**Status:** Canonical Analysis

---

## 1. Executive Summary

This analysis evaluates Konoha's architecture to identify genuine architectural gaps. Guided by the principle **"Never add architecture to solve a problem that the existing architecture can solve"**, all improvements target existing subsystems rather than introducing parallel layers.

Every gap below states the code that exists today. Where a gap has since been closed, the row says so and names the implementation; it is not re-opened as future work.

---

## 2. Evaluation Decision Matrix

| Proposed Improvement Area | Existing Capability? | Current Owner | Sufficiency Assessment | Recommended Action |
|---|---|---|---|---|
| **Symlink-Safe Workspace Isolation** | YES | `src/file_tools/common.ts` | **Closed.** Path checks resolve physical targets with `fs.realpathSync` (lines ~119, ~204, ~248) before applying the workspace boundary, so a symlink pointing outside the workspace is rejected. | **NO ACTION**: keep the realpath resolution. Regression coverage belongs in the file-tools test suite. |
| **SDLC Remediation Depth Bounding** | YES | `src/mcp/langgraph/edges/router.ts`, `src/mcp/langgraph/nodes/remediate.ts`, `packages/domain/src/workflow/kage-reviewer/sdlc_manager.ts` | **Closed.** `remediateNode` enforces the 7-cycle / circuit-breaker bound and persists `remediation_count` plus `'remediating'` / `'circuit_open'` status onto `sdlc_tasks` (`packages/kernel/src/schema_ddl.ts`, `packages/kernel/src/db_schema.ts`); `reviewNode` also syncs `'circuit_open'` when Gate 2 blocks. | **NO ACTION**: keep the single graph breaker + `remediation_count` column rather than adding a second loop controller. |
| **FTS5 Query Sanitization & Exact Match** | YES | `packages/kernel/src/db.ts` (`sanitizeFts5Query`), `packages/domain/src/project_skill_indexer.ts` (`querySkillsByKeyword`) | **Closed.** `sanitizeFts5Query(query, { exactPhraseBoost: true })` emits a `"exact phrase"*` tier ahead of per-token prefix matches (while keeping default sanitization unchanged), and `_scoreKeywordRows` adds exact slug/space name boosts (`+2.5` exact, `+1.2` prefix/substring) over BM25 (`bm25(skills_fts, 10.0, 5.0, 8.0, 1.0)`). | **NO ACTION**: keep exact-phrase FTS5 tier and name-match scoring; `src/mcp/skills_search.ts` delegates keyword queries to `project_skill_indexer.ts`. |
| **New Parallel Memory Engine** | NO | N/A | Existing `projects`, `persona_memories`, `memory_audit_events`, and `memory_relations` tables in SQLite (`v8` Native Knowledge Brain) already satisfy persistence and provenance requirements. | **REJECT**: a parallel memory system would violate the single-concept rule. |
| **New Parallel Retrieval Engine** | NO | N/A | FTS5 + ONNX vector search + MS MARCO reranker already provides hybrid RRF retrieval. | **REJECT**: avoid duplication; tune existing hybrid weights. |

---

## 3. Targeted Improvement Plans

### Gap 1: Physical Realpath Workspace Boundary Protection — CLOSED

* **Does this capability already exist?** Yes, in `src/file_tools/common.ts` (`isPathAllowed`, `isIdeInstallationDirectory`).
* **Where does it live?** `src/file_tools/common.ts`.
* **What problem remained?** A malicious repository symlink (`symlink -> /etc/passwd` or `~/.ssh/`) would pass a textual `path.resolve` prefix check while pointing outside the workspace.
* **Status:** `fs.realpathSync` runs on the expanded and workspace paths before the boundary comparison, normalizing Windows separators. Textual prefix checks alone no longer decide access.
* **Measurable outcome:** symlink-based workspace traversal is resolved to its real target and rejected.

---

### Gap 2: SDLC Remediation Loop Termination Bound — CLOSED

* **Does this capability already exist?** Yes, in `src/mcp/langgraph/nodes/remediate.ts`, `src/mcp/langgraph/nodes/review.ts`, `src/mcp/langgraph/edges/router.ts`, and `packages/domain/src/workflow/kage-reviewer/sdlc_manager.ts` (`packages/domain/src/workflow/kage-reviewer/sdlc_task_helpers.ts`).
* **Where does it live?** Schema column `remediation_count INTEGER DEFAULT 0` on `sdlc_tasks` in `packages/kernel/src/schema_ddl.ts` and `packages/kernel/src/db_schema.ts`; CRUD and migrations in `sdlc_manager.ts`; cycle persistence in `remediate.ts` and `review.ts`.
* **What problem was solved?** Previously, the graph tripped its per-thread breaker and routed to `node_error` without persisting a per-task remediation counter or terminal `'circuit_open'` row status in `sdlc_tasks`.
* **Status:** Every remediation cycle in `remediateNode` checks whether the root task exists in `sdlc_tasks` and persists `remediation_count`, `slop_cycles`, and `'remediating'` or `'circuit_open'` (with circuit-breaker evidence) via `sdlcManager.updateTask`. `reviewNode` also records `'circuit_open'` and `remediation_count` when Gate 2 hits the 7-cycle block.
* **Measurable outcome:** Remediation attempts and `'circuit_open'` termination state persist per task in SQLite across restarts, verified by `tests/test_agent_langgraph_workflows.ts`.

---

### Gap 3: FTS5 Exact-Keyword Reranking Fallback — CLOSED

* **Does this capability already exist?** Yes, in `packages/kernel/src/db.ts` (`sanitizeFts5Query`) and `packages/domain/src/project_skill_indexer.ts` (`querySkillsByKeyword`, `_scoreKeywordRows`), invoked through `src/mcp/skills_search.ts`.
* **Where does it live?** `sanitizeFts5Query` in `packages/kernel/src/db.ts`; `querySkillsByKeyword` and `_scoreKeywordRows` in `packages/domain/src/project_skill_indexer.ts` (`bm25(skills_fts, 10.0, 5.0, 8.0, 1.0)`).
* **What problem was solved?** Hyphenated skill names such as `tokubetsu-jonin-skill` previously split into plain disjunctive terms without an exact-phrase FTS5 tier or exact-name boost, allowing longer body-only matches to outrank the named skill.
* **Status:** `sanitizeFts5Query(query, { exactPhraseBoost: true })` prepends `"exact phrase"*` before per-token prefix terms while preserving default `sanitizeFts5Query(query)` output. `_scoreKeywordRows` adds `+2.5` for exact slug/space matches and `+1.2` for prefix/substring matches on `name` or `skill_name`. Subpath resolution for `<skill>/<file>` and `<skill>/references/<file>` continues via `_findSubpathInMirror` in `src/mcp/skills_common.ts`.
* **Measurable outcome:** Exact skill-name queries (`"tokubetsu jonin"`, `"tokubetsu-jonin-skill"`) rank the named skill first ahead of longer body-only matches, verified by `tests/test_fts5_sanitization.ts`.
