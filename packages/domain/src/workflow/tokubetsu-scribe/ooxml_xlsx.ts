/**
 * Native `.xlsx` writer: SpreadsheetML parts in a ZIP package, no third-party
 * workbook library. Implements the small workbook surface the spreadsheet engine
 * consumes: sheets, cells, formulas, styles, merges, filters, panes and sizes.
 */

import * as fs from 'node:fs';
import { buildZip, xmlAttr, xmlDocument, escapeXml, type ZipEntry } from './ooxml_zip';

export type BorderWeight = 'thin' | 'medium' | 'thick' | 'double' | 'dashed' | 'dotted' | 'hair';
export type HorizontalAlignment = 'left' | 'center' | 'right' | 'justify';
export type VerticalAlignment = 'top' | 'center' | 'bottom';

export interface CellStyleInput {
  fontFamily?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  fontColor?: string;
  fill?: string;
  horizontalAlignment?: HorizontalAlignment;
  verticalAlignment?: VerticalAlignment;
  wrapText?: boolean;
  numberFormat?: string;
  topBorder?: BorderWeight;
  bottomBorder?: BorderWeight;
  leftBorder?: BorderWeight;
  rightBorder?: BorderWeight;
  topBorderColor?: string;
  bottomBorderColor?: string;
  leftBorderColor?: string;
  rightBorderColor?: string;
}

type StyleKey = keyof CellStyleInput;

export interface RangeLike {
  merged: (state: boolean) => unknown;
  value?: (value: unknown) => unknown;
}

export interface CellLike {
  value: (value: unknown) => CellLike;
  formula: (formula: string) => CellLike;
  style: (styleOrKey: StyleKey | string | CellStyleInput | Record<string, unknown>, value?: unknown) => CellLike;
}

export interface RowLike {
  height: (height: number) => RowLike;
  cell: (col: number) => CellLike;
}

export interface ColumnLike {
  width: (width: number) => ColumnLike;
}

export interface SheetLike {
  name: (title: string) => SheetLike;
  range: (refOrStartRow: string | number, startCol?: number, endRow?: number, endCol?: number) => RangeLike;
  cell: (ref: string) => CellLike;
  row: (rowIndex: number) => RowLike;
  column: (columnIndex: number) => ColumnLike;
  freezePanes: (xSplit: number, ySplit: number) => SheetLike;
  autoFilter: (range: RangeLike) => SheetLike;
  merge: (ref: string) => void;
}

export interface WorkbookLike {
  sheet: (index: number) => SheetLike;
  addSheet: (name: string) => SheetLike;
  deleteSheet: (name: string) => void;
  property: (name: string, value: unknown) => WorkbookLike;
  toFileAsync: (outputPath: string) => Promise<void>;
}

interface CellRecord {
  value?: unknown;
  formula?: string;
  style: CellStyleInput;
}

interface MergeState {
  ref: string;
}

const EXCEL_MAX_COLUMN = 16384;
const EXCEL_MAX_ROW = 1048576;

