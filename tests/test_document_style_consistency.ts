'use strict';

require('./helpers/isolate_db.ts');
process.env.KONOHA_DISPATCH_AGENT = 'tokubetsu-jonin';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const { probeChromiumAvailability } = require('./helpers/playwright_preflight.ts');

/**
 * Reads all text XML entries from a ZIP container (.docx / .pptx) using the Central Directory.
 */
function readZipXmlEntries(filePath: string): Record<string, string> {
  const buf = fs.readFileSync(filePath);
  const eocdSig = 0x06054b50;
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === eocdSig) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, `ZIP EOCD not found in ${filePath}`);

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries: Record<string, string> = {};

  for (let idx = 0; idx < totalEntries; idx++) {
    assert.strictEqual(buf.readUInt32LE(cdOffset), 0x02014b50, 'Invalid ZIP central directory signature');
    const method = buf.readUInt16LE(cdOffset + 10);
    const compressedSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.toString('utf8', cdOffset + 46, cdOffset + 46 + nameLen);
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (!name.endsWith('.xml')) continue;
    assert.strictEqual(buf.readUInt32LE(localHeaderOffset), 0x04034b50, `Invalid local header for ${name}`);
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compressedSize);
    const decoded = method === 0 ? rawSlice : zlib.inflateRawSync(rawSlice);
    entries[name] = decoded.toString('utf8');
  }

  return entries;
}

