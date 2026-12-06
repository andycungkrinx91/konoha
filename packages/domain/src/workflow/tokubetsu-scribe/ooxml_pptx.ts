/**
 * Native `.pptx` writer: PresentationML parts in a ZIP package, no third-party
 * deck library. Supports the surface the presentation engine uses: widescreen
 * slides, shapes, text runs, tables and inline base64 PNG pictures.
 */

import * as fs from 'node:fs';
import { buildZip, escapeXml, xmlAttr, xmlDocument, type ZipEntry } from './ooxml_zip';

const EMU_PER_INCH = 914400;
const SLIDE_WIDTH_EMU = 12192000;
const SLIDE_HEIGHT_EMU = 6858000;
const TABLE_STYLE_GUID = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';

export interface PptxShapeFill {
  color: string;
  transparency?: number;
}

export interface PptxShapeLine {
  color?: string;
  width?: number;
}

export interface PptxShapeOptions {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rectRadius?: number;
  fill?: PptxShapeFill;
  line?: PptxShapeLine;
}

export interface PptxTextOptions extends PptxShapeOptions {
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  fontFace?: string;
  align?: 'left' | 'center' | 'right';
  valign?: 'top' | 'middle' | 'bottom';
  lineSpacing?: number;
  bullets?: boolean | string;
  charSpacing?: number;
}

export interface PptxImageOptions {
  data: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export interface PptxTableCell {
  text?: string;
  options?: PptxTextOptions & { fill?: PptxShapeFill; colspan?: number; rowspan?: number };
}

export interface PptxTableOptions {
  x?: number;
  y?: number;
  w?: number;
  colW?: number[];
  rowH?: number;
  fontSize?: number;
  color?: string;
  border?: { color?: string; width?: number };
  fill?: PptxShapeFill;
  valign?: 'top' | 'middle' | 'bottom';
}

export interface PptxSlideLike {
  background?: { color: string };
  addImage: (opts: PptxImageOptions) => unknown;
  addShape: (shapeType: unknown, opts: Record<string, unknown>) => unknown;
  addText: (text: string, opts: Record<string, unknown>) => unknown;
  addTable: (rows: Array<Array<string | PptxTableCell>>, opts?: PptxTableOptions) => unknown;
}

export interface PptxInstanceLike {
  layout: string;
  author: string;
  company: string;
  title: string;
  subject: string;
  ShapeType: { roundRect: unknown; rect: unknown };
  addSlide: () => PptxSlideLike;
  writeFile: (opts: { fileName: string }) => Promise<void>;
}

type SlideElement = { kind: 'shape'; xml: string } | { kind: 'text'; xml: string } | { kind: 'table'; xml: string } | { kind: 'image'; rId: string; xml: string };

function emu(inches: number | undefined, fallback = 0): number {
  const value = Number.isFinite(inches) ? Number(inches) : fallback;
  return Math.round(value * EMU_PER_INCH);
}

function colorXml(color: string | undefined, fallback?: string): string {
  const raw = String(color ?? fallback ?? '').trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(raw) || /^[0-9A-F]{8}$/.test(raw)) {
    return `<a:srgbClr val="${raw.length === 8 ? raw.slice(2) : raw}"/>`;
  }
  return '<a:prstClr val="black"/>';
}

function xfrm(opts: { x?: number; y?: number; w?: number; h?: number }): string {
  return `<a:xfrm><a:off x="${emu(opts.x)}" y="${emu(opts.y)}"/><a:ext cx="${emu(opts.w, 1)}" cy="${emu(opts.h, 1)}"/></a:xfrm>`;
}

function bulletParagraph(bullet: boolean | string | undefined): string {
  if (!bullet) return '';
  const char = typeof bullet === 'string' ? bullet : '•';
  return `<a:buFont typeface="Arial"/><a:buChar char="${escapeXml(char)}"/>`;
}

