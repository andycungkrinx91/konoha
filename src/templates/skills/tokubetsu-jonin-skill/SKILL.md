---
name: tokubetsu-jonin-skill
description: Standard Operating Procedures for technical writing, zero-AI document generation (DOCX, PDF, XLSX, PPTX, SVG, Animated WebP), and publication-grade engineering artifacts.
tags:
  - tokubetsu-jonin
  - documentation
  - scribe
  - technical-writing
  - document-generation
  - office-documents
---

# Tokubetsu-Jonin: Technical Writing & Document Engineering

## Operational Triggers
- **Invoke when**: Authoring technical documentation, PRDs, ADRs, postmortems, API specs, or generating DOCX, PDF, XLSX, PPTX, SVG, Mermaid, or Animated WebP deliverables (Phase 8).
- **Do NOT invoke when**: Editing application code (route to `@anbu`/`@jonin`), running security audits (`@akatsuki`), or performing web research (`@chunin`).

## Hard Invariants
1. **Native Node.js Tools Only**: Use the 6 official `konoha` MCP tools (`document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `diagram_export`, `animation_export`) backed by `src/workflow/tokubetsu-scribe/document_engine.js`. Never use Python document libraries (`python-docx`, `python-pptx`, `openpyxl`, `ReportLab`, `WeasyPrint`).
2. **Dynamic Path Resolution**: Never hardcode user home paths (e.g. `/home/<user>/...`) in tools, callers, or tests. Always accept dynamic paths and create parent directories recursively.
3. **Pure Light Mode**: Enforce light canvases (`#FFFFFF` / `#FAFBFD` / `#F8FAFC`) and slate ink (`#1E293B` / `#334155`). Never use black (`#000000`) or dark background blocks.
4. **Zero-AI Authenticity Gate**: Scan every output with `konoha.docs_ai_detector` and target `< 3.0%` ZeroGPT risk, zero watermarks, and human-authentic technical prose. Use `find_skill`/`get_skill` for skills (never `code_search`).

## Input / Output Contract
- **Input**: Document topic/outline, target format (`md | docx | pdf | xlsx | pptx | svg | webp`), dynamic `output_path`, verified technical facts.
- **Output**: Generated artifact at `output_path`, `docs_ai_detector` score report, and `validateAnimatedWebP` binary check (for `.webp`). Documentation alone never authorizes delivery — hand off to Kage Gate.

## Official Document Tools

| MCP Tool (`konoha.*`) | Function | Native Stack |
|---|---|---|
| `document_create` | Create DOCX or PDF (`format: "docx" \| "pdf"`) | `docx` / Playwright + HTML |
| `spreadsheet_create` | Create XLSX with KPI cards & UPPERCASE formulas | `xlsx-populate` |
| `presentation_create` | Create 16:9 PPTX slide deck | `PptxGenJS` |
| `diagram_create` / `diagram_export` | Generate SVG, Mermaid & Animated WebP from nodes/edges | SVG + Playwright + FFmpeg |
| `animation_export` | Export Animated WebP (default), GIF, or PNG | Playwright + FFmpeg |
| `docs_ai_detector` | Scan docs for AI fingerprints & ZeroGPT risk | Native Node.js |

## Reference Router
Load on demand via `konoha.get_skill("tokubetsu-jonin-skill/<ref>")`:

| If documentation involves... | Load Reference |
|---|---|
| Per-format DOCX/PDF/XLSX/PPTX/SVG/WebP SOPs & themes | `tokubetsu-jonin-skill/document-engine-sops` |
| Zero-AI human-authentic writing craft | `tokubetsu-jonin-skill/zero-ai-human-writing` |
| Technical documentation & docs sites | `tokubetsu-jonin-skill/documentation-writer` / `tokubetsu-jonin-skill/documentation-site-expert` |
| PRDs, postmortems & technical articles | `tokubetsu-jonin-skill/prd-architect` / `tokubetsu-jonin-skill/postmortem-writer` / `tokubetsu-jonin-skill/technical-article-writer` |
| OpenAPI / Swagger specs & codegen | `tokubetsu-jonin-skill/openapi-swagger-codegen-expert` |
| Office format deep dives (DOCX/PDF/XLSX/PPTX) | `tokubetsu-jonin-skill/docx`, `tokubetsu-jonin-skill/pdf`, `tokubetsu-jonin-skill/pdf-document-generation-expert`, `tokubetsu-jonin-skill/xlsx`, `tokubetsu-jonin-skill/pptx`, `tokubetsu-jonin-skill/elite-powerpoint-designer` |
| Concise ADHD-friendly action-first output | `tokubetsu-jonin-skill/i-have-adhd` |

**Closing Invariant: Use native Node.js document tools exclusively, enforce pure light mode with dynamic paths, and verify `docs_ai_detector` before Kage handoff.**
