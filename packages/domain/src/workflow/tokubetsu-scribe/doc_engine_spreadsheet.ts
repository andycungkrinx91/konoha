/**
 * Spreadsheet creation engine (`xlsx-populate`) with formula injection hardening.
 */

import * as fs from 'node:fs';
import { loadHostExternalPackage } from '../../host_bridges.js';
import { cleanHexColor, resolveDynamicOutputPath } from './document_engine_common';

export interface KpiCardDef {
  label?: string;
  formula?: string;
  value?: unknown;
  format?: string;
}

export interface ColumnDef {
  format?: string;
  width?: number;
}

export interface FormulaCellValue {
  formula?: string;
  result?: unknown;
}

export interface SheetDef {
  name?: string;
  title?: string;
  subtitle?: string;
  section_title?: string;
  headers?: string[];
  rows?: unknown[][];
  columns?: ColumnDef[];
  kpi_cards?: KpiCardDef[];
  summary?: unknown[];
  auto_filter?: boolean;
}

export interface SpreadsheetOptions {
  output_path?: string;
  author?: string;
  sheets?: SheetDef[];
}

export interface SpreadsheetResult {
  success: boolean;
  file_path: string;
  sheet_count: number;
}

interface CellLike {
  value: (v: unknown) => unknown;
  formula: (f: string) => unknown;
  style: (styleOrKey: string | Record<string, unknown>, value?: unknown) => unknown;
}

interface RangeLike {
  merged: (state: boolean) => unknown;
}

interface RowLike {
  height: (h: number) => unknown;
  cell: (colIdx: number) => CellLike;
}

interface SheetLike {
  name: (title: string) => SheetLike;
  range: (refOrStartRow: string | number, startCol?: number, endRow?: number, endCol?: number) => RangeLike;
  cell: (ref: string) => CellLike;
  row: (rowIdx: number) => RowLike;
  column: (colIdx: number) => { width: (w: number) => unknown };
  freezePanes: (xSplit: number, ySplit: number) => unknown;
  autoFilter: (range: RangeLike) => unknown;
}

interface WorkbookLike {
  sheet: (idx: number) => SheetLike;
  addSheet: (name: string) => SheetLike;
  property: (name: string, value: unknown) => unknown;
  toFileAsync: (outputPath: string) => Promise<void>;
}

interface XlsxPopulateModule {
  fromBlankAsync: () => Promise<WorkbookLike>;
}