function runProperties(opts: PptxTextOptions): string {
  const size = opts.fontSize ? ` sz="${Math.round(Number(opts.fontSize) * 100)}"` : '';
  const bold = opts.bold ? ' b="1"' : '';
  const italic = opts.italic ? ' i="1"' : '';
  const spacing = opts.charSpacing ? ` spc="${Math.round(Number(opts.charSpacing) * 100)}"` : '';
  const face = opts.fontFace ? `<a:latin typeface="${xmlAttr(opts.fontFace)}"/><a:cs typeface="${xmlAttr(opts.fontFace)}"/>` : '<a:latin typeface="Calibri"/>';
  return `<a:rPr lang="en-US"${size}${bold}${italic}${spacing} dirty="0">${colorXml(opts.color, '1E293B')}${face}</a:rPr>`;
}

function textBody(text: string, opts: PptxTextOptions): string {
  const anchor = opts.valign === 'middle' ? 'ctr' : opts.valign === 'bottom' ? 'b' : 't';
  const align = opts.align === 'center' ? 'ctr' : opts.align === 'right' ? 'r' : 'l';
  const lineSpacing = opts.lineSpacing ? `<a:lnSpc><a:spcPts val="${Math.round(Number(opts.lineSpacing) * 100)}"/></a:lnSpc>` : '';
  const bullet = bulletParagraph(opts.bullets);
  const bulletAttrs = bullet ? ' marL="228600" indent="-228600"' : '';
  const paragraphs = String(text ?? '')
    .split('\n')
    .filter((line, index, all) => line.trim().length > 0 || all.length === 1)
    .map((line) => {
      const run = line.trim().length > 0
        ? `<a:r>${runProperties(opts)}<a:t>${escapeXml(line)}</a:t></a:r>`
        : '';
      return `<a:p><a:pPr algn="${align}"${bulletAttrs}>${lineSpacing}${bullet}</a:pPr>${run}</a:p>`;
    });
  if (paragraphs.length === 0) paragraphs.push(`<a:p><a:pPr algn="${align}"/>${`<a:endParaRPr lang="en-US"/>`}</a:p>`);
  return `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}" rtlCol="0"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs.join('')}</p:txBody>`;
}

function shapeFill(fill: PptxShapeFill | undefined): string {
  if (!fill) return '<a:noFill/>';
  return `<a:solidFill>${colorXml(fill.color, 'F8FAFC')}</a:solidFill>`;
}

