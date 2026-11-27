import * as fs from 'node:fs';
import { loadHostExternalPackage } from '../../host_bridges.js';
import {
  renderCoverBackgroundArtworkPng,
  renderDocxGradientTable,
  renderDocxNativeCover,
  type SelectedGradientTheme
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
  includeCover: boolean;
  totalPages: number;
}

function getDocx(): DocxModuleLike {
  return loadHostExternalPackage<DocxModuleLike>('docx');
}

function _buildCalloutTable(sec: DocxSectionInput, docxModule: DocxModuleLike, theme: SelectedGradientTheme): unknown[] {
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
                  children: [new TextRun({ text: (callout.title || 'ARCHITECTURAL DIRECTIVE').toUpperCase(), bold: true, size: 18, color: theme.colors[0].replace('#', ''), font: 'Calibri' })],
                  spacing: { after: 60 }
                }),
                new Paragraph({
                  children: [new TextRun({ text: callout.text || '', size: 20, color: '334155', font: 'Calibri' })]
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

function _buildExecutiveTable(sec: DocxSectionInput, docxModule: DocxModuleLike): unknown[] {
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
        children: [new Paragraph({ children: [new TextRun({ text: h, bold: true, size: 19, color: '1E293B', font: 'Calibri' })] })]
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
          children: [new Paragraph({ children: [new TextRun({ text: String(cellText), size: 19, color: '334155', font: 'Calibri' })] })]
        })
      )
    });
  });

  return [
    new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, columnWidths: colWidths, borders: tableBorders, rows: [headerRow, ...dataRows] }),
    new Paragraph({ text: '', spacing: { after: 140 } })
  ];
}

function _buildSectionChildren(sec: DocxSectionInput, docxModule: DocxModuleLike, theme: SelectedGradientTheme): unknown[] {
  const { Paragraph, TextRun, HeadingLevel } = docxModule;
  const children: unknown[] = [];

  let hl = HeadingLevel.HEADING_1;
  if (sec.level === 2) hl = HeadingLevel.HEADING_2;
  if (sec.level === 3) hl = HeadingLevel.HEADING_3;
  children.push(new Paragraph({ text: sec.title, heading: hl, spacing: { before: 360, after: 180 } }));

  if (Array.isArray(sec.paragraphs)) {
    for (const pText of sec.paragraphs) {
      children.push(new Paragraph({
        children: [new TextRun({ text: pText, size: 21, color: '1E293B', font: 'Calibri' })],
        spacing: { line: 276, before: 100, after: 140 }
      }));
    }
  }

  if (sec.callout) children.push(..._buildCalloutTable(sec, docxModule, theme));
  if (sec.table?.headers && sec.table?.rows) children.push(..._buildExecutiveTable(sec, docxModule));

  if (sec.code?.snippet) {
    for (const cl of sec.code.snippet.split('\n')) {
      children.push(new Paragraph({
        children: [new TextRun({ text: cl, font: 'JetBrains Mono', size: 18, color: '1E293B' })],
        spacing: { line: 240, before: 15, after: 15 }
      }));
    }
    children.push(new Paragraph({ text: '', spacing: { after: 100 } }));
  }

  return children;
}

function _buildContentSection(sec: DocxSectionInput, i: number, meta: DocxMeta, docxModule: DocxModuleLike): Record<string, unknown> {
  const { Paragraph, TextRun, Header, Footer } = docxModule;
  const { title, classification, theme, includeCover, totalPages } = meta;
  const pageNum = includeCover ? (i + 2) : (i + 1);
  const gradTable = renderDocxGradientTable(docxModule, theme.colors);

  return {
    properties: { page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
    headers: {
      default: new Header({
        children: [
          new Paragraph({ children: [new TextRun({ text: title, size: 16, color: '94A3B8', font: 'Calibri' })], alignment: 'right', spacing: { after: 60 } }),
          gradTable
        ]
      })
    },
    footers: {
      default: new Footer({
        children: [
          gradTable,
          new Paragraph({
            children: [new TextRun({ text: `${classification}   |   Page ${pageNum} of ${totalPages}`, size: 16, color: '94A3B8', font: 'Calibri' })],
            alignment: 'center', spacing: { before: 80 }
          })
        ]
      })
    },
    children: _buildSectionChildren(sec, docxModule, theme)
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
  const { title, subtitle, author, classification, dateStr, compliance, theme } = meta;

  const bgArtworkBuffer = await renderCoverBackgroundArtworkPng(theme, false, { cover_model: options.cover_model });
  const themeObj: Record<string, unknown> = { ...theme };
  const nativeCoverElements = renderDocxNativeCover(docxModule, themeObj, {
    title, subtitle, author, classification, date: dateStr, compliance
  }) as unknown[];

  return {
    properties: { page: { margin: { top: 1000, bottom: 1000, left: 1440, right: 1440 } } },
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

  const docxModule = getDocx();
  const { Document, Packer, Paragraph } = docxModule;
  const totalPages = includeCover ? (sections.length + 1) : sections.length;
  const meta: DocxMeta = { title, subtitle, author, classification, dateStr, compliance, theme, includeCover, totalPages };

  const contentSections = sections.map((sec, i) => _buildContentSection(sec, i, meta, docxModule));
  if (contentSections.length === 0 && !includeCover) {
    contentSections.push({ properties: { page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } }, children: [new Paragraph({ text: '' })] });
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
    creator: author, title, description: subtitle,
    styles: { default: { document: { run: { font: 'Calibri', size: 21, color: '1E293B' } } } },
    sections: docSections
  });

  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(outputPath, buffer);

  return { success: true, file_path: outputPath, format: 'docx', sections_count: sections.length, bytes: buffer.length };
}

export { createDocxDocument };
