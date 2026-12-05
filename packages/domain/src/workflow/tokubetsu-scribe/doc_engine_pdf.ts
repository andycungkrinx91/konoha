import * as fs from 'node:fs';
import * as chromiumUtils from './chromium_utils';
import {
  formatFooterText,
  resolveDocumentDesignTokens,
  type DocumentDesignTokens,
  type SelectedGradientTheme
} from './design_tokens';
import {
  renderCoverArtworkHtml,
  renderHtmlGradientBar
} from './document_cover';

const { escapeHtml } = chromiumUtils;

export interface PdfSectionInput {
  title: string;
  paragraphs?: string[];
  callout?: { title?: string; text?: string };
  table?: { headers: string[]; rows: unknown[][] };
  code?: { language?: string; snippet?: string };
}

export interface PdfBuildContext {
  outputPath: string;
  title: string;
  subtitle: string;
  author: string;
  classification: string;
  dateStr: string;
  compliance: string;
  sections: PdfSectionInput[];
  theme: SelectedGradientTheme;
  coverModel?: string;
  designTokens?: DocumentDesignTokens;
  includeCover: boolean;
}

export interface PdfBuildOptions {
  cover_model?: string;
  [key: string]: unknown;
}

export interface PdfResult {
  success: boolean;
  file_path: string;
  format: 'pdf';
  pages_count: number;
  bytes: number;
}

interface PdfPlaywrightPage extends chromiumUtils.PlaywrightPageLike {
  setContent: (html: string, opts?: { waitUntil?: string }) => Promise<void>;
  pdf: (opts: { format: string; printBackground: boolean }) => Promise<Buffer>;
}

interface PdfPlaywrightBrowser {
  newPage: (opts: { viewport: { width: number; height: number }; deviceScaleFactor: number }) => Promise<PdfPlaywrightPage>;
  close: () => Promise<void>;
}

function _renderPdfSectionHtml(
  sec: PdfSectionInput,
  sIdx: number,
  title: string,
  totalPages: number,
  includeCover: boolean,
  theme: SelectedGradientTheme,
  tokens: DocumentDesignTokens
): string {
  const pageNum = includeCover ? sIdx + 2 : sIdx + 1;
  let html = `
    <div class="content-page page">
      <div class="page-running-head">
        <span>${escapeHtml(title)}</span>
        <span>SECTION 0${sIdx + 1}</span>
      </div>
      ${renderHtmlGradientBar(theme.colors, 3)}

      <h2 class="section-h2">${escapeHtml(sec.title)}</h2>
    `;

  if (sec.paragraphs) {
    for (const p of sec.paragraphs) {
      html += `<p class="body-p">${escapeHtml(p)}</p>`;
    }
  }

  if (sec.callout) {
    html += `
      <div class="callout-card" style="border-left-color: ${theme.colors[0]};">
        <div class="callout-title" style="color: ${theme.colors[0]};">${escapeHtml(sec.callout.title || 'ARCHITECTURAL DIRECTIVE')}</div>
        <div class="callout-text">${escapeHtml(sec.callout.text)}</div>
      </div>`;
  }

  if (sec.table && sec.table.headers && sec.table.rows) {
    html += `<table class="exec-table"><thead><tr>`;
    for (const h of sec.table.headers) html += `<th>${escapeHtml(h)}</th>`;
    html += `</tr></thead><tbody>`;
    for (const row of sec.table.rows) {
      html += `<tr>`;
      for (const cell of row) html += `<td>${escapeHtml(cell)}</td>`;
      html += `</tr>`;
    }
    html += `</tbody></table>`;
  }

  if (sec.code && sec.code.snippet) {
    html += `
      <div class="code-wrapper">
        <div class="code-lang">${escapeHtml((sec.code.language || 'YAML').toUpperCase())} CONFIGURATION</div>
        <pre><code>${sec.code.snippet.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></pre>
      </div>`;
  }

  html += `
      <div style="flex-grow: 1;"></div>
      ${renderHtmlGradientBar(theme.colors, 3)}
      <div class="page-running-foot">
        <span>${escapeHtml(formatFooterText(tokens.footerText))}</span>
        <span>Page ${pageNum} of ${totalPages}</span>
      </div>
    </div>`;
  return html;
}

