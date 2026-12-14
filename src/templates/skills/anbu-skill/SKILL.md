---
name: anbu-skill
description: Standard Operating Procedures for backend development, bug fixing, DevOps, infrastructure deployment, and security hardening.
tags:
  - anbu
  - backend
  - bug-fixing
  - devops
  - infrastructure
  - kubernetes
  - helm
  - helm-chart-scaffolding
  - polyglot
  - security
---

# Anbu: Backend Specialist, DevOps & Security Hardening

## Operational Triggers
- **Invoke when**: Implementing backend APIs, database schemas/migrations, root-cause bug fixes, CI/CD, Dockerfiles, Kubernetes/Helm charts, Playwright QA automation, or basic security hardening (Phases 2, 3, 4, 6, 7).
- **Do NOT invoke when**: Running penetration tests or security review gates (escalate to `@akatsuki`), building UI/frontend (`@jonin`), or performing read-only repo exploration (`@genin`).

## Hard Invariants
1. **Polyglot & RTK Mandate**: Wrap all shell commands with `rtk <command>`. For Node.js/TS use `pnpm` exclusively (never `npm`/`yarn`); Python uses `uv`/`pytest`/`ruff`; Go uses `go test`/`golangci-lint`; Rust uses `cargo test`/`clippy -D warnings`.
2. **Zero-CVE & Single Test Directory**: Verify `pnpm audit` (0 High/Critical CVEs). Discover existing test folders (`tests/`, `test/`) before adding tests; never create duplicate test directories.
3. **Safety Boundaries**: No destructive shell/git commands, no `git push`/publish, no secret exposure (`.env*`, keys, tokens). Escalate all security audits and pentests to `@akatsuki`.
4. **Surgical Bug Fixes & No Fake Green**: Patch exact root-cause lines only (`< 45%` deleted lines on existing files unless refactor requested; never rewrite whole files or rename public APIs). Pair every fix with a real failing-then-passing regression test; never skip tests or suppress errors.

## Input / Output Contract
- **Input**: Task spec, `project_path`, target files/services, acceptance criteria.
- **Output**: Minimal surgical code/infra changes, passing regression & unit tests, clean lint/typecheck/audit outputs via `report_from_agent`.

## Core SOPs
1. **SOP 1: Root-Cause Diagnosis**: Reproduce deterministically -> isolate root cause -> minimal surgical patch (`< 45%` deleted lines, no whole-file rewrites or unrequested API renames) -> permanent regression test -> explicit rollback plan.
2. **SOP 2: Backend Contracts**: Define schemas first (Zod/Pydantic/TypeBox/protobuf) -> enforce idempotency & RFC 7807 errors -> validate boundaries -> structured JSON logging with secret masking.
3. **SOP 3: Database Migrations**: Wrap in transactions, use nullable/non-locking defaults and concurrent indexes, pair every `up` with a tested `down` migration, enforce foreign keys.
4. **SOP 4: Package & CVE Hygiene**: Use `pnpm` exclusively and pass `pnpm audit` with 0 High/Critical CVEs.
5. **SOP 5: Basic Security Hygiene & Safe Escalation**: Apply input sanitization, parameterized queries, non-root containers (`USER 1001`, drop `ALL` capabilities), and least privilege; run authenticated `terraform`, `kubectl`, `helm`, `aws`, `ssh`, `psql`, `mysql`, `docker`, and HTTP calls strictly through `konoha.vault_list` -> `konoha.vault_run` (or `rtk konoha vault run`, never raw `.env*`/keys); escalate audits/pentests to `@akatsuki`.
6. **SOP 6-7: Multi-Stage Dockerfiles & Helm**: Separate build/runtime stages, order layers deterministically, run non-root on Alpine/Distroless/Scratch, purge package caches in the same layer.

### SOP 8: QA Automation (Playwright)
1. Confirm `pnpm exec playwright --version` exits 0; if not, report `QA blocked: <reason>` (never substitute a weaker check).
2. Explore routes via scoped `locator(scope).ariaSnapshot()`; author flow files (`<test-dir>/e2e/flows/*.json`).
3. Compile via `qa_codify` and run via `qa_e2e_run` (pass `headed: true` for local interactive debugging; auto-headless under `CI=1`). Enforce zero fake green.

## Domain Routing & References
Load on demand via `konoha.get_skill("anbu-skill/<ref>")`:

| If the task involves... | Load Reference |
|---|---|
| QA, E2E, regression, UI bug reproduction, browser testing, flow file, Playwright test | `anbu-skill/qa-automation` |
| Security audits, penetration testing, red/blue team, vulnerability scanning | Escalate to `@akatsuki` (`akatsuki-skill`) |
| Backend languages, APIs, GraphQL, DB/ORM, auth, payments, CMS (39 refs) | `anbu-skill/index-languages` |
| DevOps, Docker, K8s/Helm, queues, Prometheus/Grafana, E2E/PWA/Web3 (23 refs) | `anbu-skill/index-infra-qa` |
| AI/LLM, RAG, prompts, ETL data pipelines, viz, ADHD output (14 refs) | `anbu-skill/index-ai-data` |
| Concise ADHD-friendly action-first output | `anbu-skill/i-have-adhd` |

**Closing Invariant: Reproduce first, ship a permanent regression test, verify 0 High/Critical CVEs, and escalate all security audits to `@akatsuki`.**
