import * as fs from 'node:fs';
import { loadHostExternalPackage } from '../../host_bridges.js';
import {
  formatFooterText,
  resolveDocumentDesignTokens,
  type DocumentDesignTokens,
  type SelectedGradientTheme
} from './design_tokens';
import {
  renderCoverBackgroundArtworkPng,
  renderDocxGradientTable,
  renderDocxNativeCover
} from './document_cover';

export interface DocxCallout {
  title?: string;
  text?: string;
}

export interface DocxTable {
  headers: string[];
  rows: unknown[][];
}

export interface DocxCodeBlock {
  snippet?: string;
}

export interface DocxSectionInput {
  title: string;
  level?: number;
  paragraphs?: string[];
  callout?: DocxCallout;
  table?: DocxTable;
  code?: DocxCodeBlock;
}

export interface DocxBuildContext {
  outputPath: string;
  title: string;
  subtitle: string;
  author: string;
  classification: string;
  dateStr: string;
  compliance: string;
  sections: DocxSectionInput[];
  theme: SelectedGradientTheme;
  coverModel?: string;
  designTokens?: DocumentDesignTokens;
  includeCover: boolean;
}

export interface DocxBuildOptions {
  cover_model?: string;
  [key: string]: unknown;
}

export interface DocxResult {
  success: boolean;
  file_path: string;
  format: 'docx';
  sections_count: number;
  bytes: number;
}

type DocxConstructor = new (opts: Record<string, unknown>) => unknown;

interface DocxModuleLike {
  Table: DocxConstructor;
  TableRow: DocxConstructor;
  TableCell: DocxConstructor;
  Paragraph: DocxConstructor;
  TextRun: DocxConstructor;
  Header: DocxConstructor;
  Footer: DocxConstructor;
  ImageRun: DocxConstructor;
  Document: DocxConstructor;
  Packer: { toBuffer: (doc: unknown) => Promise<Buffer> };
  HeadingLevel: Record<string, unknown>;
  WidthType: Record<string, unknown>;
  BorderStyle: Record<string, unknown>;
  ShadingType: Record<string, unknown>;
  HorizontalPositionRelativeFrom: Record<string, unknown>;
  HorizontalPositionAlign: Record<string, unknown>;
  VerticalPositionRelativeFrom: Record<string, unknown>;
  VerticalPositionAlign: Record<string, unknown>;
  TextWrappingType: Record<string, unknown>;
  [key: string]: unknown;
}

interface DocxMeta extends Record<string, unknown> {
  title: string;
  subtitle: string;
  author: string;
  classification: string;
  dateStr: string;
  compliance: string;
  theme: SelectedGradientTheme;
  designTokens: DocumentDesignTokens;
  includeCover: boolean;
  totalPages: number;
}

function getDocx(): DocxModuleLike {
  return loadHostExternalPackage<DocxModuleLike>('docx');
}

function _buildCalloutTable(
  sec: DocxSectionInput,
  docxModule: DocxModuleLike,
  theme: SelectedGradientTheme,
  tokens: DocumentDesignTokens
): unknown[] {
  const { Table, TableRow, TableCell, Paragraph, TextRun, WidthType, BorderStyle, ShadingType } = docxModule;
  const borderLeft = { style: BorderStyle.SINGLE, size: 24, color: theme.colors[0].replace('#', '') };
  const borderNone = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const callout = sec.callout!;
  return [
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      columnWidths: [9000],
      borders: { top: borderNone, bottom: borderNone, left: borderLeft, right: borderNone, insideH: borderNone, insideV: borderNone },
      rows: [
        new TableRow({
          children: [
            new TableCell({
              width: { size: 9000, type: WidthType.DXA },
              shading: { type: ShadingType.CLEAR, fill: 'F8FAFC' },
              margins: { top: 120, bottom: 120, left: 160, right: 160 },
              borders: { top: borderNone, bottom: borderNone, left: borderLeft, right: borderNone },
              children: [
                new Paragraph({
                  children: [new TextRun({ text: (callout.title || 'ARCHITECTURAL DIRECTIVE').toUpperCase(), bold: true, size: 18, color: theme.colors[0].replace('#', ''), font: tokens.fonts.display })],
                  spacing: { after: 60 }
                }),
                new Paragraph({
                  children: [new TextRun({ text: callout.text || '', size: Math.round(tokens.headingScale.bodyPt * 2), color: '334155', font: tokens.fonts.body })]
                })
              ]
            })
          ]
        })
      ]
    }),
    new Paragraph({ text: '', spacing: { after: 140 } })
  ];
}