function _renderPdfStyles(theme: SelectedGradientTheme, tokens: DocumentDesignTokens): string {
  return `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #FFFFFF;
    font-family: ${tokens.fonts.cssBody};
    color: #1E293B;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page {
    width: 210mm;
    height: 297mm;
    page-break-after: always;
    overflow: hidden;
    position: relative;
    background: #FAFBFD;
  }
  .page:last-child { page-break-after: avoid; }
  .content-page {
    padding: ${tokens.marginsMm.top}mm ${tokens.marginsMm.right}mm ${tokens.marginsMm.bottom}mm ${tokens.marginsMm.left}mm;
    display: flex;
    flex-direction: column;
    background: #FFFFFF;
  }
  .cover-page {
    position: relative;
    width: 210mm;
    height: 297mm;
    background: #FAFBFD;
    overflow: hidden;
  }
  .diamond-canvas {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
  .content-panel {
    position: absolute;
    top: 700px;
    left: 60px;
    width: 674px;
    z-index: 10;
  }
  .chip {
    display: inline-block;
    padding: 5px 12px;
    background: ${theme.colors[0]};
    color: #FFFFFF;
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    border-radius: 4px;
    margin-bottom: 14px;
  }
  .cover-title {
    font-family: ${tokens.fonts.cssDisplay};
    font-size: 32px;
    font-weight: 900;
    line-height: 1.12;
    letter-spacing: -0.02em;
    color: #0F172A;
    text-transform: uppercase;
    margin-bottom: 12px;
  }
  .cover-title-line2 {
    color: ${theme.colors[0]};
    display: block;
    font-size: 26px;
    margin-top: 4px;
  }
  .cover-subtitle {
    font-size: 14.5px;
    line-height: 1.45;
    color: #475569;
    font-weight: 400;
    margin-bottom: 18px;
    max-width: 95%;
  }
  .grad-bar {
    display: flex;
    width: 260px;
    height: 4px;
    border-radius: 3px;
    overflow: hidden;
    margin-bottom: 20px;
  }
  .grad-seg { flex: 1; height: 100%; }
  .meta-card {
    background: rgba(255, 255, 255, 0.96);
    backdrop-filter: blur(8px);
    border: 1px solid #E2E8F0;
    border-left: 4px solid ${theme.colors[0]};
    border-radius: 8px;
    padding: 14px 20px;
    box-shadow: 0 10px 25px -5px rgba(15, 23, 42, 0.05);
  }
  .meta-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px 20px;
  }
  .meta-item { display: flex; flex-direction: column; }
  .meta-label {
    font-size: 9.5px;
    font-weight: 700;
    color: #64748B;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    margin-bottom: 2px;
  }
  .meta-value {
    font-size: 11.5px;
    font-weight: 600;
    color: #1E293B;
  }
  .bottom-strap {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 100%;
    height: 8px;
    display: flex;
  }
  .page-running-head {
    display: flex;
    justify-content: space-between;
    font-size: 8pt;
    font-weight: 600;
    color: #94A3B8;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    margin-bottom: 2px;
  }
  .page-running-foot {
    display: flex;
    justify-content: space-between;
    font-size: 8pt;
    color: #94A3B8;
    padding-top: 4px;
  }
  .section-h2 {
    font-family: ${tokens.fonts.cssDisplay};
    font-size: ${tokens.headingScale.h2Pt}pt;
    font-weight: 700;
    color: #0F172A;
    margin: 14px 0 14px 0;
    letter-spacing: -0.01em;
  }
  .body-p {
    font-size: ${tokens.headingScale.bodyPt}pt;
    line-height: ${tokens.headingScale.lineHeight};
    color: #334155;
    margin: 0 0 11px 0;
    text-align: justify;
  }
  .callout-card {
    background: #F8FAFC;
    border-left: 4px solid #4F46E5;
    border-radius: 6px;
    padding: 12px 16px;
    margin: 12px 0;
  }
  .callout-title {
    font-size: 8.5pt;
    font-weight: 700;
    letter-spacing: 0.04em;
    margin-bottom: 4px;
  }
  .callout-text {
    font-size: 9pt;
    color: #334155;
    line-height: 1.45;
  }
  .exec-table {
    width: 100%;
    border-collapse: collapse;
    margin: 12px 0;
    font-size: 8.5pt;
  }
  .exec-table th {
    background: #F1F5F9;
    color: #1E293B;
    font-weight: 700;
    text-align: left;
    padding: 8px 10px;
    border: 1px solid #E2E8F0;
  }
  .exec-table td {
    padding: 7px 10px;
    border: 1px solid #E2E8F0;
    color: #334155;
  }
  .exec-table tr:nth-child(even) td { background: #F8FAFC; }
  .code-wrapper {
    background: #F8FAFC;
    border: 1px solid #E2E8F0;
    border-radius: 6px;
    margin: 12px 0;
    overflow: hidden;
  }
  .code-lang {
    background: #F1F5F9;
    font-size: 7.5pt;
    font-weight: 700;
    color: #64748B;
    padding: 4px 10px;
    letter-spacing: 0.05em;
    border-bottom: 1px solid #E2E8F0;
  }
  pre {
    margin: 0;
    padding: 10px 12px;
    font-family: ${tokens.fonts.cssMono};
    font-size: 8pt;
    line-height: 1.45;
    color: #0F172A;
  }`;
}

