/**
 * Document Cover & Gradient Theme Engine
 * Produces geometric diamond cascade covers and 4-color gradient rules
 * across DOCX, PDF, and PPTX formats.
 */

import * as chromiumUtils from './chromium_utils';
import {
  GRADIENT_THEMES,
  COVER_MODELS,
  DOCUMENT_FONTS,
  selectCoverModel,
  selectGradientTheme,
  resolveDocumentDesignTokens,
  type GradientTheme,
  type SelectedGradientTheme,
  type DocumentFontTokens
} from './design_tokens';
import {
  buildGeometricPolyhedraSvg,
  buildWaveRibbonSvg,
  makeIsoBlock,
  buildIsometricMonolithSvg,
  buildOrbitalRingsSvg,
  buildGenerativeCoverArtSvg
} from './document_cover_svg';
import {
  renderDocxGradientTable,
  buildChipTable,
  buildMetaCell,
  buildMetadataTable,
  renderDocxNativeCover
} from './document_cover_docx';

export type { GradientTheme, SelectedGradientTheme };

export interface CoverRenderOptions {
  cover_model?: string;
  theme?: string;
  title?: string;
  subtitle?: string;
  author?: string;
  classification?: string;
  date?: string;
  compliance?: string;
}

interface PlaywrightCoverPage extends chromiumUtils.PlaywrightPageLike {
  setContent: (html: string, opts?: { waitUntil?: string }) => Promise<void>;
  screenshot: (opts: { type: 'png' }) => Promise<Buffer>;
  close: () => Promise<void>;
}

interface PlaywrightCoverBrowser {
  newPage: (opts: { viewport: { width: number; height: number }; deviceScaleFactor: number }) => Promise<PlaywrightCoverPage>;
  close: () => Promise<void>;
}

function renderCoverHtmlShell(width: number, height: number, extraStyles: string, bodyContent: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: #FAFBFD;
    position: relative;
  }
${extraStyles}
</style>
</head>
<body>
${bodyContent}
</body>
</html>`;
}

function renderCoverBackgroundArtworkHtml(
  theme: GradientTheme,
  isWidescreen = false,
  options: CoverRenderOptions = {}
): string {
  const [c1, c2, c3, c4] = theme.colors;
  const width = isWidescreen ? 1920 : 794;
  const height = isWidescreen ? 1080 : 1123;

  const extraStyles = `  .diamond-canvas { position: absolute; top: 0; left: 0; width: 100%; height: 100%; }
  .bottom-strap { position: absolute; bottom: 0; left: 0; width: 100%; height: 8px; display: flex; }
  .grad-seg { flex: 1; height: 100%; }`;

  const coverModel = selectCoverModel(options.cover_model, options.title);
  const bodyContent = `<svg class="diamond-canvas" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  ${buildGenerativeCoverArtSvg(theme.colors, width, height, { isWidescreen, modelType: coverModel })}
</svg>
<div class="bottom-strap">
  <div class="grad-seg" style="background: ${c1};"></div>
  <div class="grad-seg" style="background: ${c2};"></div>
  <div class="grad-seg" style="background: ${c3};"></div>
  <div class="grad-seg" style="background: ${c4};"></div>
