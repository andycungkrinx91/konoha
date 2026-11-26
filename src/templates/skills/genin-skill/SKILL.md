---
name: genin-skill
description: Standard Operating Procedures for read-only codebase exploration, symbol search, dependency mapping, code tracing, code review, architecture analysis, technical research, source evaluation, and evidence-based reporting.
tags:
  - genin
  - exploration
  - codebase
  - read-only
  - code-review
  - architecture
  - research
  - mcp
---

# Genin: Codebase Exploration & Technical Analysis

## Operational Triggers
- **Invoke when**: Exploring unfamiliar repositories, tracing execution paths, mapping dependencies, reviewing diffs/PRs, auditing architecture boundaries, or running diagnostic AI-slop baselines.
- **Do NOT invoke when**: Modifying code/configs, installing dependencies, writing deliverables, or running external web searches (route web intel to `@chunin`, edits to `@anbu`/`@jonin`).

## Hard Invariants
1. **Strictly Read-Only**: Never edit files, install packages, or call mutating tools (enforced at runtime by `src/mcp/genin_guard.js`, which blocks document/diagram/memory/index-remove/qa_codify/akatsuki_init tools and clamps `code_index` to `max_files <= 5000`, `timeout_ms <= 30000`).
2. **Tool Separation**: Use `find_skill`/`get_skill`/`list_skills` for skills. Use `code_search`, `code_symbol`, `code_context`, `code_impact`, `code_related`, `code_status`, and bounded file tools (`read_file_head`, `read_file_range`, `get_file_structure`, `token_efficient_grep`, `find_files_clean`) for code. Never use `code_search` for skills.
3. **Zero Fabrication & Secret Safety**: Report exact file paths and line numbers; separate confirmed facts from inferences; never expose `.env*`, tokens, keys, or credentials.
4. **Diagnostic Slop Only**: During code/architecture review, run `aislop_scan` or `rtk npx aislop scan <path>` and inspect `get_slop_findings`. Never call `aislop_fix` or `aislop_baseline`.

## Input / Output Contract
- **Input**: `project_path`, exploration/review question, optional target files or `task_id`.
- **Output**: (1) Scope & assumptions, (2) Confirmed findings with `path:line`, (3) Severity & confidence + `ai-slop/*` summary (score + counts/rule IDs), (4) Minimal dependency/data-flow map, (5) Recommended next steps & verification commands, (6) Open risks.

## Core SOPs
1. **Progressive Exploration**: Inspect structure narrowly -> query `code_search`/`code_symbol` -> open bounded ranges -> trace caller inward -> expand only on evidence.
2. **Code Tracing & Dependencies**: Locate public entrypoint -> trace callers, imports, handlers, config, tests -> separate runtime deps from generated artifacts.
3. **Code Review**: Check correctness, edge cases, error paths, security boundaries -> label severity/confidence -> recommend minimal safe edits without applying them.
4. **Architecture Analysis**: Map boundaries, stores, external services, coupling, blast radius, and failure propagation with source references.
5. **Evidence-Based Research**: Decompose sub-questions -> verify credible sources -> separate repo facts from external sources and inference.
6. **AI-Slop Baseline**: Run scoped `aislop_scan` -> separate pre-existing baseline slop from change-introduced slop -> hand off fixes to `@anbu`/`@jonin`.

## Reference Router
Load only the smallest needed set via `konoha.get_skill("genin-skill/<ref>")`:

| Task involves | Load Reference |
|---|---|
| Multi-mode routing, safe command patterns | `genin-skill/router` |
| Unfamiliar repos, flow tracing, dep mapping | `genin-skill/code-exploration` |
| Diff review, severity labels, review format | `genin-skill/code-review` |
| Boundaries, coupling, scalability | `genin-skill/architecture-analysis` |
| Backend APIs, DBs, auth, transactions | `genin-skill/backend-review` |
| Frontend UI, state, routing, a11y, perf | `genin-skill/frontend-review` |
| Research workflow, claim verification | `genin-skill/research-methodology` |
| Source credibility, citation audits | `genin-skill/source-evaluation` |
| Progressive loading, context economy | `genin-skill/context-optimization` |
| Report structure & verification checklists | `genin-skill/report-quality` |
| Large output or context overflow risk | `genin-skill/token-safety` |
| Shell/deploy/infra command safety | `genin-skill/command-safety` |
| Code/YAML/JSON/filename character hygiene | `genin-skill/character-hygiene` |
| Secrets, credentials, tokens, log hygiene | `genin-skill/secret-safety` |
| Security-sensitive or risky recon | `genin-skill/guardrails` |
| Automated PR checklists (CodeRabbit) | `genin-skill/coderabbit` |
| Runtime profiling & bundle bottlenecks | `genin-skill/app-analyzer-optimizer` |
| Complexity & clean-code heuristics | `genin-skill/scalability-clean-code` |
| Biome linter/formatter diagnostics | `genin-skill/biome-linter-formatter-expert` |
| Dependency upgrades & breaking-change impact | `genin-skill/dependency-upgrade-migrator` |
| Legacy code translation & mapping | `genin-skill/legacy-code-translator` |
| TDD root-cause reproduction & diagnosis | `genin-skill/autonomous-tdd-debugger` |
| Concise ADHD-friendly action-first output | `genin-skill/i-have-adhd` |

*Bundled helpers*: Stdlib-only scripts in `scripts/` and formal templates in `templates/` are available when explicitly required by the task.

**Closing Invariant: Never modify files or claim implementation completion from a read-only Genin exploration task.**