function _buildExecutiveTable(
  sec: DocxSectionInput,
  docxModule: DocxModuleLike,
  tokens: DocumentDesignTokens
): unknown[] {
  const { Table, TableRow, TableCell, Paragraph, TextRun, WidthType, BorderStyle, ShadingType } = docxModule;
  const table = sec.table!;
  const colCount = table.headers.length;
  const colWidthDxa = Math.floor(9000 / colCount);
  const colWidths = Array(colCount).fill(colWidthDxa);
  const tableBorder = { style: BorderStyle.SINGLE, size: 4, color: 'E2E8F0' };
  const tableBorders = { top: tableBorder, bottom: tableBorder, left: tableBorder, right: tableBorder, insideH: tableBorder, insideV: tableBorder };

  const headerRow = new TableRow({
    children: table.headers.map((h) =>
      new TableCell({
        width: { size: colWidthDxa, type: WidthType.DXA },
        shading: { type: ShadingType.CLEAR, fill: 'F1F5F9' },
        margins: { top: 90, bottom: 90, left: 100, right: 100 },
        children: [new Paragraph({ children: [new TextRun({ text: h, bold: true, size: 19, color: '1E293B', font: tokens.fonts.display })] })]
      })
    )
  });

  const dataRows = table.rows.map((row, rIdx) => {
    const bg = rIdx % 2 === 1 ? 'F8FAFC' : 'FFFFFF';
    return new TableRow({
      children: row.map((cellText) =>
        new TableCell({
          width: { size: colWidthDxa, type: WidthType.DXA },
          shading: { type: ShadingType.CLEAR, fill: bg },
          margins: { top: 70, bottom: 70, left: 100, right: 100 },
          children: [new Paragraph({ children: [new TextRun({ text: String(cellText), size: 19, color: '334155', font: tokens.fonts.body })] })]
        })
      )
    });
  });

  return [
    new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, columnWidths: colWidths, borders: tableBorders, rows: [headerRow, ...dataRows] }),
    new Paragraph({ text: '', spacing: { after: 140 } })
  ];
}

function _buildSectionChildren(
  sec: DocxSectionInput,
  docxModule: DocxModuleLike,
  theme: SelectedGradientTheme,
  tokens: DocumentDesignTokens
): unknown[] {
  const { Paragraph, TextRun, HeadingLevel } = docxModule;
  const children: unknown[] = [];

  let hl = HeadingLevel.HEADING_1;
  let headingPt = tokens.headingScale.h1Pt;
  if (sec.level === 2) {
    hl = HeadingLevel.HEADING_2;
    headingPt = tokens.headingScale.h2Pt;
  } else if (sec.level === 3) {
    hl = HeadingLevel.HEADING_3;
    headingPt = tokens.headingScale.h3Pt;
  }
  children.push(new Paragraph({
    heading: hl,
    spacing: { before: 360, after: 180 },
    children: [new TextRun({ text: sec.title, font: tokens.fonts.display, size: Math.round(headingPt * 2), bold: true, color: '0F172A' })]
  }));

  if (Array.isArray(sec.paragraphs)) {
    for (const pText of sec.paragraphs) {
      children.push(new Paragraph({
        children: [new TextRun({ text: pText, size: Math.round(tokens.headingScale.bodyPt * 2), color: '1E293B', font: tokens.fonts.body })],
        spacing: { line: Math.round(tokens.headingScale.lineHeight * 240), before: 100, after: 140 }
      }));
    }
  }

  if (sec.callout) children.push(..._buildCalloutTable(sec, docxModule, theme, tokens));
  if (sec.table?.headers && sec.table?.rows) children.push(..._buildExecutiveTable(sec, docxModule, tokens));

  if (sec.code?.snippet) {
    for (const cl of sec.code.snippet.split('\n')) {
      children.push(new Paragraph({
        children: [new TextRun({ text: cl, font: tokens.fonts.mono, size: 18, color: '1E293B' })],
        spacing: { line: 240, before: 15, after: 15 }
      }));
    }
    children.push(new Paragraph({ text: '', spacing: { after: 100 } }));
  }

  return children;
}

function _buildContentSection(sec: DocxSectionInput, i: number, meta: DocxMeta, docxModule: DocxModuleLike): Record<string, unknown> {
  const { Paragraph, TextRun, Header, Footer } = docxModule;
  const { title, theme, designTokens, includeCover, totalPages } = meta;
  const pageNum = includeCover ? (i + 2) : (i + 1);
  const gradTable = renderDocxGradientTable(docxModule, theme.colors);

  return {
    properties: { page: { margin: { ...designTokens.marginsTwips } } },
    headers: {
      default: new Header({
        children: [
          new Paragraph({ children: [new TextRun({ text: title, size: Math.round(designTokens.headingScale.captionPt * 2), color: '94A3B8', font: designTokens.fonts.body })], alignment: 'right', spacing: { after: 60 } }),
          gradTable
        ]
      })
    },
    footers: {
      default: new Footer({
        children: [
          gradTable,
          new Paragraph({
            children: [new TextRun({ text: formatFooterText(designTokens.footerText, { current: pageNum, total: totalPages, unit: 'Page' }), size: Math.round(designTokens.headingScale.captionPt * 2), color: '94A3B8', font: designTokens.fonts.body })],
            alignment: 'center', spacing: { before: 80 }
          })
        ]
      })
    },
    children: _buildSectionChildren(sec, docxModule, theme, designTokens)
  };
}