function shapeLine(line: PptxShapeLine | undefined): string {
  if (!line) return '<a:ln><a:noFill/></a:ln>';
  const width = line.width === undefined ? 1 : Number(line.width);
  return `<a:ln w="${Math.round(width * 12700)}">${colorXml(line.color, 'CBD5E1')}</a:ln>`;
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

function typesDocument(entries: readonly string[]): string {
  return xmlDocument(
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Default Extension="png" ContentType="image/png"/>` +
      `${entries.join('')}</Types>`
  );
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function shapeFillFrom(value: unknown): PptxShapeFill | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const color = stringOrUndefined((value as { color?: unknown }).color);
  return color ? { color } : undefined;
}

function shapeLineFrom(value: unknown): PptxShapeLine | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as { color?: unknown; width?: unknown };
  return { color: stringOrUndefined(source.color), width: numberOrUndefined(source.width) };
}

function toShapeOptions(opts: Record<string, unknown>): PptxShapeOptions {
  return {
    x: numberOrUndefined(opts.x),
    y: numberOrUndefined(opts.y),
    w: numberOrUndefined(opts.w),
    h: numberOrUndefined(opts.h),
    rectRadius: numberOrUndefined(opts.rectRadius),
    fill: shapeFillFrom(opts.fill),
    line: shapeLineFrom(opts.line)
  };
}

function toTextOptions(opts: Record<string, unknown>): PptxTextOptions {
  const align = opts.align;
  const valign = opts.valign;
  return {
    ...toShapeOptions(opts),
    fontSize: numberOrUndefined(opts.fontSize),
    bold: opts.bold === true,
    italic: opts.italic === true,
    color: stringOrUndefined(opts.color),
    fontFace: stringOrUndefined(opts.fontFace),
    align: align === 'center' || align === 'right' || align === 'left' ? align : undefined,
    valign: valign === 'middle' || valign === 'bottom' || valign === 'top' ? valign : undefined,
    lineSpacing: numberOrUndefined(opts.lineSpacing),
    bullets: typeof opts.bullets === 'string' || opts.bullets === true ? opts.bullets : undefined,
    charSpacing: numberOrUndefined(opts.charSpacing)
  };
}

interface ElementIds {
  next: () => number;
}

function createElementIds(start = 2): ElementIds {
  let current = start;
  return { next: () => current++ };
}

function shapeElement(prst: string, opts: PptxShapeOptions, ids: ElementIds): string {
  const id = ids.next();
  const adj = opts.rectRadius
    ? `<a:gd name="adj" fmla="val ${Math.min(50000, Math.round((emu(opts.rectRadius) / Math.max(1, Math.min(emu(opts.w, 1), emu(opts.h, 1)))) * 100000))}"/>`
    : '';
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(opts)}<a:prstGeom prst="${prst}"><a:avLst>${adj}</a:avLst></a:prstGeom>${shapeFill(opts.fill)}${shapeLine(opts.line)}</p:spPr></p:sp>`
  );
}

function textElement(text: string, opts: PptxTextOptions, ids: ElementIds): string {
  const id = ids.next();
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(opts)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>` +
    `${textBody(text, opts)}</p:sp>`
  );
}

function tableCellXml(cell: string | PptxTableCell, opts: PptxTableOptions): string {
  const normalized: PptxTableCell = typeof cell === 'string' ? { text: cell } : cell;
  const cellOptions: PptxTextOptions = {
    fontSize: normalized.options?.fontSize ?? opts.fontSize ?? 11,
    bold: normalized.options?.bold,
    color: normalized.options?.color ?? opts.color,
    fontFace: normalized.options?.fontFace,
    align: normalized.options?.align,
    valign: normalized.options?.valign ?? opts.valign ?? 'middle'
  };
  const fill = normalized.options?.fill ?? opts.fill;
  const borderColor = opts.border?.color ?? 'CBD5E1';
  const borderWidth = Math.round((opts.border?.width ?? 1) * 12700);
  const edge = (side: string) => `<a:ln${side} w="${borderWidth}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill>${colorXml(borderColor)}</a:solidFill><a:prstDash val="solid"/></a:ln${side}>`;
  const span = normalized.options?.colspan && normalized.options.colspan > 1 ? ` gridSpan="${normalized.options.colspan}"` : '';
  const rowSpan = normalized.options?.rowspan && normalized.options.rowspan > 1 ? ` rowSpan="${normalized.options.rowspan}"` : '';
  return (
    `<a:tc${span}${rowSpan}>${textBody(normalized.text ?? '', cellOptions)}` +
    `<a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="${cellOptions.valign === 'top' ? 't' : cellOptions.valign === 'bottom' ? 'b' : 'ctr'}">` +
    `${fill ? `<a:solidFill>${colorXml(fill.color, 'FFFFFF')}</a:solidFill>` : '<a:noFill/>'}` +
    `${edge('L')}${edge('R')}${edge('T')}${edge('B')}</a:tcPr></a:tc>`
  );
}

function tableElement(rows: Array<Array<string | PptxTableCell>>, opts: PptxTableOptions, ids: ElementIds): string {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('addTable needs at least one row');
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (columnCount === 0) throw new Error('addTable needs at least one column');
  const totalWidth = emu(opts.w, 8);
  const colWidths = Array.from({ length: columnCount }, (_, index) => {
    const inches = opts.colW?.[index];
    return emu(inches, opts.w ? Number(opts.w) / columnCount : 1);
  });
  const widthSum = colWidths.reduce((sum, value) => sum + value, 0);
  const scale = widthSum > totalWidth && widthSum > 0 ? totalWidth / widthSum : 1;
  const rowHeight = emu(opts.rowH, 0.4);
  const grid = colWidths.map((width) => `<a:gridCol w="${Math.round(width * scale)}"/>`).join('');
  const body = rows
    .map((row) => `<a:tr h="${rowHeight}">${row.map((cell) => tableCellXml(cell, opts)).join('')}</a:tr>`)
    .join('');
  const id = ids.next();
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/>` +
    `<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${emu(opts.x)}" y="${emu(opts.y)}"/><a:ext cx="${Math.round(widthSum * scale)}" cy="${rowHeight * rows.length}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">` +
    `<a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>${TABLE_STYLE_GUID}</a:tableStyleId></a:tblPr>` +
    `<a:tblGrid>${grid}</a:tblGrid>${body}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

function imageElement(opts: PptxImageOptions, rId: string, ids: ElementIds): string {
  const id = ids.next();
  return (
    `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr>${xfrm(opts)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
  );
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodeInlinePng(data: unknown): Buffer {
  if (typeof data !== 'string') throw new Error('pptx image payload must be an inline PNG data URI');
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(data.trim()) || /^image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(data.trim());
  if (!match) throw new Error('pptx image payload must be an inline PNG data URI');
  const buffer = Buffer.from(match[1], 'base64');
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('pptx image payload must decode to a PNG');
  }
  return buffer;
}

class Slide implements PptxSlideLike {
  background?: { color: string };
  readonly elements: SlideElement[] = [];
  readonly images: Buffer[] = [];
  private readonly ids = createElementIds(2);

  private _nextImageRelId(): string {
    return `rId${this.images.length + 2}`;
  }

  addImage(opts: PptxImageOptions): unknown {
    const buffer = decodeInlinePng(opts.data);
    const rId = this._nextImageRelId();
    this.images.push(buffer);
    this.elements.push({ kind: 'image', rId, xml: imageElement(opts, rId, this.ids) });
    return this;
  }

  addShape(shapeType: unknown, opts: Record<string, unknown>): unknown {
    const prst = shapeType === 'roundRect' ? 'roundRect' : shapeType === 'rect' ? 'rect' : String(shapeType);
    this.elements.push({ kind: 'shape', xml: shapeElement(prst, toShapeOptions(opts), this.ids) });
    return this;
  }

  addText(text: string, opts: Record<string, unknown>): unknown {
    this.elements.push({ kind: 'text', xml: textElement(text, toTextOptions(opts), this.ids) });
    return this;
  }

  addTable(rows: Array<Array<string | PptxTableCell>>, opts: PptxTableOptions = {}): unknown {
    this.elements.push({ kind: 'table', xml: tableElement(rows, opts, this.ids) });
    return this;
  }

  toXml(index: number): string {
    const shapeTree = this.elements.map((element) => element.xml).join('');
    const background = this.background
      ? `<p:bg><p:bgPr><a:solidFill>${colorXml(this.background.color, 'FFFFFF')}</a:solidFill><a:effectLst/></p:bgPr></p:bg>`
      : '';
    return xmlDocument(
      `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
        `<p:cSld>${background}<p:spTree>` +
        `<p:nvGrpSpPr><p:cNvPr id="1" name="Slide ${index + 1}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
        `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
        shapeTree +
        `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`
    );
  }
}

function themeXml(): string {
  const accent = ['3B82F6', '14B8A6', 'F97316', '8B5CF6', 'EC4899', '84CC16'];
  return xmlDocument(
    `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Konoha">` +
      `<a:themeElements><a:clrScheme name="Konoha">` +
      `<a:dk1><a:srgbClr val="1E293B"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>` +
      `<a:dk2><a:srgbClr val="0F172A"/></a:dk2><a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>` +
      accent.map((value, index) => `<a:accent${index + 1}><a:srgbClr val="${value}"/></a:accent${index + 1}>`).join('') +
      `<a:hlink><a:srgbClr val="3B82F6"/></a:hlink><a:folHlink><a:srgbClr val="8B5CF6"/></a:folHlink>` +
      `</a:clrScheme>` +
      `<a:fontScheme name="Konoha"><a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
      `<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>` +
      `<a:fmtScheme name="Konoha">` +
      `<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
      `<a:solidFill><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:solidFill>` +
      `<a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill></a:fillStyleLst>` +
      `<a:lnStyleLst><a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>` +
      `<a:ln w="25400" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>` +
      `<a:ln w="38100" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst>` +
      `<a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst>` +
      `<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>` +
      `<a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/></a:schemeClr></a:solidFill>` +
      `<a:solidFill><a:schemeClr val="phClr"><a:shade val="90000"/></a:schemeClr></a:solidFill></a:bgFillStyleLst>` +
      `</a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`
  );
}

function emptyShapeTree(name: string): string {
  return (
    `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name="${name}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>`
  );
}

export class Presentation implements PptxInstanceLike {
  layout = 'LAYOUT_WIDE';
  author = 'Konoha';
  company = '';
  title = '';
  subject = '';
  readonly ShapeType = { roundRect: 'roundRect', rect: 'rect' };
  private readonly slides: Slide[] = [];

  addSlide(): PptxSlideLike {
    const slide = new Slide();
    this.slides.push(slide);
    return slide;
  }

  private _contentTypes(): string {
    return typesDocument([
      contentOverride('/ppt/presentation.xml', `${CT_PREFIX}.presentationml.presentation.main+xml`),
      contentOverride('/ppt/slideMasters/slideMaster1.xml', `${CT_PREFIX}.presentationml.slideMaster+xml`),
      contentOverride('/ppt/slideLayouts/slideLayout1.xml', `${CT_PREFIX}.presentationml.slideLayout+xml`),
      contentOverride('/ppt/theme/theme1.xml', `${CT_PREFIX}.theme+xml`),
      contentOverride('/ppt/presProps.xml', `${CT_PREFIX}.presentationml.presProps+xml`),
      contentOverride('/ppt/viewProps.xml', `${CT_PREFIX}.presentationml.viewProps+xml`),
      contentOverride('/ppt/tableStyles.xml', `${CT_PREFIX}.presentationml.tableStyles+xml`),
      ...this.slides.map((_slide, index) =>
        contentOverride(`/ppt/slides/slide${index + 1}.xml`, `${CT_PREFIX}.presentationml.slide+xml`)
      ),
      contentOverride('/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'),
      contentOverride('/docProps/app.xml', `${CT_PREFIX}.extended-properties+xml`)
    ]);
  }

  private _packageRels(): string {
    return relationshipsDocument([
      officeRelationship('rId1', 'officeDocument', 'ppt/presentation.xml'),
      relationship('rId2', REL_CORE_PROPS, 'docProps/core.xml'),
      officeRelationship('rId3', 'extended-properties', 'docProps/app.xml')
    ]);
  }

  private _coreProps(): string {
    return xmlDocument(
      `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
        `<dc:title>${escapeXml(this.title)}</dc:title><dc:subject>${escapeXml(this.subject)}</dc:subject>` +
        `<dc:creator>${escapeXml(this.author || 'Konoha')}</dc:creator>` +
        `<cp:lastModifiedBy>${escapeXml(this.author || 'Konoha')}</cp:lastModifiedBy>` +
        `</cp:coreProperties>`
    );
  }

  private _appProps(): string {
    const company = this.company ? `<Company>${escapeXml(this.company)}</Company>` : '';
    return xmlDocument(
      `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">` +
        `<Application>Konoha</Application>${company}` +
        `<PresentationFormat>Widescreen</PresentationFormat><Slides>${this.slides.length}</Slides></Properties>`
    );
  }

  private _presentationXml(slideRelBase: number): string {
    return xmlDocument(
      `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">` +
        `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
        `<p:sldIdLst>${this.slides
          .map((_slide, index) => `<p:sldId id="${256 + index}" r:id="rId${slideRelBase + index}"/>`)
          .join('')}</p:sldIdLst>` +
        `<p:sldSz cx="${SLIDE_WIDTH_EMU}" cy="${SLIDE_HEIGHT_EMU}" type="screen16x9"/>` +
        `<p:notesSz cx="6858000" cy="9144000"/></p:presentation>`
    );
  }

  private _presentationRels(ids: Record<string, number>): string {
    const slideRelationships = this.slides.map((_slide, index) =>
      officeRelationship(`rId${ids.slideRelBase + index}`, 'slide', `slides/slide${index + 1}.xml`)
    );
    return relationshipsDocument([
      officeRelationship('rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'),
      ...slideRelationships,
      officeRelationship(`rId${ids.themeRelId}`, 'theme', 'theme/theme1.xml'),
      officeRelationship(`rId${ids.presPropsRelId}`, 'presProps', 'presProps.xml'),
      officeRelationship(`rId${ids.viewPropsRelId}`, 'viewProps', 'viewProps.xml'),
      officeRelationship(`rId${ids.tableStylesRelId}`, 'tableStyles', 'tableStyles.xml')
    ]);
  }

  private _slideMasterXml(): string {
    return xmlDocument(
      `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
        `<p:cSld>${emptyShapeTree('Slide Master')}</p:cSld>` +
        `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
        `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`
    );
  }

  private _slideLayoutXml(): string {
    return xmlDocument(
      `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">` +
        `<p:cSld name="Blank">${emptyShapeTree('Blank Layout')}</p:cSld>` +
        `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`
    );
  }

  private _slideEntries(): ZipEntry[] {
    const entries: ZipEntry[] = [];
    let mediaIndex = 1;
    this.slides.forEach((slide, index) => {
      entries.push({ name: `ppt/slides/slide${index + 1}.xml`, data: slide.toXml(index) });
      const rels = [officeRelationship('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml')];
      slide.images.forEach((buffer, imageIndex) => {
        const mediaName = `image${mediaIndex++}.png`;
        rels.push(officeRelationship(`rId${imageIndex + 2}`, 'image', `../media/${mediaName}`));
        entries.push({ name: `ppt/media/${mediaName}`, data: buffer });
      });
      entries.push({ name: `ppt/slides/_rels/slide${index + 1}.xml.rels`, data: relationshipsDocument(rels) });
    });
    return entries;
  }

  toBuffer(): Buffer {
    if (this.slides.length === 0) throw new Error('A presentation needs at least one slide');
    const slideRelBase = 2;
    const themeRelId = slideRelBase + this.slides.length;
    const presPropsRelId = themeRelId + 1;
    const viewPropsRelId = presPropsRelId + 1;
    const tableStylesRelId = viewPropsRelId + 1;
    const ids = { slideRelBase, themeRelId, presPropsRelId, viewPropsRelId, tableStylesRelId };

    return buildZip([
      { name: '[Content_Types].xml', data: this._contentTypes() },
      { name: '_rels/.rels', data: this._packageRels() },
      { name: 'docProps/core.xml', data: this._coreProps() },
      { name: 'docProps/app.xml', data: this._appProps() },
      { name: 'ppt/presentation.xml', data: this._presentationXml(slideRelBase) },
      { name: 'ppt/_rels/presentation.xml.rels', data: this._presentationRels(ids) },
      { name: 'ppt/slideMasters/slideMaster1.xml', data: this._slideMasterXml() },
      {
        name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
        data: relationshipsDocument([
          officeRelationship('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'),
          officeRelationship('rId2', 'theme', '../theme/theme1.xml')
        ])
      },
      { name: 'ppt/slideLayouts/slideLayout1.xml', data: this._slideLayoutXml() },
      {
        name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
        data: relationshipsDocument([officeRelationship('rId1', 'slideMaster', '../slideMasters/slideMaster1.xml')])
      },
      { name: 'ppt/theme/theme1.xml', data: themeXml() },
      {
        name: 'ppt/presProps.xml',
        data: xmlDocument(
          '<p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'
        )
      },
      {
        name: 'ppt/viewProps.xml',
        data: xmlDocument(
          '<p:viewPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>'
        )
      },
      {
        name: 'ppt/tableStyles.xml',
        data: xmlDocument('<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>')
      },
      ...this._slideEntries()
    ]);
  }

  async writeFile(opts: { fileName: string }): Promise<void> {
    if (!opts || !opts.fileName) throw new Error('pptx writeFile needs a fileName');
    fs.writeFileSync(opts.fileName, this.toBuffer());
  }
}

export function createPresentation(): Presentation {
  return new Presentation();
}