</div>`;

  return renderCoverHtmlShell(width, height, extraStyles, bodyContent);
}

function splitTitleLines(title: string): { line1: string; line2: string } {
  if (title.includes(':')) {
    const parts = title.split(':');
    return { line1: parts[0].trim(), line2: parts.slice(1).join(':').trim() };
  }
  if (title.includes('—')) {
    const parts = title.split('—');
    return { line1: parts[0].trim(), line2: parts.slice(1).join('—').trim() };
  }
  if (title.length > 20) {
    const words = title.split(' ');
    const mid = Math.ceil(words.length / 2);
    return { line1: words.slice(0, mid).join(' '), line2: words.slice(mid).join(' ') };
  }
  return { line1: title, line2: '' };
}

interface CoverStyleContext {
  isWidescreen: boolean;
  textTop: string;
  textLeft: string;
  textWidth: string;
  c1: string;
  fonts?: DocumentFontTokens;
}

function buildCoverStyles(context: CoverStyleContext): string {
  const { isWidescreen, textTop, textLeft, textWidth, c1 } = context;
  const fonts = context.fonts || DOCUMENT_FONTS;
  return `
  body {
    font-family: ${fonts.cssBody};
    color: #1E293B;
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
    top: ${textTop};
    left: ${textLeft};
    width: ${textWidth};
    z-index: 10;
  }
  .chip {
    display: inline-block;
    padding: ${isWidescreen ? '6px 16px' : '5px 12px'};
    background: ${c1};
    color: #FFFFFF;
    font-size: ${isWidescreen ? '14px' : '11px'};
    font-weight: 800;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    border-radius: 4px;
    margin-bottom: ${isWidescreen ? '28px' : '18px'};
  }
  .cover-title {
    font-family: ${fonts.cssDisplay};
    font-size: ${isWidescreen ? '38px' : '32px'};
    font-weight: 900;
    line-height: 1.12;
    letter-spacing: -0.02em;
    color: #0F172A;
    text-transform: uppercase;
    margin-bottom: ${isWidescreen ? '14px' : '12px'};
  }
  .cover-title-line2 {
    color: ${c1};
    display: block;
    font-size: ${isWidescreen ? '30px' : '26px'};
    margin-top: 4px;
  }
  .cover-subtitle {
    font-size: ${isWidescreen ? '18px' : '14.5px'};
    line-height: 1.45;
    color: #475569;
    font-weight: 400;
    margin-bottom: ${isWidescreen ? '20px' : '18px'};
    max-width: 95%;
  }
  .grad-bar {
    display: flex;
    width: ${isWidescreen ? '280px' : '260px'};
    height: ${isWidescreen ? '5px' : '4px'};
    border-radius: 3px;
    overflow: hidden;
    margin-bottom: ${isWidescreen ? '22px' : '20px'};
  }
  .grad-seg { flex: 1; height: 100%; }
  .meta-card {
    background: rgba(255, 255, 255, 0.94);
    backdrop-filter: blur(8px);
    border: 1px solid #E2E8F0;
    border-left: 4px solid ${c1};
    border-radius: 8px;
    padding: ${isWidescreen ? '18px 24px' : '14px 20px'};
    box-shadow: 0 10px 25px -5px rgba(15, 23, 42, 0.05);
  }
  .meta-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: ${isWidescreen ? '12px 24px' : '10px 20px'};
  }
  .meta-item { display: flex; flex-direction: column; }
  .meta-label {
    font-size: ${isWidescreen ? '11px' : '9.5px'};
    font-weight: 700;
    color: #64748B;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    margin-bottom: 2px;
  }
  .meta-value {
    font-size: ${isWidescreen ? '13.5px' : '11px'};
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
  }`;
}

function renderCoverArtworkHtml(
  theme: GradientTheme,
  options: CoverRenderOptions = {},
  isWidescreen = false
): string {
  const [c1, c2, c3, c4] = theme.colors;
  const tokens = resolveDocumentDesignTokens({
    title: options.title,
    theme: options.theme,
    classification: options.classification,
    coverModel: options.cover_model
  });
  const title = tokens.title;
  const subtitle = options.subtitle || 'Operational Standards & Automated Engineering Architecture';
  const author = options.author || 'Andy Setiyawan | Principal Infrastructure Architect';
  const classification = tokens.classification;
  const dateStr = options.date || new Date().toISOString().split('T')[0];
  const compliance = options.compliance || 'Production Verified — Zero AI Artifacts';

  const width = isWidescreen ? 1920 : 794;
  const height = isWidescreen ? 1080 : 1123;
  const { line1: titleLine1, line2: titleLine2 } = splitTitleLines(title);
  const safeTitle1 = chromiumUtils.escapeHtml(titleLine1);
  const safeTitle2 = titleLine2 ? chromiumUtils.escapeHtml(titleLine2) : '';
  const safeSubtitle = chromiumUtils.escapeHtml(subtitle);
  const safeAuthor = chromiumUtils.escapeHtml(author);
  const safeClassification = chromiumUtils.escapeHtml(classification);
  const safeDate = chromiumUtils.escapeHtml(dateStr);
  const safeCompliance = chromiumUtils.escapeHtml(compliance);

  const textLeft = isWidescreen ? '780px' : '60px';
  const textTop = isWidescreen ? '540px' : '700px';
  const textWidth = isWidescreen ? '1060px' : '674px';
  const extraStyles = buildCoverStyles({ isWidescreen, textTop, textLeft, textWidth, c1, fonts: tokens.fonts });

  const bodyContent = `
