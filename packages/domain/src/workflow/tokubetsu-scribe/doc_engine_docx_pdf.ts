import * as path from 'node:path';
import { resolveDynamicOutputPath } from './document_engine_common';
import { selectGradientTheme, type SelectedGradientTheme } from './document_cover';
import { createDocxDocument, type DocxResult } from './doc_engine_docx';
import { createPdfDocument, type PdfResult } from './doc_engine_pdf';

export interface DocumentSectionInput {
  title: string;
  level?: number;
  paragraphs?: string[];
  callout?: { title?: string; text?: string };
  table?: { headers: string[]; rows: unknown[][] };
  code?: { language?: string; snippet?: string };
}

export interface DocumentCreateOptions {
  format?: string;
  output_path?: string;
  title?: string;
  subtitle?: string;
  author?: string;
  classification?: string;
  date?: string;
  compliance?: string;
  sections?: DocumentSectionInput[];
  theme?: string;
  cover?: boolean;
  cover_model?: string;
  [key: string]: unknown;
}

export interface DocumentCreateError {
  success: false;
  error: string;
}

export type DocumentCreateResult = DocxResult | PdfResult | DocumentCreateError;

interface SharedBuildContext {
  outputPath: string;
  title: string;
  subtitle: string;
  author: string;
  classification: string;
  dateStr: string;
  compliance: string;
  sections: DocumentSectionInput[];
  theme: SelectedGradientTheme;
  includeCover: boolean;
}

async function documentCreate(options: DocumentCreateOptions = {}): Promise<DocumentCreateResult> {
  const inferred = options.output_path && path.extname(options.output_path).toLowerCase() === '.pdf' ? 'pdf' : 'docx';
  const format = String(options.format || inferred).toLowerCase();
  if (format !== 'docx' && format !== 'pdf') {
    return { success: false, error: `Unsupported document format '${format}'. Supported formats: 'docx', 'pdf'` };
  }

  const defaultFilename = `document.${format}`;
  const outputPath = resolveDynamicOutputPath(options.output_path, defaultFilename);

  const context: SharedBuildContext = {
    outputPath,
    title: options.title || 'Technical Architecture Specification',
    subtitle: options.subtitle || 'Operational Standards & Automated Delivery Architecture',
    author: options.author || 'Production Architecture Team',
    classification: options.classification || 'Production Standard (v1.0.0)',
    dateStr: options.date || new Date().toISOString().split('T')[0],
    compliance: options.compliance || 'Production Verified — Zero AI Artifacts',
    sections: options.sections || [],
    theme: selectGradientTheme(options.theme),
    includeCover: options.cover !== false
  };

  if (format === 'docx') {
    return createDocxDocument(options, context);
  }

  return createPdfDocument(options, context);
}

export { documentCreate };
