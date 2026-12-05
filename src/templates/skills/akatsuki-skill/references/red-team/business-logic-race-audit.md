# Business Logic, Race Conditions, HTTP Smuggling & Cache Poisoning Audit Reference

Authorized red-team and architecture audit reference for Business Logic Flaws (`CWE-840`), Race Conditions / TOCTOU (`CWE-362`), Exceptional Conditions (`CWE-755`), HTTP Request Smuggling (`CWE-444`), and Web Cache Poisoning (`CWE-349`) inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-business-logic`, `hunt-race-condition`, `hunt-exceptional-conditions`, `hunt-http-smuggling`, `hunt-cache-poison`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## High-Value Audit Vectors
1. **Race Conditions & TOCTOU (`CWE-362`, `CWE-367`)**:
   - Audit check-then-act sequences (quota consumption, single-use tokens, balance transfers, invite redemption, DB migrations) for missing atomic transactions, unique constraints, or optimistic locking under concurrent requests.
2. **Business Logic & State-Machine Bypass (`CWE-840`)**:
   - Test step-skipping in multi-stage workflows, negative/zero/NaN/overflow quantities, currency/rounding manipulation, and client-supplied pricing or role flags.
3. **Fail-Open Exceptional Conditions (`CWE-755`)**:
   - Inspect `catch` blocks, timeout fallbacks, and partial-failure handlers to verify that errors fail closed instead of bypassing auth, validation, or quota checks.
4. **HTTP Desync & Cache Key Confusion (`CWE-444`, `CWE-349`)**:
   - Check reverse-proxy vs backend header handling (`Content-Length` vs `Transfer-Encoding`, `X-Forwarded-Host`, `X-Original-URL`) and verify unkeyed headers cannot poison cached responses.

## Root-Cause Remediation Controls
- Enforce invariants in atomic database transactions (`BEGIN IMMEDIATE` / row-level locks / `UNIQUE` constraints / idempotency keys) rather than application-memory checks.
- Validate all state transitions and numeric bounds server-side; ensure every exception path fails closed with explicit error propagation.
- Normalize or reject ambiguous `Transfer-Encoding`/`Content-Length` framing at the edge and exclude unkeyed forwarding headers from response generation.