function renderPdfHtml(options: PdfBuildOptions, context: PdfBuildContext): { fullHtml: string; totalPages: number } {
  const {
    title, subtitle, author, classification,
    dateStr, compliance, sections, theme, includeCover
  } = context;
  const tokens = context.designTokens || resolveDocumentDesignTokens({
    title,
    theme: theme.key,
    classification,
    coverModel: options.cover_model || context.coverModel
  });
  const totalPages = includeCover ? sections.length + 1 : Math.max(1, sections.length);

  let pagesHtml = '';

  if (includeCover) {
    const coverHtmlInner = renderCoverArtworkHtml(theme, {
      title, subtitle, author, classification: tokens.classification, date: dateStr, compliance,
      theme: theme.key,
      cover_model: tokens.coverModel
    }, false);

    const styleMatch = coverHtmlInner.match(/<style>([\s\S]*?)<\/style>/i);
    const coverStyles = styleMatch ? styleMatch[1] : '';
    const match = coverHtmlInner.match(/<body>([\s\S]*?)<\/body>/i);
    const coverContent = match ? match[1] : coverHtmlInner;

    pagesHtml += `<div class="cover-page page">${coverStyles ? `<style>${coverStyles}</style>` : ''}${coverContent}</div>`;
  }

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    pagesHtml += _renderPdfSectionHtml(sections[sIdx], sIdx, title, totalPages, includeCover, theme, tokens);
  }

  const fullHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>${_renderPdfStyles(theme, tokens)}
</style>
</head>
<body>
  ${pagesHtml}
</body>
</html>`;

  return { fullHtml, totalPages };
}

async function createPdfDocument(options: PdfBuildOptions, context: PdfBuildContext): Promise<PdfResult> {
  const { outputPath } = context;
  const { fullHtml, totalPages } = renderPdfHtml(options, context);

  const browser = (await chromiumUtils.launchChromium()) as PdfPlaywrightBrowser;

  const page = await browser.newPage({
    viewport: { width: 794, height: 1123 },
    deviceScaleFactor: 1
  });
  await chromiumUtils.setupOfflineInterception(page);

  await page.setContent(fullHtml, { waitUntil: 'networkidle' });
  const pdfBuffer = await page.pdf({
    format: 'A4',
    printBackground: true
  });

  await browser.close();
  fs.writeFileSync(outputPath, pdfBuffer);

  return {
    success: true,
    file_path: outputPath,
    format: 'pdf',
    pages_count: totalPages,
    bytes: pdfBuffer.length
  };
}

export { createPdfDocument, renderPdfHtml };
