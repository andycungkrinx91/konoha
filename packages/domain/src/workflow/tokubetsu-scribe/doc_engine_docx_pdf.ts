import * as path from 'node:path';
import { resolveDynamicOutputPath } from './document_engine_common';
import {
  resolveDocumentDesignTokens,
  type DocumentDesignTokens,
  type SelectedGradientTheme
} from './design_tokens';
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
  coverModel: string;
  designTokens: DocumentDesignTokens;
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
  const designTokens = resolveDocumentDesignTokens({
    title: options.title,
    theme: options.theme,
    classification: options.classification,
    coverModel: options.cover_model
  });

  const context: SharedBuildContext = {
    outputPath,
    title: designTokens.title,
    subtitle: options.subtitle || 'Operational Standards & Automated Delivery Architecture',
    author: options.author || 'Production Architecture Team',
    classification: designTokens.classification,
    dateStr: options.date || new Date().toISOString().split('T')[0],
    compliance: options.compliance || 'Production Verified — Zero AI Artifacts',
    sections: options.sections || [],
    theme: designTokens.theme,
    coverModel: designTokens.coverModel,
    designTokens,
    includeCover: options.cover !== false
  };

  if (format === 'docx') {
    return createDocxDocument({ ...options, cover_model: designTokens.coverModel }, context);
  }

  return createPdfDocument({ ...options, cover_model: designTokens.coverModel }, context);
}

export { documentCreate };
