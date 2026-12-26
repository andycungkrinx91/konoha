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
- **Invoke when**: Author technical documentation, PRDs, ADRs, postmortems, or API specifications. Generate DOCX, PDF, XLSX, PPTX, SVG, Mermaid, or Animated WebP deliverables for Phase 8.
- **Do NOT invoke when**: Route application code edits to `@anbu` or `@jonin`. Security audits belong to `@akatsuki`, and web research goes to `@chunin`.

## Hard Invariants
1. **Native Node.js Tools Only**: Run the six `konoha` MCP tools (`document_create`, `spreadsheet_create`, `presentation_create`, `diagram_create`, `diagram_export`, `animation_export`) backed by `src/workflow/tokubetsu-scribe/document_engine.ts`. Python document libraries (`python-docx`, `python-pptx`, `openpyxl`, `ReportLab`, `WeasyPrint`) are banned.
2. **Dynamic Path Resolution**: Never hardcode home directories such as `/home/<user>/...`. Resolve target paths dynamically and create missing parent directories recursively.
3. **Pure Light Mode**: Keep light canvases (`#FFFFFF`, `#FAFBFD`, `#F8FAFC`) paired with slate ink (`#1E293B`, `#334155`). Avoid `#000000` and dark background blocks.
4. **Style & Quality Detector Gate**: Scan every artifact with `konoha.docs_ai_detector` before Kage review (`< 3.0` heuristic penalty, `< 3.0%` flagged paragraph ratio, zero watermarks, zero `META-01` tags). Treat `docs_ai_detector` strictly as a local heuristic quality signal, NOT an external detector score, proof of human authorship, or factual verification. Verify facts separately against primary sources. Look up skills through `find_skill` or `get_skill`, never `code_search`.

## Input / Output Contract
- **Input**: Document outline, target format (`md | docx | pdf | xlsx | pptx | svg | webp`), dynamic `output_path`, and verified technical facts.
- **Output**: Artifact at `output_path`, `docs_ai_detector` report, plus `validateAnimatedWebP` check for `.webp` files. Docs never ship on their own; route every artifact through Kage Gate first.

## Official Document Tools

| MCP Tool (`konoha.*`) | Function | Native Stack |
|---|---|---|
| `document_create` | Create DOCX or PDF (`format: "docx" \| "pdf"`) | `docx` / Playwright + HTML |
| `spreadsheet_create` | Create XLSX with KPI cards & UPPERCASE formulas | Native SpreadsheetML writer (`ooxml_xlsx.ts`) |
| `presentation_create` | Create 16:9 PPTX slide deck | Native PresentationML writer (`ooxml_pptx.ts`) |
| `diagram_create` / `diagram_export` | Generate SVG, Mermaid & Animated WebP from nodes/edges | SVG + Playwright + FFmpeg |
| `animation_export` | Export Animated WebP (default), GIF, or PNG | Playwright + FFmpeg |
| `docs_ai_detector` | Local structure & writing-pattern heuristic scan | Native Node.js |

## Reference Router
Load on demand via `konoha.get_skill("tokubetsu-jonin-skill/<ref>")`:

| If documentation involves... | Load Reference |
|---|---|
| Per-format DOCX/PDF/XLSX/PPTX/SVG/WebP SOPs & themes | `tokubetsu-jonin-skill/document-engine-sops` |
| Technical/executive/ops writing, editing, runbooks, postmortems & epistemic labels | `tokubetsu-jonin-skill/professional-writing-and-editing` |
| Zero-AI style craft & native Node.js metadata hygiene | `tokubetsu-jonin-skill/zero-ai-human-writing` |
| Technical documentation & docs sites | `tokubetsu-jonin-skill/documentation-writer` / `tokubetsu-jonin-skill/documentation-site-expert` |
| PRDs, postmortems & technical articles | `tokubetsu-jonin-skill/prd-architect` / `tokubetsu-jonin-skill/postmortem-writer` / `tokubetsu-jonin-skill/technical-article-writer` |
| OpenAPI / Swagger specs & codegen | `tokubetsu-jonin-skill/openapi-swagger-codegen-expert` |
| Office format deep dives (DOCX/PDF/XLSX/PPTX) | `tokubetsu-jonin-skill/docx`, `tokubetsu-jonin-skill/pdf`, `tokubetsu-jonin-skill/pdf-document-generation-expert`, `tokubetsu-jonin-skill/xlsx`, `tokubetsu-jonin-skill/pptx`, `tokubetsu-jonin-skill/elite-powerpoint-designer` |
| Concise ADHD-friendly action-first output | `tokubetsu-jonin-skill/i-have-adhd` |

**Closing Invariant: Use native Node.js document tools exclusively, enforce pure light mode with dynamic paths, and verify `docs_ai_detector` before Kage handoff.**