function sanitizeFormula(formula: unknown): string {
  if (typeof formula !== 'string') return '';
  const clean = formula.startsWith('=') ? formula.slice(1).trim() : formula.trim();
  // Remote-fetch, DDE/OLE and registered-function sinks.
  if (/(WEBSERVICE\(|ENCODEURL\(|HYPERLINK\(|CALL\(|REGISTER[.(]|DDE\(|DDEREFERENCE\(|SQL\.REQUEST\()/i.test(clean)) {
    throw new Error(`Formula rejected: function not allowed: ${clean}`);
  }
  // `|` outside a string literal is an Excel DDE link operator.
  if (/\|/.test(clean.replace(/"[^"]*"/g, ''))) {
    throw new Error(`Formula rejected: DDE link operator: ${clean}`);
  }
  return clean;
}

const EXCEL_PALETTE_HEX = [
  '#3B82F6', '#14B8A6', '#8B5CF6', '#F97316', '#EAB308',
  '#EC4899', '#84CC16', '#06B6D4', '#6366F1', '#F43F5E'
];
const EXCEL_PALETTE_ARGB = EXCEL_PALETTE_HEX.map((h) => 'FF' + h.replace('#', ''));

function getXlsxPopulate(): XlsxPopulateModule {
  return loadHostExternalPackage<XlsxPopulateModule>('xlsx-populate');
}

function _renderSheetTitle(sheet: SheetLike, sheetDef: SheetDef, headers: readonly string[], startRow: number): number {
  if (!sheetDef.title) return startRow;
  let currentRow = startRow;
  const endColLetter = String.fromCharCode(64 + Math.max(headers.length, 5));
  sheet.range(`A${currentRow}:${endColLetter}${currentRow}`).merged(true);
  const titleCell = sheet.cell(`A${currentRow}`);
  titleCell.value(sheetDef.title);
  titleCell.style({
    fontFamily: 'Segoe UI', fontSize: 12.5, bold: true, fontColor: '1E293B',
    fill: 'F5F3FF', horizontalAlignment: 'left', verticalAlignment: 'center'
  });
  sheet.row(currentRow).height(24);
  currentRow++;

  if (sheetDef.subtitle) {
    sheet.range(`A${currentRow}:${endColLetter}${currentRow}`).merged(true);
    const subCell = sheet.cell(`A${currentRow}`);
    subCell.value(sheetDef.subtitle);
    subCell.style({
      fontFamily: 'Segoe UI', fontSize: 9, fontColor: '64748B',
      fill: 'FAF5FF', horizontalAlignment: 'left', verticalAlignment: 'center'
    });
    sheet.row(currentRow).height(20);
    currentRow++;
  }
  sheet.row(currentRow).height(10);
  return currentRow + 1;
}

interface KpiCardRenderCfg {
  currentRow: number;
  mergeTwoCols: boolean;
  kpiAccentColors: string[];
}

function _renderSingleKpiCard(sheet: SheetLike, kpi: KpiCardDef, cIdx: number, cfg: KpiCardRenderCfg): void {
  const { currentRow, mergeTwoCols, kpiAccentColors } = cfg;
  const startCol = mergeTwoCols ? (1 + cIdx * 2) : (1 + cIdx);
  const endCol = mergeTwoCols ? (startCol + 1) : startCol;
  const accentColor = cleanHexColor(kpiAccentColors[cIdx % kpiAccentColors.length]);

  if (mergeTwoCols) {
    sheet.range(currentRow, startCol, currentRow, endCol).merged(true);
    sheet.range(currentRow + 1, startCol, currentRow + 1, endCol).merged(true);
  }

  const labelCell = sheet.row(currentRow).cell(startCol);
  labelCell.value((kpi.label || '').toUpperCase());
  labelCell.style({
    fontFamily: 'Segoe UI', fontSize: 8, bold: true, fontColor: '64748B', fill: 'F1F5F9',
    horizontalAlignment: 'center', verticalAlignment: 'center', topBorder: 'thin', topBorderColor: 'CBD5E1',
    leftBorder: 'thin', leftBorderColor: 'CBD5E1', rightBorder: 'thin', rightBorderColor: 'CBD5E1'
  });
  if (mergeTwoCols) {
    sheet.row(currentRow).cell(endCol).style({ topBorder: 'thin', topBorderColor: 'CBD5E1', rightBorder: 'thin', rightBorderColor: 'CBD5E1' });
  }

  const valCell = sheet.row(currentRow + 1).cell(startCol);
  if (typeof kpi.formula === 'string') {
    valCell.formula(sanitizeFormula(kpi.formula).replace(/^=/, ''));
  } else {
    valCell.value(kpi.value);
  }
  valCell.style({
    fontFamily: 'Segoe UI', fontSize: 15, bold: true, fontColor: accentColor, fill: 'F1F5F9',
    horizontalAlignment: 'center', verticalAlignment: 'center', leftBorder: 'thin', leftBorderColor: 'CBD5E1',
    rightBorder: 'thin', rightBorderColor: 'CBD5E1', bottomBorder: 'medium', bottomBorderColor: accentColor
  });
  if (mergeTwoCols) {
    sheet.row(currentRow + 1).cell(endCol).style({ rightBorder: 'thin', rightBorderColor: 'CBD5E1', bottomBorder: 'medium', bottomBorderColor: accentColor });
  }

  if (kpi.format === 'currency') valCell.style('numberFormat', '"$"#,##0');
  else if (kpi.format === 'percent') valCell.style('numberFormat', '0.0%');
  else if (kpi.format === 'integer') valCell.style('numberFormat', '#,##0');
}

function _renderSheetKpiCards(sheet: SheetLike, sheetDef: SheetDef, headers: readonly string[], currentRow: number): number {
  if (!Array.isArray(sheetDef.kpi_cards) || sheetDef.kpi_cards.length === 0) return currentRow;
  const kpiAccentColors = [...EXCEL_PALETTE_ARGB].sort(() => Math.random() - 0.5);
  const mergeTwoCols = sheetDef.kpi_cards.length <= 4 && headers.length >= 6;

  sheet.row(currentRow).height(18);
  sheet.row(currentRow + 1).height(28);

  const cfg: KpiCardRenderCfg = { currentRow, mergeTwoCols, kpiAccentColors };
  sheetDef.kpi_cards.forEach((kpi, kIdx) => _renderSingleKpiCard(sheet, kpi, kIdx, cfg));

  currentRow += 2;
  sheet.row(currentRow).height(12);
  return currentRow + 1;
}

function _renderHeaders(sheet: SheetLike, headers: readonly string[], currentRow: number): number {
  const headerRow = sheet.row(currentRow);
  headerRow.height(26);

  for (let cIdx = 1; cIdx <= headers.length; cIdx++) {
    const hCell = headerRow.cell(cIdx);
    hCell.value(headers[cIdx - 1]);
    hCell.style({
      fontFamily: 'Segoe UI', fontSize: 9, bold: true, fontColor: '1E293B', fill: 'EEF2F6',
      topBorder: 'thin', topBorderColor: 'CBD5E1', leftBorder: 'thin', leftBorderColor: 'CBD5E1',
      rightBorder: 'thin', rightBorderColor: 'CBD5E1', bottomBorder: 'medium', bottomBorderColor: '94A3B8',
      horizontalAlignment: 'left', verticalAlignment: 'center', wrapText: true
    });
  }
  return currentRow + 1;
}

function _applyFormatToCell(cell: CellLike, cellVal: unknown, format?: string): void {
  if (format === 'currency') {
    cell.style('numberFormat', '"$"#,##0');
    cell.style('horizontalAlignment', 'right');
  } else if (format === 'percent') {
    cell.style('numberFormat', '0.0%');
    cell.style('horizontalAlignment', 'right');
  } else if (format === 'integer') {
    cell.style('numberFormat', '#,##0');
    cell.style('horizontalAlignment', 'right');
  } else if (format === 'duration_hrs') {
    cell.style('numberFormat', '0.0 "hrs"');
    cell.style('horizontalAlignment', 'right');
  } else if (format === 'duration_mins') {
    cell.style('numberFormat', '0 "mins"');
    cell.style('horizontalAlignment', 'right');
  } else if (typeof cellVal === 'number') {
    if (cellVal > 0 && cellVal < 1) {
      cell.style('numberFormat', '0.0%');
      cell.style('horizontalAlignment', 'right');
    } else if (Number.isInteger(cellVal)) {
      cell.style('numberFormat', '#,##0');
      cell.style('horizontalAlignment', 'right');
    }
  }
}

function _applyStatusHighlight(cell: CellLike, strVal: string): void {
  if (/(?:DEPRECATED|CRITICAL|FAILED|HIGH|ERROR|EOS|EOL)/i.test(strVal)) {
    cell.style({ fill: 'FEE2E2', fontColor: '991B1B', bold: true, fontSize: 8.5, horizontalAlignment: 'center' });
  } else if (/(?:ACTIVE|HEALTHY|OPERATIONAL|SUCCESS|PASSED|STABLE)/i.test(strVal)) {
    cell.style({ fill: 'DCFCE7', fontColor: '166534', bold: true, fontSize: 8.5, horizontalAlignment: 'center' });
  } else if (/(?:TIER|CORE|PRIMARY)/i.test(strVal)) {
    cell.style({ fill: 'E0E7FF', fontColor: '3730A3', bold: true, fontSize: 8.5, horizontalAlignment: 'center' });
  } else if (/(?:WARNING|PENDING|MIGRATING|SPOT)/i.test(strVal)) {
    cell.style({ fill: 'FEF3C7', fontColor: '92400E', bold: true, fontSize: 8.5, horizontalAlignment: 'center' });
  }
}

function _asFormulaCellValue(val: unknown): FormulaCellValue | null {
  return val && typeof val === 'object' ? (val as FormulaCellValue) : null;
}

function _renderSingleRowCell(cell: CellLike, cellVal: unknown, zebraBg: string, colDef?: ColumnDef): void {
  const objVal = _asFormulaCellValue(cellVal);
  if (objVal && typeof objVal.formula === 'string' && objVal.formula) {
    cell.formula(sanitizeFormula(objVal.formula).replace(/^=/, ''));
  } else {
    cell.value(cellVal);
  }

  cell.style({
    fontFamily: 'Segoe UI', fontSize: 9, fontColor: '0F172A', fill: zebraBg,
    topBorder: 'thin', topBorderColor: 'CBD5E1', bottomBorder: 'thin', bottomBorderColor: 'CBD5E1',
    leftBorder: 'thin', leftBorderColor: 'CBD5E1', rightBorder: 'thin', rightBorderColor: 'CBD5E1',
    horizontalAlignment: 'left', verticalAlignment: 'center'
  });

  _applyFormatToCell(cell, cellVal, colDef?.format);
  const strVal = String(objVal && objVal.result !== undefined ? objVal.result : (cellVal || ''));
  _applyStatusHighlight(cell, strVal);
}

function _renderDataRows(sheet: SheetLike, rows: readonly unknown[][], sheetDef: SheetDef, currentRow: number): number {
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const rowData = rows[rIdx];
    const row = sheet.row(currentRow);
    row.height(20);
    const zebraBg = rIdx % 2 === 1 ? 'F8FAFC' : 'FFFFFF';

    for (let cIdx = 0; cIdx < rowData.length; cIdx++) {
      const cell = row.cell(cIdx + 1);
      const colDef = sheetDef.columns?.[cIdx];
      _renderSingleRowCell(cell, rowData[cIdx], zebraBg, colDef);
    }
    currentRow++;
  }
  return currentRow;
}

function _renderSummary(sheet: SheetLike, sheetDef: SheetDef, currentRow: number): number {
  if (!sheetDef.summary) return currentRow;
  const sumRow = sheet.row(currentRow);
  sumRow.height(22);

  for (let cIdx = 0; cIdx < sheetDef.summary.length; cIdx++) {
    const item = sheetDef.summary[cIdx];
    const cell = sumRow.cell(cIdx + 1);
    const objItem = _asFormulaCellValue(item);
    if (objItem && typeof objItem.formula === 'string' && objItem.formula) {
      cell.formula(sanitizeFormula(objItem.formula).replace(/^=/, ''));
    } else {
      cell.value(item);
    }

    cell.style({
      fontFamily: 'Segoe UI', fontSize: 9.5, bold: true, fontColor: '0F172A', fill: 'F1F5F9',
      topBorder: 'thin', topBorderColor: 'CBD5E1', bottomBorder: 'double', bottomBorderColor: '64748B',
      leftBorder: 'thin', leftBorderColor: 'CBD5E1', rightBorder: 'thin', rightBorderColor: 'CBD5E1',
      horizontalAlignment: 'left', verticalAlignment: 'center'
    });

    _applyFormatToCell(cell, item, sheetDef.columns?.[cIdx]?.format);
  }
  return currentRow + 1;
}

function _renderSingleSheet(workbook: WorkbookLike, sheetDef: SheetDef, sIdx: number): void {
  const headers = sheetDef.headers || [];
  const rows = sheetDef.rows || [];
  const sheet = sIdx === 0 ? workbook.sheet(0).name(sheetDef.name || 'Sheet1') : workbook.addSheet(sheetDef.name || `Sheet${sIdx + 1}`);

  let ySplit = 1;
  if (sheetDef.kpi_cards && sheetDef.kpi_cards.length > 0) ySplit = sheetDef.title ? 6 : 4;
  else if (sheetDef.title) ySplit = sheetDef.subtitle ? 4 : 3;
  try { sheet.freezePanes(0, ySplit); } catch { /* ignore */ }

  let currentRow = _renderSheetTitle(sheet, sheetDef, headers, 1);
  currentRow = _renderSheetKpiCards(sheet, sheetDef, headers, currentRow);

  if (sheetDef.section_title) {
    const secCell = sheet.row(currentRow).cell(1);
    secCell.value(sheetDef.section_title);
    secCell.style({ fontFamily: 'Segoe UI', fontSize: 11, bold: true, fontColor: '1E293B' });
    sheet.row(currentRow).height(24);
    currentRow++;
  }

  const headerRowIdx = currentRow;
  currentRow = _renderHeaders(sheet, headers, currentRow);
  const endDataRow = _renderDataRows(sheet, rows, sheetDef, currentRow) - 1;

  if (sheetDef.auto_filter !== false && headers.length > 0 && rows.length > 0) {
    try { sheet.autoFilter(sheet.range(headerRowIdx, 1, endDataRow, headers.length)); } catch { /* ignore */ }
  }

  _renderSummary(sheet, sheetDef, endDataRow + 1);

  headers.forEach((h, idx) => {
    let maxLen = h ? Math.max(14, String(h).length + 4) : 14;
    if (sheetDef.columns?.[idx]?.width) maxLen = sheetDef.columns[idx].width as number;
    try { sheet.column(idx + 1).width(maxLen); } catch { /* ignore */ }
  });
}

async function spreadsheetCreate(options: SpreadsheetOptions = {}): Promise<SpreadsheetResult> {
  const outputPath = resolveDynamicOutputPath(options.output_path, 'spreadsheet.xlsx');
  const XlsxPopulate = getXlsxPopulate();
  const workbook = await XlsxPopulate.fromBlankAsync();

  if (options.author) {
    try {
      workbook.property('Author', options.author);
      workbook.property('LastModifiedBy', options.author);
    } catch { /* ignore */ }
  }

  const sheets: SheetDef[] = options.sheets || [
    {
      name: 'Overview',
      title: 'Operations & Performance Matrix',
      headers: ['Component', 'Region', 'Requests/sec', 'Latency P99', 'Status'],
      rows: [
        ['Edge Gateway', 'us-east-1', 14200, 4.2, 'Operational'],
        ['Core Ingress', 'us-west-2', 12800, 3.8, 'Operational'],
        ['Redis Cluster', 'us-east-1', 45000, 1.1, 'Operational']
      ]
    }
  ];

  for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
    _renderSingleSheet(workbook, sheets[sIdx], sIdx);
  }

  await workbook.toFileAsync(outputPath);
  try {
    const buf = fs.readFileSync(outputPath);
    if (buf.includes('Sh33tJ5')) {
      throw new Error('Supply-chain security violation: Sh33tJ5 anomalous marker detected in spreadsheet output');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('Supply-chain security violation')) throw err;
  }

  return { success: true, file_path: outputPath, sheet_count: sheets.length };
}

export {
  spreadsheetCreate,
  sanitizeFormula
};
