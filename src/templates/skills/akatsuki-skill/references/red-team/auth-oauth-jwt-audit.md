# Authentication, OAuth, JWT & MFA Security Audit Reference

Authorized red-team and secure-code audit reference for Authentication Bypass (`CWE-287`), OAuth/OIDC misconfigurations (`CWE-345`), JWT cryptographic defects (`CWE-347`), SAML assertion tampering, and MFA bypass inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-auth-bypass`, `hunt-oauth`, `hunt-jwt-crypto`, `hunt-mfa-bypass`, `hunt-saml`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## Pre-Audit Scope & Authorization Gate
- Verify explicit written authorization (`authorized: true`) and local/dev/staging scope before active probing.
- Use synthetic test accounts only; never test against real user credentials or production identity providers.

## High-Value Audit Vectors
1. **JWT Cryptographic & Claim Verification (`CWE-347`)**:
   - Check for `alg: none` acceptance, RS256-to-HS256 algorithm confusion using public keys as HMAC secrets, unvalidated `jku`/`x5u`/`kid` header traversal, missing `exp`/`nbf`/`iss`/`aud` checks, and weak HMAC secrets.
2. **OAuth 2.0 / OIDC Flow Integrity (`CWE-345`)**:
   - Audit `redirect_uri` validation (prefix/suffix/path-traversal/subdomain matching), missing or non-bound `state`/PKCE `code_verifier`, authorization-code replay, and unverified email-claim account linking.
3. **MFA & Password-Reset Bypass (`CWE-287`, `CWE-640`)**:
   - Verify whether protected API endpoints enforce post-MFA session state directly (not just UI redirects), whether OTP codes enforce strict rate limits and single-use expiry, and whether reset tokens are cryptographically random and invalidated upon use.
4. **SAML & Federation Boundaries**:
   - Check XML signature wrapping (XSW), comment-injection username truncation, and strict assertion recipient/audience validation.

## Root-Cause Remediation Controls
- Pin allowed JWT algorithms server-side (never trust the token header's `alg`); validate `iss`, `aud`, `exp`, and key IDs against an explicit allowlist.
- Enforce exact-match `redirect_uri` allowlists, mandatory PKCE (`S256`), and session-bound `state`/`nonce` values on all OAuth/OIDC flows.
- Bind MFA completion into server-side session state and enforce per-account lockout/backoff on verification endpoints.
