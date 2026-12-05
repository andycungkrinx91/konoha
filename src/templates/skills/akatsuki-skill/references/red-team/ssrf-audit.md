# Server-Side Request Forgery (SSRF) Audit Reference

Authorized red-team and secure-architecture audit reference for Server-Side Request Forgery (`CWE-918`, OWASP A10:2021) inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-ssrf`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## High-Value SSRF Sinks
- Outbound URL fetchers: webhook registrations, link-preview / OpenGraph unfurlers, dataset/avatar importers.
- Server-side document/media processors: headless Chromium PDF generators, SVG rasterizers, XML parsers, `ffmpeg` URL inputs.
- Cloud metadata surfaces: AWS/GCP/Azure link-local IMDS (`169.254.169.254`, `metadata.google.internal`), Kubernetes kubelet/metrics endpoints, internal loopback ports (`127.0.0.1`, `[::1]`, `0.0.0.0`).

## OOB-Or-It-Didn't-Happen Gate (Mandatory)
1. **Strict Evidence Standard**:
   - Claims of blind SSRF require verified DNS or HTTP callback proof to an isolated lab listener.
   - **NOT Confirmation**: server merely echoing the input URL string in an error message, HTTP 4xx validation latency, or scheme-check status differences without an outbound connection.
2. **Single-Parameter Isolation & Negative Controls**:
   - Never batch-test four candidate URL fields (`url`, `apiUrl`, `endpoint`, `target`) with a single marker.
   - Generate a distinct tagged marker per candidate parameter, test one at a time, and record **negative controls** (fields that produce zero callbacks) so remediation targets the real sink.
3. **Blind vs Full-Read Severity Discrimination**:
   - **Full-Read SSRF**: upstream response body/headers return to caller (High/Critical if reaching internal APIs or cloud IMDS).
   - **Blind SSRF**: outbound callback occurs without returning response body (evaluate internal side-effect / DNS exfil impact honestly; do not inflate severity).
4. **Parser Differential & Bypass Checks (Local Lab)**:
   - Check alternate IP notations (`[::1]`, `0.0.0.0`), HTTP redirect chains (`302 -> internal target`), and TOCTOU DNS rebinding where hostname resolution happens separately from socket connection.

## Root-Cause Remediation Controls
- Enforce strict `https://` scheme allowlist and explicit domain/IP allowlists at egress.
- Resolve DNS once, validate resolved IP against private/loopback/link-local CIDR blocks (`10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc00::/7`), pin the validated IP on the HTTP client, and disable automatic cross-boundary redirects.
- Enforce AWS IMDSv2 (`HttpTokens: required`, hop limit `1`) and metadata egress firewall rules.
