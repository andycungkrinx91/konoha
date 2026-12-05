# CSRF, CORS, Session & Browser-Boundary Security Audit Reference

Authorized red-team and secure-code audit reference for Cross-Site Request Forgery (`CWE-352`), CORS misconfiguration (`CWE-942`), Session Management flaws (`CWE-384`), Clickjacking (`CWE-1021`), and Open Redirects (`CWE-601`) inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-csrf`, `hunt-cors`, `hunt-session`, `hunt-clickjacking`, `hunt-open-redirect`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## High-Value Audit Vectors
1. **CSRF Protection Gaps (`CWE-352`)**:
   - Check state-changing endpoints (`POST`/`PUT`/`PATCH`/`DELETE`) for missing CSRF token validation, method-override bypasses (`GET` accepted for mutations), `Content-Type: text/plain` acceptance without preflight, or tokens not bound to the active session.
2. **CORS Origin Trust Flaws (`CWE-942`)**:
   - Test for reflected arbitrary `Origin` or `null` origin paired with `Access-Control-Allow-Credentials: true`, and flawed regex origin checks (e.g., unescaped dots or prefix/suffix substring matches).
3. **Session Lifecycle Defects (`CWE-384`, `CWE-613`)**:
   - Verify session ID regeneration on login/privilege change, server-side invalidation on logout and password change, `HttpOnly`/`Secure`/`SameSite` cookie flags, and absence of tokens in URL query strings.
4. **Clickjacking & Open Redirects (`CWE-1021`, `CWE-601`)**:
   - Audit `Content-Security-Policy: frame-ancestors` / `X-Frame-Options` on sensitive actions, and check redirect parameters (`next`, `returnTo`, `redirect_uri`) for protocol-relative (`//evil`) or backslash-normalized host escapes.

## Root-Cause Remediation Controls
- Enforce synchronizer-token or double-submit CSRF validation tied to the session alongside `SameSite=Lax` or `Strict` cookies and strict `Content-Type: application/json` enforcement.
- Maintain an exact-match CORS origin allowlist; never combine reflected or `null` origins with `Access-Control-Allow-Credentials: true`.
- Restrict post-login redirects to validated same-origin relative paths and enforce `frame-ancestors 'none'` (or explicit trusted origins).
