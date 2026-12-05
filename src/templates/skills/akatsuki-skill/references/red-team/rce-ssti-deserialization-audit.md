# RCE, SSTI, Deserialization, LFI, XXE & File-Upload Audit Reference

Authorized red-team and SAST audit reference for Command/Code Injection (`CWE-78`, `CWE-94`), Server-Side Template Injection (`CWE-1336`), Insecure Deserialization (`CWE-502`), Path Traversal / LFI (`CWE-22`), XXE (`CWE-611`), and Unrestricted File Upload (`CWE-434`) inside isolated `akatsuki-lab` or local/dev Konoha targets.

## Source & License Attribution
- Upstream: [`elementalsouls/Claude-BugHunter`](https://github.com/elementalsouls/Claude-BugHunter) (`hunt-rce`, `hunt-ssti`, `hunt-deserialization`, `hunt-lfi`, `hunt-xxe`, `hunt-file-upload`, Copyright (c) 2026 Sachin Sharma, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for skill/doc content; code MIT)
- Changes: Adapted and condensed for Konoha's fail-closed `akatsuki-lab` local/dev/staging scope; external targeting and upstream installer scripts excluded.
- Scope: `akatsuki-skill` (`mode: red`, `@akatsuki` authorized engagements only)

## Pre-Audit Scope & Authorization Gate
- Execute dynamic probes exclusively inside `akatsuki-lab` containers; use benign mathematical or canary markers (`7*7`, harmless marker reads) and never run destructive OS commands.

## High-Value Audit Vectors
1. **OS Command & Code Injection (`CWE-78`, `CWE-94`)**:
   - Trace user input reaching `exec`, `execSync`, `spawn(..., { shell: true })`, `child_process`, or dynamic evaluators. Verify argument-array execution without shell interpolation.
2. **Server-Side Template Injection (`CWE-1336`)**:
   - Check where user-supplied strings are compiled as template source (Jinja2, Handlebars, EJS, Pug, Twig, Thymeleaf) rather than passed as template data variables.
3. **Path Traversal, Symlink Escape & File Upload (`CWE-22`, `CWE-434`)**:
   - Verify canonical `realpathSync` containment against a canonicalized base root (both sides canonicalized), reject `..`/null-byte/drive-letter escapes, validate uploaded MIME + magic bytes + extension allowlists, and store uploads outside executable/static-HTML roots.
4. **Deserialization & XXE (`CWE-502`, `CWE-611`)**:
   - Audit binary/YAML/XML parsers for unsafe constructors (`yaml.load`, `pickle`, Java `ObjectInputStream`, PHP `unserialize`) and enabled DTD / external entity resolution in XML/SVG/DOCX parsers.

## Root-Cause Remediation Controls
- Replace shell execution with `execFile`/`spawn` using explicit argument arrays and `shell: false`; ban `eval`/`new Function` on untrusted data.
- Canonicalize both target and base paths with `realpath` before boundary checks; disable DTD/external entities in all XML parsers; use safe JSON schemas instead of polymorphic deserialization.
