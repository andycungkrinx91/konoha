# Cross-Site Scripting (XSS) Security Audit Reference

Authorized red-team and secure-code audit reference for Reflected, Stored, DOM, and Blind XSS inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-xss`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## Pre-Audit Scope & Authorization Gate
- Verify explicit written authorization (`authorized: true`) and local/dev/staging scope before active probing.
- Execute dynamic browser/scanner probes only inside `akatsuki-lab`; inspect AST/template sinks directly in Blue Mode.

## Testing & Verification Discipline
1. **Unique Numeric Canary Discipline**:
   - Use a distinctive 4+ digit numeric marker (e.g. canary token `91234`) instead of generic values (`1`, `XSS`) so reflected test markers cannot be confused with application help text.
2. **Encoding Gate (Strict False-Positive Elimination)**:
   - Unescaped `<script>` or raw event-handler attributes indicate execution risk (`CWE-79`).
   - Encoded entities (`&lt;script&gt;`, `&#x3C;script&#x3E;`) or URL-encoded form attribute values (`%22onclick%3D`) indicate working output escaping — NEVER report encoded reflections as XSS.
   - Do not misattribute CSP blocks or WAF 4xx rejections as exploitable XSS; log error codes verbatim under Zero-Hidden-Errors.
3. **Context Hierarchy**:
   - **HTML Body Context**: test raw tag boundary injection and verify raw angle brackets render in the DOM.
   - **Attribute Context**: check quote breakout into event handlers when `<` is escaped.
   - **URL / `href` Context**: check whether `javascript:` schemes pass URI allowlist validation on user-controlled links (`href`, `ReturnUrl`, `redirect`).
   - **DOM Sinks**: audit `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `{@html ...}` / `dangerouslySetInnerHTML`, and `eval`-like sinks.
4. **Stored & Blind XSS OOB Gate**:
   - Crown-jewel surfaces: admin moderation consoles, support tickets, collaborative markdown/rich-text, user profile bio/tags, error-log viewers, and uploaded SVG files.
   - Claims of blind/stored XSS require real browser execution or verified out-of-band callback evidence tagged per input sink — never guess from HTTP 200 submission status.

## Root-Cause Remediation Controls
- Apply context-aware output encoding by default (React/Svelte text bindings, template auto-escaping).
- Sanitize unavoidable rich HTML with allowlist-only sanitizers (e.g., DOMPurify with strict tag/attribute allowlists; disallow inline SVG scripts).
- Enforce `http://` / `https://` URI protocol validation before rendering dynamic `href` links.
- Deploy strict `Content-Security-Policy` (nonce/hash-based, avoiding `unsafe-inline`) and `HttpOnly` session cookies as defense-in-depth.