function columnLabel(index: number): string {
  if (!Number.isInteger(index) || index < 1 || index > EXCEL_MAX_COLUMN) {
    throw new Error(`Column index out of range: ${index}`);
  }
  let remaining = index;
  let label = '';
  while (remaining > 0) {
    const remainder = (remaining - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return label;
}

function parseCellRef(ref: string): { row: number; col: number } {
  const match = /^([A-Z]+)(\d+)$/.exec(ref.toUpperCase());
  if (!match) throw new Error(`Invalid cell reference: ${ref}`);
  let col = 0;
  for (const char of match[1]) col = col * 26 + (char.charCodeAt(0) - 64);
  const row = parseInt(match[2], 10);
  if (row < 1 || row > EXCEL_MAX_ROW) throw new Error(`Row out of range: ${ref}`);
  return { row, col };
}

const REL_PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL_OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_CORE_PROPS = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';
const CT_PREFIX = 'application/vnd.openxmlformats-officedocument';

function relationship(id: string, type: string, target: string): string {
  return `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
}

function officeRelationship(id: string, path: string, target: string): string {
  return relationship(id, `${REL_OFFICE}/${path}`, target);
}

function relationshipsDocument(entries: readonly string[]): string {
  return xmlDocument(`<Relationships xmlns="${REL_PACKAGE}">${entries.join('')}</Relationships>`);
}

function contentOverride(part: string, contentType: string): string {
  return `<Override PartName="${part}" ContentType="${contentType}"/>`;
}

export function normalizeArgb(color: string): string {
  const raw = color.trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(raw)) return `FF${raw}`;
  if (/^[0-9A-F]{8}$/.test(raw)) return raw;
  throw new Error(`Invalid cell colour: ${color}`);
}

class StyleRegistry {
  private readonly numFmts: Array<{ id: number; code: string }> = [];
  private readonly fonts: string[] = [];
  private readonly fills: string[] = [];
  private readonly borders: string[] = [];
  private readonly xfs: string[] = [];
  private readonly xfIndex = new Map<string, number>();

  constructor() {
    this.fonts.push('<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>');
    this.fills.push('<fill><patternFill patternType="none"/></fill>');
    this.fills.push('<fill><patternFill patternType="gray125"/></fill>');
    this.borders.push('<border><left/><right/><top/><bottom/><diagonal/></border>');
    this.xfs.push('<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>');
  }

  private _numFmtId(code: string): number {
    const existing = this.numFmts.find((entry) => entry.code === code);
    if (existing) return existing.id;
    const id = 164 + this.numFmts.length;
    this.numFmts.push({ id, code });
    return id;
  }

  private _fontId(style: CellStyleInput): number {
    const bold = style.bold ? '<b/>' : '';
    const italic = style.italic ? '<i/>' : '';
    const size = style.fontSize === undefined ? 11 : Number(style.fontSize);
    const name = style.fontFamily || 'Calibri';
    const color = style.fontColor ? `<color rgb="${normalizeArgb(style.fontColor)}"/>` : '<color theme="1"/>';
    const xml = `<font>${bold}${italic}<sz val="${size}"/>${color}<name val="${xmlAttr(name)}"/><family val="2"/></font>`;
    const existing = this.fonts.indexOf(xml);
    if (existing >= 0) return existing;
    this.fonts.push(xml);
    return this.fonts.length - 1;
  }

  private _fillId(style: CellStyleInput): number {
    if (!style.fill) return 0;
    const xml = `<fill><patternFill patternType="solid"><fgColor rgb="${normalizeArgb(style.fill)}"/><bgColor indexed="64"/></patternFill></fill>`;
    const existing = this.fills.indexOf(xml);
    if (existing >= 0) return existing;
    this.fills.push(xml);
    return this.fills.length - 1;
  }

  private _borderId(style: CellStyleInput): number {
    const edges: Array<['left' | 'right' | 'top' | 'bottom', BorderWeight | undefined, string | undefined]> = [
      ['left', style.leftBorder, style.leftBorderColor],
      ['right', style.rightBorder, style.rightBorderColor],
      ['top', style.topBorder, style.topBorderColor],
      ['bottom', style.bottomBorder, style.bottomBorderColor]
    ];
    if (!edges.some((edge) => edge[1])) return 0;
    const xml = `<border>${edges
      .map(([edge, weight, color]) => {
        if (!weight) return `<${edge}/>`;
        const rgb = color ? `<color rgb="${normalizeArgb(color)}"/>` : '<color auto="1"/>';
        return `<${edge} style="${weight}">${rgb}</${edge}>`;
      })
      .join('')}<diagonal/></border>`;
    const existing = this.borders.indexOf(xml);
    if (existing >= 0) return existing;
    this.borders.push(xml);
    return this.borders.length - 1;
  }

  resolve(style: CellStyleInput): number {
    const key = JSON.stringify(style);
    const cached = this.xfIndex.get(key);
    if (cached !== undefined) return cached;

    const numFmtId = style.numberFormat ? this._numFmtId(style.numberFormat) : 0;
    const fontId = this._fontId(style);
    const fillId = this._fillId(style);
    const borderId = this._borderId(style);

    const alignAttrs: string[] = [];
    if (style.horizontalAlignment) alignAttrs.push(`horizontal="${style.horizontalAlignment}"`);
    if (style.verticalAlignment) alignAttrs.push(`vertical="${style.verticalAlignment}"`);
    if (style.wrapText) alignAttrs.push('wrapText="1"');
    const alignment = alignAttrs.length > 0 ? `<alignment ${alignAttrs.join(' ')}/>` : '';
    const needsApply = numFmtId !== 0 || fontId !== 0 || fillId !== 0 || borderId !== 0;
    const apply = needsApply ? ' applyFont="1" applyFill="1" applyBorder="1"' : '';
    const xml = `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${apply}${
      numFmtId ? ' applyNumberFormat="1"' : ''
    }>${alignment}</xf>`;

    const index = this.xfs.length;
    this.xfs.push(xml);
    this.xfIndex.set(key, index);
    return index;
  }

  toXml(): string {
    const numFmts =
      this.numFmts.length > 0
        ? `<numFmts count="${this.numFmts.length}">${this.numFmts
            .map((entry) => `<numFmt numFmtId="${entry.id}" formatCode="${xmlAttr(entry.code)}"/>`)
            .join('')}</numFmts>`
        : '';
    return xmlDocument(
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `${numFmts}<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>` +
        `<fills count="${this.fills.length}">${this.fills.join('')}</fills>` +
        `<borders count="${this.borders.length}">${this.borders.join('')}</borders>` +
        `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
        `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>` +
        `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
        `</styleSheet>`
    );
  }
}

class Worksheet implements SheetLike {
  readonly cells = new Map<string, CellRecord>();
  readonly rowHeights = new Map<number, number>();
  readonly columnWidths = new Map<number, number>();
  readonly merges: MergeState[] = [];
  readonly title: { value: string };
  private pane: { xSplit: number; ySplit: number } | null = null;
  private filterRef: string | null = null;
  private lastRangeRef: string | undefined;

  constructor(name: string) {
    this.title = { value: name };
  }

  get sheetName(): string {
    return this.title.value;
  }

  name(title: string): SheetLike {
    const clean = String(title || '').trim();
    if (!clean || clean.length > 31 || /[\\/*?:[\]]/.test(clean)) {
      throw new Error(`Invalid worksheet name: ${title}`);
    }
    this.title.value = clean;
    return this;
  }

  private _record(row: number, col: number): CellRecord {
    const key = `${row}:${col}`;
    const existing = this.cells.get(key);
    if (existing) return existing;
    const created: CellRecord = { style: {} };
    this.cells.set(key, created);
    return created;
  }

  cell(ref: string): CellLike {
    const { row, col } = parseCellRef(ref);
    const record = this._record(row, col);
    return this._cellProxy(record);
  }

  row(rowIndex: number): RowLike {
    if (!Number.isInteger(rowIndex) || rowIndex < 1 || rowIndex > EXCEL_MAX_ROW) {
      throw new Error(`Row index out of range: ${rowIndex}`);
    }
    return {
      height: (height: number) => {
        this.rowHeights.set(rowIndex, height);
        return this.row(rowIndex);
      },
      cell: (col: number) => this._cellProxy(this._record(rowIndex, col))
    };
  }

  column(columnIndex: number): ColumnLike {
    columnLabel(columnIndex);
    return {
      width: (width: number) => {
        this.columnWidths.set(columnIndex, width);
        return this.column(columnIndex);
      }
    };
  }

  private _cellProxy(record: CellRecord): CellLike {
    const cell: CellLike = {
      value: (value: unknown) => {
        record.value = value;
        delete record.formula;
        return cell;
      },
      formula: (formula: string) => {
        record.formula = formula.replace(/^=/, '');
        delete record.value;
        return cell;
      },
      style: (keyOrPatch: StyleKey | string | CellStyleInput | Record<string, unknown>, value?: unknown) => {
        if (typeof keyOrPatch === 'string') {
          (record.style as Record<string, unknown>)[keyOrPatch] = value;
        } else {
          Object.assign(record.style, keyOrPatch);
        }
        return cell;
      }
    };
    return cell;
  }

  range(refOrStartRow: string | number, startCol?: number, endRow?: number, endCol?: number): RangeLike {
    const bounds =
      typeof refOrStartRow === 'string'
        ? this._parseRangeRef(refOrStartRow)
        : { r1: refOrStartRow, c1: startCol ?? refOrStartRow, r2: endRow ?? refOrStartRow, c2: endCol ?? startCol ?? refOrStartRow };
    const ref = `${columnLabel(bounds.c1)}${bounds.r1}:${columnLabel(bounds.c2)}${bounds.r2}`;
    this.lastRangeRef = ref;
    const range: RangeLike = {
      merged: (state: boolean) => {
        if (state) this.merges.push({ ref });
        return range;
      },
      value: (value: unknown) => {
        for (let row = bounds.r1; row <= bounds.r2; row++) {
          for (let col = bounds.c1; col <= bounds.c2; col++) {
            this._cellProxy(this._record(row, col)).value(value);
          }
        }
        return range;
      }
    };
    return range;
  }

  private _parseRangeRef(ref: string): { r1: number; c1: number; r2: number; c2: number } {
    const [start, end] = ref.split(':');
    const from = parseCellRef(start);
    const to = end ? parseCellRef(end) : from;
    return {
      r1: Math.min(from.row, to.row),
      c1: Math.min(from.col, to.col),
      r2: Math.max(from.row, to.row),
      c2: Math.max(from.col, to.col)
    };
  }

  freezePanes(xSplit: number, ySplit: number): SheetLike {
    this.pane = { xSplit: Math.max(0, xSplit), ySplit: Math.max(0, ySplit) };
    return this;
  }

  autoFilter(range: RangeLike): SheetLike {
    if (range !== undefined) this.filterRef = this.lastRangeRef ?? null;
    return this;
  }

  merge(ref: string): void {
    this.merges.push({ ref });
  }

  toXml(selected: boolean, registry: StyleRegistry): string {
    const rows = [...this.cells.entries()]
      .map(([key, record]) => {
        const [row, col] = key.split(':').map(Number);
        return { row, col, record };
      })
      .sort((a, b) => a.row - b.row || a.col - b.col);

    const maxRow = rows.reduce((max, entry) => Math.max(max, entry.row), 1);
    const maxCol = rows.reduce((max, entry) => Math.max(max, entry.col), 1);
    const dimension = `A1:${columnLabel(maxCol)}${maxRow}`;

    const rowXml: string[] = [];
    let currentRow = 0;
    let buffer: string[] = [];
    const flush = () => {
      if (currentRow === 0) return;
      const height = this.rowHeights.get(currentRow);
      const attr = height ? ` ht="${height}" customHeight="1"` : '';
      rowXml.push(`<row r="${currentRow}"${attr}>${buffer.join('')}</row>`);
      buffer = [];
    };

    for (const entry of rows) {
      if (entry.row !== currentRow) {
        flush();
        currentRow = entry.row;
      }
      buffer.push(this._cellXml(entry.row, entry.col, entry.record, registry));
    }
    flush();

    const cols = [...this.columnWidths.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([col, width]) => `<col min="${col}" max="${col}" width="${width}" customWidth="1"/>`);

    const paneXml = this.pane
      ? (() => {
          const topLeft = `${columnLabel(this.pane.xSplit + 1)}${this.pane.ySplit + 1}`;
          return `<pane xSplit="${this.pane.xSplit}" ySplit="${this.pane.ySplit}" topLeftCell="${topLeft}" activePane="bottomRight" state="frozen"/>`;
        })()
      : '';

    const mergeXml =
      this.merges.length > 0
        ? `<mergeCells count="${this.merges.length}">${this.merges
            .map((merge) => `<mergeCell ref="${merge.ref}"/>`)
            .join('')}</mergeCells>`
        : '';
    const filterXml = this.filterRef ? `<autoFilter ref="${this.filterRef}"/>` : '';

    return xmlDocument(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<dimension ref="${dimension}"/>` +
        `<sheetViews><sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ''}>${paneXml}</sheetView></sheetViews>` +
        `<sheetFormatPr defaultRowHeight="15"/>` +
        (cols.length > 0 ? `<cols>${cols.join('')}</cols>` : '') +
        `<sheetData>${rowXml.join('')}</sheetData>` +
        // CT_Worksheet sequence: autoFilter precedes mergeCells.
        filterXml +
        mergeXml +
        `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
        `</worksheet>`
    );
  }

  private _cellXml(row: number, col: number, record: CellRecord, registry: StyleRegistry): string {
    const ref = `${columnLabel(col)}${row}`;
    const styleIndex = registry.resolve(record.style);
    const styleAttr = styleIndex > 0 ? ` s="${styleIndex}"` : '';
    if (record.formula) {
      return `<c r="${ref}"${styleAttr}><f>${escapeXml(record.formula)}</f></c>`;
    }
    const value = record.value;
    if (value === null || value === undefined || value === '') return `<c r="${ref}"${styleAttr}/>`;
    if (typeof value === 'number' && Number.isFinite(value)) {
      return `<c r="${ref}"${styleAttr}><v>${value}</v></c>`;
    }
    if (typeof value === 'boolean') {
      return `<c r="${ref}"${styleAttr} t="b"><v>${value ? 1 : 0}</v></c>`;
    }
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
  }
}

export class Workbook implements WorkbookLike {
  private readonly sheets: Worksheet[] = [];
  private readonly properties = new Map<string, string>();

  sheet(index: number): SheetLike {
    const worksheet = this.sheets[index];
    if (!worksheet) throw new Error(`Worksheet index out of range: ${index}`);
    return worksheet;
  }

  addSheet(name: string): SheetLike {
    const worksheet = new Worksheet(name || `Sheet${this.sheets.length + 1}`);
    if (this.sheets.some((sheet) => sheet.sheetName === worksheet.sheetName)) {
      throw new Error(`Duplicate worksheet name: ${worksheet.sheetName}`);
    }
    this.sheets.push(worksheet);
    return worksheet;
  }

  deleteSheet(name: string): void {
    const index = this.sheets.findIndex((sheet) => sheet.sheetName === name);
    if (index >= 0) this.sheets.splice(index, 1);
  }

  property(name: string, value: unknown): WorkbookLike {
    this.properties.set(name, String(value ?? ''));
    return this;
  }

  private _contentTypes(sheetParts: readonly string[]): string {
    return xmlDocument(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        contentOverride('/xl/workbook.xml', `${CT_PREFIX}.spreadsheetml.sheet.main+xml`) +
        sheetParts.map((part) => contentOverride(`/${part}`, `${CT_PREFIX}.spreadsheetml.worksheet+xml`)).join('') +
        contentOverride('/xl/styles.xml', `${CT_PREFIX}.spreadsheetml.styles+xml`) +
        contentOverride('/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml') +
        contentOverride('/docProps/app.xml', `${CT_PREFIX}.extended-properties+xml`) +
        `</Types>`
    );
  }

  private _packageRels(): string {
    return relationshipsDocument([
      officeRelationship('rId1', 'officeDocument', 'xl/workbook.xml'),
      relationship('rId2', REL_CORE_PROPS, 'docProps/core.xml'),
      officeRelationship('rId3', 'extended-properties', 'docProps/app.xml')
    ]);
  }

  private _coreProps(): string {
    const author = this.properties.get('Author') || this.properties.get('LastModifiedBy') || 'Konoha';
    return xmlDocument(
      `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
        `<dc:creator>${escapeXml(author)}</dc:creator>` +
        `<cp:lastModifiedBy>${escapeXml(author)}</cp:lastModifiedBy>` +
        `</cp:coreProperties>`
    );
  }

  toBuffer(): Buffer {
    if (this.sheets.length === 0) throw new Error('A workbook needs at least one worksheet');
    const registry = new StyleRegistry();
    const sheetParts = this.sheets.map((sheet, index) => ({
      sheet,
      part: `xl/worksheets/sheet${index + 1}.xml`
    }));
    const worksheetEntries: ZipEntry[] = sheetParts.map(({ sheet }, index) => ({
      name: sheetParts[index].part,
      data: sheet.toXml(index === 0, registry)
    }));

    return buildZip([
      { name: '[Content_Types].xml', data: this._contentTypes(sheetParts.map(({ part }) => part)) },
      { name: '_rels/.rels', data: this._packageRels() },
      { name: 'docProps/core.xml', data: this._coreProps() },
      {
        name: 'docProps/app.xml',
        data: xmlDocument(
          `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Konoha</Application></Properties>`
        )
      },
      {
        name: 'xl/workbook.xml',
        data: xmlDocument(
          `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
            `<sheets>${this.sheets
              .map((sheet, index) => `<sheet name="${xmlAttr(sheet.sheetName)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
              .join('')}</sheets>` +
            `<calcPr calcId="0" fullCalcOnLoad="1"/>` +
            `</workbook>`
        )
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: relationshipsDocument([
          ...this.sheets.map((_sheet, index) =>
            officeRelationship(`rId${index + 1}`, 'worksheet', `worksheets/sheet${index + 1}.xml`)
          ),
          officeRelationship(`rId${this.sheets.length + 1}`, 'styles', 'styles.xml')
        ])
      },
      { name: 'xl/styles.xml', data: registry.toXml() },
      ...worksheetEntries
    ]);
  }

  async toFileAsync(outputPath: string): Promise<void> {
    fs.writeFileSync(outputPath, this.toBuffer());
  }
}

export function createWorkbook(): Workbook {
  return new Workbook();
}

export async function fromBlankAsync(): Promise<WorkbookLike> {
  const workbook = new Workbook();
  workbook.addSheet('Sheet1');
  return workbook;
}
