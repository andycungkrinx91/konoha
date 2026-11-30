# API Security & Misconfiguration Audit Reference

Authorized red-team and SAST audit reference for API Security Misconfigurations (OWASP API Top 10:2023, Mass Assignment `CWE-915`, Prototype Pollution `CWE-1321`, CORS `CWE-942`, and JWT validation defects `CWE-347`) inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-api-misconfig`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## Core Audit Vectors
1. **Mass Assignment (`CWE-915`, OWASP API3:2023)**:
   - Audit profile updates, signup, checkout, and account recovery handlers passing raw `req.body` into ORM `.create()` / `.update()`.
   - Test bounded synthetic fields (`role`, `is_admin`, `verified`, `discount`, `balance`) on test accounts to confirm server-side field allowlisting rejects privilege/business-field tampering.
2. **Server-Side Prototype Pollution (`CWE-1321`)**:
   - Identify deep-merge / object-cloning sinks (`Object.assign`, recursive merge helpers, query-string nested object parsers).
   - Never stop at HTTP `200`; prove end-to-end reachability using a harmless marker key (e.g. `pp_marker_check`) verified against a concrete downstream effect (JSON spacing/defaults, config fallback, status override) inside `akatsuki-lab`, avoiding destructive payload execution.
3. **Server-Side Parameter Pollution (`CWE-20`)**:
   - Inspect endpoints forwarding user input into backend REST URL paths or query strings (`/api/internal/users/<input>/email`); check URL-encoded `&`, `#`, `?`, `../` boundary normalization against unintended internal parameter overrides.
4. **JWT & Auth Misconfiguration (`CWE-347`)**:
   - Verify signature enforcement rejects `alg: "none"`, blank signatures, untrusted `kid` path traversal / `jku` SSRF, and RS256-to-HS256 public-key algorithm confusion.
5. **GraphQL, CORS & HTTP Verb Misconfigurations**:
   - Check GraphQL production introspection exposure, batching/depth limits (`DoS`), and per-resolver auth checks.
   - Check CORS `Access-Control-Allow-Origin` reflection combined with `Access-Control-Allow-Credentials: true` (including `null` origin and weak subdomain regexes like `target.com.evil.local`).
   - Verify HTTP `TRACE`, debug endpoints (`/swagger-ui`, `/api-docs`, `/metrics`), and `X-HTTP-Method-Override` behavior against auth middleware.

## Root-Cause Remediation Controls
- Validate every API payload with strict allowlist schemas (`additionalProperties: false` / Zod `.strict()` / explicit DTO field mapping).
- Guard recursive object merges against `__proto__`, `constructor`, and `prototype` keys; freeze `Object.prototype` where compatible or use `Map` / `Object.create(null)`.
- Pin explicit JWT verification algorithms (`algorithms: ['RS256']` or `['EdDSA']`) and strict `iss`/`aud`/`exp` checks.
- Replace dynamic CORS origin reflection with an exact-match origin allowlist.