async function runTests(): Promise<void> {
  console.log('\nTesting cross-engine document design tokens & style consistency...\n');
  const domain = require('@konoha/domain');
  const designTokens = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'design_tokens'));
  const docCover = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'document_cover'));
  const docEngine = require(path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe', 'document_engine'));

  const title = 'Zero-Trust Control Plane Architecture';
  const classification = 'CONFIDENTIAL — INTERNAL AUDIT';

  // Deterministic selection from title when theme and cover_model are unspecified
  const firstTokens = designTokens.resolveDocumentDesignTokens({ title, classification });
  const secondTokens = designTokens.resolveDocumentDesignTokens({ title, classification });
  assert.deepStrictEqual(firstTokens, secondTokens, 'Design tokens must be strictly deterministic per title');
  assert.strictEqual(firstTokens.footerText, classification);
  assert.strictEqual(firstTokens.marginsMm.top, 20);
  assert.strictEqual(firstTokens.marginsTwips.top, 1134);
  assert.strictEqual(firstTokens.fonts.body, 'Inter');
  assert.strictEqual(firstTokens.fonts.display, 'Inter');
  assert.strictEqual(firstTokens.fonts.mono, 'JetBrains Mono');

  assert.strictEqual(docCover.selectCoverModel(undefined, title), firstTokens.coverModel);
  assert.strictEqual(docCover.selectGradientTheme(undefined, title).key, firstTokens.theme.key);

  const distinctThemes = new Set<string>();
  const distinctCovers = new Set<string>();
  for (let i = 0; i < 20; i++) {
    distinctThemes.add(docCover.selectGradientTheme(undefined, `Architecture Spec ${i}`).key);
    distinctCovers.add(docCover.selectCoverModel(undefined, `Architecture Spec ${i}`));
  }
  assert.ok(distinctThemes.size >= 3, 'Title hashing must distribute across multiple themes');
  assert.ok(distinctCovers.size >= 3, 'Title hashing must distribute across multiple cover models');

  // Cover HTML determinism for identical titles
  const coverA = docCover.renderCoverArtworkHtml(firstTokens.theme, { title, classification }, false);
  const coverB = docCover.renderCoverArtworkHtml(secondTokens.theme, { title, classification }, false);
  assert.strictEqual(coverA, coverB, 'Cover HTML for identical title must be byte-for-byte deterministic');
  assert.ok(coverA.includes(firstTokens.fonts.body), 'Cover HTML must use design token body font');

  // Cover HTML XSS escaping across all caller-supplied fields
  const xssCover = docCover.renderCoverArtworkHtml(firstTokens.theme, {
    title: '<script>alert(1)</script> Zero Trust Control Plane Specification',
    subtitle: '<style>body{display:none}</style>Sub',
    author: '<img src=x onerror=alert(2)>Alice',
    classification: '<script>steal()</script>INTERNAL',
    date: '2026-12-03<script>bad()</script>',
    compliance: '<style>.x{}</style>Verified'
  }, false);
  assert.ok(!xssCover.includes('<script>'), 'Hostile <script> tags must be HTML-escaped in cover HTML');
  assert.ok(!xssCover.includes('<style>body{display:none}</style>'), 'Hostile <style> tags must be HTML-escaped in subtitle');
  assert.ok(!xssCover.includes('<style>.x{}</style>'), 'Hostile <style> tags must be HTML-escaped in compliance');
  assert.ok(!xssCover.includes('<img src=x'), 'Hostile <img> tags must be HTML-escaped in author');
  assert.ok(xssCover.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'Escaped title content must remain visible');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-style-consistency-'));
  try {
    const sections = [
      {
        title: 'Control Plane Boundaries',
        level: 1,
        paragraphs: ['All control-plane API calls require mutual TLS identity verification.'],
        callout: { title: 'SECURITY INVARIANT', text: 'Never bypass gate validation.' },
        table: { headers: ['Plane', 'Boundary'], rows: [['Control', 'mTLS']] },
        code: { language: 'yaml', snippet: 'mtls: strict' }
      }
    ];

    // DOCX verification via real generated ZIP XML
    const docxPath = path.join(tmpDir, 'spec.docx');
    const docxRes = await docEngine.documentCreate({
      format: 'docx',
      output_path: docxPath,
      title,
      classification,
      cover: false,
      sections
    });
    assert.strictEqual(docxRes.success, true);
    const docxXml = readZipXmlEntries(docxPath);
    const authoredDocxXml = Object.entries(docxXml)
      .filter(([name]) => !name.startsWith('word/theme/'))
      .map(([, xml]) => xml)
      .join('\n');
    assert.ok(docxXml['word/document.xml'].includes('w:top="1134"'), 'DOCX margins must match 20mm (1134 twips)');
    assert.ok(docxXml['word/document.xml'].includes(firstTokens.fonts.body), 'DOCX body text must use unified Inter font');
    assert.ok(docxXml['word/document.xml'].includes(firstTokens.fonts.mono), 'DOCX code snippet must use JetBrains Mono');
    assert.ok(!authoredDocxXml.includes('Calibri'), 'DOCX content/styles/headers/footers must not hardcode legacy Calibri font');
    assert.ok(!authoredDocxXml.includes('Georgia'), 'DOCX content/styles/headers/footers must not hardcode legacy Georgia font');
    assert.ok(authoredDocxXml.includes(classification), 'DOCX footer must honor caller classification');
    assert.ok(docxXml['word/styles.xml'].includes('Heading1'), 'DOCX styles must register Heading1 token scale');

    // PPTX verification via real generated ZIP XML
    const pptxPath = path.join(tmpDir, 'deck.pptx');
    const pptxRes = await docEngine.presentationCreate({
      output_path: pptxPath,
      title,
      classification,
      slides: [
        {
          layout: 'cards',
          category: 'SECURITY',
          title: 'Identity Posture',
          cards: [{ tag: 'ZERO TRUST', title: 'mTLS Coverage', metric: '100%', body: 'Verified across ingress.' }]
        },
        {
          layout: 'columns',
          category: 'BOUNDARIES',
          title: 'Network Policy',
          columns: [
            { title: 'Allowed', bullets: ['Signed service tokens'] },
            { title: 'Denied', bullets: ['Unauthenticated east-west traffic'] }
          ]
        },
        {
          layout: 'checklist',
          category: 'SIGN-OFF',
          title: 'Verification Gates',
          checklist: { left_items: ['Check A'], right_items: ['Check B'], signoff: 'Approved' }
        }
      ]
    });
    assert.strictEqual(pptxRes.success, true);
    const pptxXml = readZipXmlEntries(pptxPath);
    const allSlidesXml = Object.entries(pptxXml)
      .filter(([name]) => name.startsWith('ppt/slides/slide'))
      .map(([, xml]) => xml)
      .join('\n');
    assert.ok(allSlidesXml.includes(firstTokens.fonts.body), 'PPTX slides must use unified Inter font');
    assert.ok(!allSlidesXml.includes('typeface="Arial"'), 'PPTX slides must not hardcode legacy Arial font');
    assert.ok(allSlidesXml.includes(classification), 'PPTX slide footer must include caller classification');
    assert.ok(!allSlidesXml.includes('Classification: Production Verified'), 'PPTX footer must not hardcode Production Verified');
    assert.ok(allSlidesXml.includes(firstTokens.theme.colors[0].replace('#', '')), 'PPTX must share deterministic title theme color');

    // PDF HTML verification
    const pdfHtmlRes = domain.workflowDocPdf.renderPdfHtml(
      { cover_model: firstTokens.coverModel },
      {
        outputPath: path.join(tmpDir, 'spec.pdf'),
        title,
        subtitle: 'Unified Spec',
        author: 'Architecture Team',
        classification,
        dateStr: '2026-12-03',
        compliance: 'Verified',
        sections,
        theme: firstTokens.theme,
        designTokens: firstTokens,
        includeCover: true
      }
    );
    assert.ok(pdfHtmlRes.fullHtml.includes('padding: 20mm 20mm 20mm 20mm'), 'PDF margins must match unified 20mm tokens');
    assert.ok(pdfHtmlRes.fullHtml.includes(firstTokens.fonts.cssBody), 'PDF CSS must use unified font stack');
    assert.ok(pdfHtmlRes.fullHtml.includes(`font-size: ${firstTokens.headingScale.h2Pt}pt`), 'PDF heading scale must match token h2Pt');
    assert.ok(pdfHtmlRes.fullHtml.includes(classification), 'PDF footer must include caller classification');

    // Optional real Chromium PDF + cover verification when browser is present
    const chromeProbe = probeChromiumAvailability();
    if (chromeProbe.available) {
      const realPdfPath = path.join(tmpDir, 'real_spec.pdf');
      const realPdfRes = await docEngine.documentCreate({
        format: 'pdf',
        output_path: realPdfPath,
        title,
        classification,
        cover: true,
        sections
      });
      assert.strictEqual(realPdfRes.success, true);
      assert.ok(fs.existsSync(realPdfPath) && fs.statSync(realPdfPath).size > 4000);
    }

    console.log('  ok   PDF, DOCX, PPTX, and cover tokens match deterministically');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