async function _buildCoverSection(
  meta: DocxMeta,
  options: DocxBuildOptions,
  docxModule: DocxModuleLike
): Promise<Record<string, unknown>> {
  const {
    Header, Footer, Paragraph, ImageRun,
    HorizontalPositionRelativeFrom, HorizontalPositionAlign,
    VerticalPositionRelativeFrom, VerticalPositionAlign, TextWrappingType
  } = docxModule;
  const { title, subtitle, author, classification, dateStr, compliance, theme, designTokens } = meta;

  const bgArtworkBuffer = await renderCoverBackgroundArtworkPng(theme, false, {
    title,
    cover_model: options.cover_model || designTokens.coverModel
  });
  const themeObj: Record<string, unknown> = { ...theme };
  const nativeCoverElements = renderDocxNativeCover(docxModule, themeObj, {
    title, subtitle, author, classification, date: dateStr, compliance, fonts: designTokens.fonts
  }) as unknown[];

  return {
    properties: {
      page: {
        margin: {
          top: 1000,
          bottom: 1000,
          left: designTokens.marginsTwips.left,
          right: designTokens.marginsTwips.right
        }
      }
    },
    headers: { default: new Header({ children: [] }) },
    footers: { default: new Footer({ children: [] }) },
    children: [
      new Paragraph({
        children: [
          new ImageRun({
            data: bgArtworkBuffer,
            transformation: { width: 794, height: 1123 },
            floating: {
              horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, align: HorizontalPositionAlign.CENTER },
              verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, align: VerticalPositionAlign.TOP },
              wrap: { type: TextWrappingType.NONE },
              behindDocument: true
            }
          })
        ]
      }),
      ...nativeCoverElements
    ]
  };
}

async function createDocxDocument(options: DocxBuildOptions, context: DocxBuildContext): Promise<DocxResult> {
  const {
    outputPath, title, subtitle, author, classification,
    dateStr, compliance, sections, theme, includeCover
  } = context;
  const designTokens = context.designTokens || resolveDocumentDesignTokens({
    title,
    theme: theme.key,
    classification,
    coverModel: options.cover_model || context.coverModel
  });

  const docxModule = getDocx();
  const { Document, Packer, Paragraph } = docxModule;
  const totalPages = Math.max(1, includeCover ? (sections.length + 1) : sections.length);
  const meta: DocxMeta = {
    title,
    subtitle,
    author,
    classification: designTokens.classification,
    dateStr,
    compliance,
    theme,
    designTokens,
    includeCover,
    totalPages
  };

  const contentSections = sections.map((sec, i) => _buildContentSection(sec, i, meta, docxModule));
  if (contentSections.length === 0 && !includeCover) {
    contentSections.push({
      properties: { page: { margin: { ...designTokens.marginsTwips } } },
      children: [new Paragraph({ text: '' })]
    });
  }

  let docSections: Record<string, unknown>[] = contentSections;
  if (includeCover) {
    try {
      const coverSection = await _buildCoverSection(meta, options, docxModule);
      docSections = [coverSection, ...contentSections];
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('Cover generation fallback:', msg);
      docSections = contentSections;
    }
  }

  const doc = new Document({
    creator: author,
    title,
    description: subtitle,
    styles: {
      default: {
        document: {
          run: {
            font: designTokens.fonts.body,
            size: Math.round(designTokens.headingScale.bodyPt * 2),
            color: '1E293B'
          }
        }
      },
      paragraphStyles: [
        {
          id: 'Heading1',
          name: 'Heading 1',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            font: designTokens.fonts.display,
            size: Math.round(designTokens.headingScale.h1Pt * 2),
            bold: true,
            color: '0F172A'
          }
        },
        {
          id: 'Heading2',
          name: 'Heading 2',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            font: designTokens.fonts.display,
            size: Math.round(designTokens.headingScale.h2Pt * 2),
            bold: true,
            color: '0F172A'
          }
        },
        {
          id: 'Heading3',
          name: 'Heading 3',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: {
            font: designTokens.fonts.display,
            size: Math.round(designTokens.headingScale.h3Pt * 2),
            bold: true,
            color: '1E293B'
          }
        }
      ]
    },
    sections: docSections
  });

  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(outputPath, buffer);

  return { success: true, file_path: outputPath, format: 'docx', sections_count: sections.length, bytes: buffer.length };
}

export { createDocxDocument };
