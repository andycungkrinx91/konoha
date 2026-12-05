# SQL & NoSQL Injection Security Audit Reference

Authorized red-team probing and SAST audit reference for SQL Injection (SQLi, `CWE-89`) and NoSQL Operator Injection (NoSQLi, `CWE-943`) inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-sqli` and `hunt-nosqli`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## High-Value Audit Surfaces
- Query-driven API routes (`/search`, `/filter`, `/sort`, `/report`, pagination `offset`/`limit`/`order`).
- Multi-tenant reporting exports and analytics microservices.
- Raw ORM escape hatches (`Sequelize.literal`, Django `.raw()` / `extra()`, SQLAlchemy `text()`, raw GraphQL resolver string interpolation).
- JSON/query-array handlers connected to MongoDB or document stores (`$where`, `$regex`, `$ne`, `$gt`).

## Non-Destructive Verification Workflow
1. **Establish Clean Baseline**:
   - Record baseline HTTP status, response byte length, content shape, and latency before sending boundary inputs.
   - Never trust client hint text blindly; decide audit vectors strictly from observed server responses and error logs.
2. **Boundary Error & Differential Checks**:
   - Probe single quotes `'`, double quotes `"`, backticks `` ` `` on string parameters and inspect verbatim DB parser errors vs clean 4xx validation rejections.
   - Verify boolean differential behavior (`AND 1=1` vs `AND 1=2`) before escalating to slower timing checks (`SLEEP(5)` / `pg_sleep(5)` / `WAITFOR DELAY`).
3. **ORM / UNION Verification Limits**:
   - Confirm column count incrementally (`ORDER BY` / `UNION SELECT NULL...`) only with harmless constant markers inside authorized `akatsuki-lab` test instances.
   - Strictly forbid destructive SQL mutations (`DROP`, `DELETE`, `UPDATE` of real rows, arbitrary filesystem writes).
   - Run `sqlmap` exclusively inside `akatsuki-lab` with bounded scope (`--batch --level=1 --risk=1` default).
4. **NoSQL Operator Audit**:
   - Check whether JSON body parsers or bracketed query-string parsers (`field[$ne]=x`, `{"field": {"$gt": ""}}`) allow operator objects into database `.find()` / `.findOne()` predicates instead of coerced primitive strings.

## Root-Cause Remediation Controls
- Enforce parameterized queries / prepared statements everywhere; forbid string interpolation inside SQL or SOQL builders.
- Coerce and schema-validate every incoming parameter (`zod` / `pydantic` / strict `typeof === 'string'`) before passing objects to MongoDB / Mongoose / Prisma / SQLite queries.
- Suppress verbose raw SQL stack traces in external HTTP responses while logging full verbatim errors internally per Zero-Hidden-Errors.
