# IDOR & Broken Object Level Authorization (BOLA) Audit Reference

Authorized red-team and code-review reference for Insecure Direct Object References (`CWE-639`, OWASP API1:2023) inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-idor`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## Priority Audit Surfaces
- Multi-tenant B2B/SaaS APIs carrying `org_id`, `tenant_id`, `account_id`, `workspace_id`, `business_id`.
- Financial/billing routes (`/invoices/download?id=`, `/orders/{order_id}`, payout/voucher endpoints).
- Private messaging, file attachments, reports, and GraphQL `node(id:)` / query-by-ID resolvers.
- Legacy API versions (`/api/v1/` still active alongside hardened `/api/v2/`) and mobile-only backend endpoints.

## Non-Destructive Audit Sequence
1. **Inventory Object References**:
   - Catalog routes accepting identifiers (`id`, `_id`, `uuid`, numeric/hashed references, query sort/filter owner fields).
2. **Two-Account & Cross-Tenant Differential Testing (Test Accounts Only)**:
   - Provision isolated synthetic test users: `User A` (resource owner) and `User B` (unaffiliated peer / separate org).
   - Replay `User A`'s object IDs with `User B`'s bearer token across ALL HTTP verbs (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) and GraphQL queries/mutations.
   - Verify whether `User B` receives `200 OK` + foreign object data or mutation instead of expected `403 Forbidden` / `404 Not Found`.
3. **Indirect & Secondary Checks**:
   - Inspect whether predictable sequential IDs or UUIDs leak in sibling endpoints, GraphQL responses, or static JS bundles.
   - Check HTTP method overrides (`X-HTTP-Method-Override`), trailing path normalizations, and case differences.
   - Flag un-scoped database lookups in source code (`Model.findById(req.params.id)` without `{ userId: req.user.id }` or `{ tenantId: req.user.tenantId }`).
4. **Evidence Redaction Invariant**:
   - Demonstrate differential authorization cleanly using synthetic test records; mask any PII, session cookies, and tokens in captured evidence logs.

## Root-Cause Remediation Controls
- Enforce server-side authorization and tenant/ownership scoping directly inside every data-access query (`WHERE id = ? AND tenant_id = ?`).
- Apply central policy/RBAC/ABAC middleware consistently across REST, GraphQL resolvers, WebSockets, and file download controllers — never rely on client-hidden UI controls or unvalidated UUID secrecy alone.
- Prefer `404 Not Found` or uniform `403 Forbidden` without leaking foreign record metadata.