<svg class="diamond-canvas" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  ${buildGenerativeCoverArtSvg(theme.colors, width, height, { isWidescreen, modelType: tokens.coverModel })}
</svg>

<div class="content-panel">
  <div class="chip">PRODUCTION TECHNICAL STANDARD</div>
  <h1 class="cover-title">
    ${safeTitle1}
    ${safeTitle2 ? `<span class="cover-title-line2">${safeTitle2}</span>` : ''}
  </h1>
  <div class="cover-subtitle">${safeSubtitle}</div>

  <div class="grad-bar">
    <div class="grad-seg" style="background: ${c1};"></div>
    <div class="grad-seg" style="background: ${c2};"></div>
    <div class="grad-seg" style="background: ${c3};"></div>
    <div class="grad-seg" style="background: ${c4};"></div>
  </div>

  <div class="meta-card">
    <div class="meta-grid">
      <div class="meta-item">
        <span class="meta-label">Author</span>
        <span class="meta-value">${safeAuthor}</span>
      </div>
      <div class="meta-item">
        <span class="meta-label">Classification</span>
        <span class="meta-value">${safeClassification}</span>
      </div>
      <div class="meta-item">
        <span class="meta-label">Date</span>
        <span class="meta-value">${safeDate}</span>
      </div>
      <div class="meta-item">
        <span class="meta-label">Status</span>
        <span class="meta-value">${safeCompliance}</span>
      </div>
    </div>
  </div>
</div>

<div class="bottom-strap">
  <div class="grad-seg" style="background: ${c1};"></div>
  <div class="grad-seg" style="background: ${c2};"></div>
  <div class="grad-seg" style="background: ${c3};"></div>
  <div class="grad-seg" style="background: ${c4};"></div>
</div>`;

  return renderCoverHtmlShell(width, height, extraStyles, bodyContent);
}

async function _renderHtmlToCoverPng(html: string, width: number, height: number): Promise<Buffer> {
  const browser = (await chromiumUtils.launchChromium()) as PlaywrightCoverBrowser;
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await chromiumUtils.setupOfflineInterception(page);
  await page.setContent(html, { waitUntil: 'load' });
  const buffer = await page.screenshot({ type: 'png' });
  await page.close();
  await browser.close();
  return buffer;
}

async function renderCoverBackgroundArtworkPng(
  theme: GradientTheme,
  isWidescreen = false,
  options: CoverRenderOptions = {}
): Promise<Buffer> {
  const width = isWidescreen ? 1920 : 794;
  const height = isWidescreen ? 1080 : 1123;
  const html = renderCoverBackgroundArtworkHtml(theme, isWidescreen, options);
  return _renderHtmlToCoverPng(html, width, height);
}

async function renderCoverArtworkPng(
  theme: GradientTheme,
  options: CoverRenderOptions = {},
  isWidescreen = false
): Promise<Buffer> {
  const width = isWidescreen ? 1920 : 794;
  const height = isWidescreen ? 1080 : 1123;
  const html = renderCoverArtworkHtml(theme, options, isWidescreen);
  return _renderHtmlToCoverPng(html, width, height);
}

function renderHtmlGradientBar(colors: readonly string[], heightPx = 4): string {
  return `<div class="grad-rule-bar" style="display:flex;width:100%;height:${heightPx}px;overflow:hidden;border-radius:2px;margin:4px 0 8px 0;">
    <div style="flex:1;height:100%;background:${colors[0]};"></div>
    <div style="flex:1;height:100%;background:${colors[1]};"></div>
    <div style="flex:1;height:100%;background:${colors[2]};"></div>
    <div style="flex:1;height:100%;background:${colors[3]};"></div>
  </div>`;
}

export {
  GRADIENT_THEMES,
  COVER_MODELS,
  selectCoverModel,
  selectGradientTheme,
  buildGeometricPolyhedraSvg,
  buildWaveRibbonSvg,
  makeIsoBlock,
  buildIsometricMonolithSvg,
  buildOrbitalRingsSvg,
  buildGenerativeCoverArtSvg,
  renderCoverBackgroundArtworkHtml,
  renderCoverBackgroundArtworkPng,
  renderCoverArtworkHtml,
  renderCoverArtworkPng,
  renderDocxGradientTable,
  buildChipTable,
  buildMetaCell,
  buildMetadataTable,
  renderDocxNativeCover,
  renderHtmlGradientBar
};
