# LLM, Agentic Tool-Use & RAG Vector Security Audit Reference

Authorized red-team and blue-team audit reference for Prompt Injection (OWASP LLM01), Indirect RAG/Context Poisoning, Unsafe Tool Execution (OWASP LLM06/LLM07), and Sensitive Data Disclosure in AI/MCP applications inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-llm-ai`, `hunt-rag-vector`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## High-Value Audit Vectors
1. **Direct & Indirect Prompt Injection (OWASP LLM01)**:
   - Audit how untrusted documents, web pages, skill files, database rows, and tool outputs enter prompts. Verify instruction/data separation and check whether embedded directives can trigger unauthorized tool calls or exfiltrate system secrets.
2. **RAG & Vector Store Isolation (`hunt-rag-vector`)**:
   - Verify tenant/workspace/role ACL enforcement *before* or *inside* vector/FTS5 retrieval (not merely in post-prompt instructions), and check for poisoned index entries that hijack retrieval ranking.
3. **Excessive Agency & Tool-Boundary Bypass (OWASP LLM06)**:
   - Inspect MCP/agent tool dispatchers for caller identity verification, path containment, command allowlists, and human-in-the-loop (HITL) approval gates before destructive or external side effects.
4. **Output Handling & Secret Leakage (OWASP LLM02/LLM05)**:
   - Verify LLM outputs are encoded before rendering in HTML/SQL/shell sinks and redacted before logging or telemetry persistence.

## Root-Cause Remediation Controls
- Enforce authorization, path boundaries, and secret redaction deterministically in code (never rely solely on prompt instructions).
- Treat all retrieved RAG chunks, external repos, and tool outputs as untrusted data; run Skill Guardian / static scanners before indexing third-party skills.
- Require explicit HITL approval for irreversible actions and enforce least-privilege tool scopes per agent role.
