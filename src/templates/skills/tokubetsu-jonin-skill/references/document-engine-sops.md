---
name: tokubetsu-jonin-skill/document-engine-sops
description: Detailed per-format SOPs (DOCX, PDF, XLSX, PPTX, SVG/Mermaid, Animated WebP) and theme/cover specs for Tokubetsu-Jonin.
---

# Tokubetsu-Jonin: Document Engine Per-Format SOPs

## 10 Canonical 4-Color Gradient Themes & 4 Cover Models (`src/workflow/tokubetsu-scribe/document_cover.ts`)
Themes: `theme_01`..`theme_10` (aliases: `ocean_teal` -> `theme_01`, `cyber_indigo` -> `theme_03`, `amber_coral` -> `theme_06`, `nordic_crimson` -> `theme_08`). Strict light mode only (`#FFFFFF` / `#FAFBFD` / `#F8FAFC`, slate text `#1E293B` / `#334155` / `#64748B`; never `#000000` or dark blocks).

## SOP 1-5: Prose, DOCX & PPTX
- **Plain Technical Writing**: Vary sentence length, use concrete facts and direct active voice, eliminate robotic transitions; verify `NO_PATTERN_FLAGS` and `< 3.0%` `flagged_paragraph_ratio` via `konoha.docs_ai_detector` (local rule-based heuristic only; does not determine authorship or call ZeroGPT).
- **DOCX (`document_create`, `format: "docx"`)**: Native Node.js `docx` library; light cover page, structured headings, styled tables, running headers/footers.
- **PPTX (`presentation_create`)**: Native PresentationML writer; 16:9 widescreen, pure light canvas, 1-2 key ideas per slide, visual cards/metrics.

## SOP 6: XLSX (`spreadsheet_create`, native SpreadsheetML writer)
1. Executive KPI summary cards on rows 1-3.
2. Slate table headers (`#1E293B` white bold), freeze panes, and AutoFilter.
3. UPPERCASE Excel formulas ONLY (`SUM`, `AVERAGE`, `COUNTIF`, `XLOOKUP`).
4. Formatted numbers (`$#,##0`, `0.0%`, `#,##0`), zebra rows (`#FFFFFF` / `#F8FAFC`), `showGridLines = true`, auto-fit widths (+4 padding).

## SOP 7: PDF (`document_create`, `format: "pdf"`)
1. Playwright + HTML/CSS (`doc_engine_pdf.ts`) with offline interception (`setupOfflineInterception`).
2. A4 portrait (`210mm x 297mm` / `794px x 1123px`), contained cover panel (`top: 700px; left: 60px; width: 674px`), `.content-page` padding `20mm 20mm 18mm 20mm`, gradient bar, `Page X of Y` footer.
3. Fonts: `Inter` (body) and `JetBrains Mono` (code); sanitized metadata.

## SOP 8-9: SVG, Mermaid & Animated WebP (`diagram_create`, `diagram_export`, `animation_export`)
1. **SVG / Mermaid**: Semantic `<svg>` with explicit `viewBox`; Markdown Mermaid uses `theme: base`, `darkMode: false`, and 4-color gradient-wash classes (`blueShape`, `orangeShape`, `greenShape`, `redShape`).
2. **Animated WebP**: Playwright frame capture (`fps: 15`, `duration_sec: 3`) + FFmpeg `libwebp_anim` (`-lossless 0 -compression_level 6 -q:v 90 -preset drawing -loop 0`). Must pass `validateAnimatedWebP` (RIFF/WEBP/VP8X/ANIM/ANMF binary validation).
