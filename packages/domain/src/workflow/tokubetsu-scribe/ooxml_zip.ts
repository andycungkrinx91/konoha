/**
 * Zero-dependency OOXML package primitives: a deterministic ZIP writer plus the
 * XML text helpers shared by the native `.xlsx` and `.pptx` writers.
 *
 * The writer emits stored/deflated entries with `node:zlib` only, so a document
 * build never loads a third-party archive library into the host process.
 */

import { deflateRawSync } from 'node:zlib';

export interface ZipEntry {
  /** Archive path with forward slashes, for example `xl/worksheets/sheet1.xml`. */
  name: string;
  /** UTF-8 payload. Strings are encoded once here, buffers pass through. */
  data: string | Buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface DosTimestamp {
  time: number;
  date: number;
}

function toDosTimestamp(when: Date): DosTimestamp {
  const year = Math.max(1980, when.getFullYear());
  return {
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate()
  };
}

interface LocalRecord {
  name: Buffer;
  data: Buffer;
  deflated: boolean;
  crc: number;
  compressedSize: number;
  offset: number;
}

function deflateEntry(payload: Buffer): { data: Buffer; deflated: boolean } {
  const deflated = deflateRawSync(payload, { level: 9 });
  return deflated.length < payload.length
    ? { data: deflated, deflated: true }
    : { data: payload, deflated: false };
}

type HeaderPart =
  | 'localSignature'
  | 'centralSignature'
  | 'madeBy'
  | 'version'
  | 'flags'
  | 'method'
  | 'time'
  | 'date'
  | 'crc'
  | 'compressedSize'
  | 'size'
  | 'nameLength'
  | 'extraLength'
  | 'commentLength'
  | 'diskLength'
  | 'internalAttributes'
  | 'externalAttributes'
  | 'offset';

const LOCAL_LAYOUT: ReadonlyArray<readonly [HeaderPart, 2 | 4]> = [
  ['localSignature', 4],
  ['version', 2],
  ['flags', 2],
  ['method', 2],
  ['time', 2],
  ['date', 2],
  ['crc', 4],
  ['compressedSize', 4],
  ['size', 4],
  ['nameLength', 2],
  ['extraLength', 2]
];

const CENTRAL_LAYOUT: ReadonlyArray<readonly [HeaderPart, 2 | 4]> = [
  ['centralSignature', 4],
  ['madeBy', 2],
  ['version', 2],
  ['flags', 2],
  ['method', 2],
  ['time', 2],
  ['date', 2],
  ['crc', 4],
  ['compressedSize', 4],
  ['size', 4],
  ['nameLength', 2],
  ['extraLength', 2],
  ['commentLength', 2],
  ['diskLength', 2],
  ['internalAttributes', 2],
  ['externalAttributes', 4],
  ['offset', 4]
];

function headerPartValue(part: HeaderPart, record: LocalRecord, stamp: DosTimestamp): number {
  switch (part) {
    case 'localSignature':
      return 0x04034b50;
    case 'centralSignature':
      return 0x02014b50;
    case 'madeBy':
      return 0x031e;
    case 'version':
      return 20;
    case 'flags':
      return 0x0800;
    case 'method':
      return record.deflated ? 8 : 0;
    case 'time':
      return stamp.time;
    case 'date':
      return stamp.date;
    case 'crc':
      return record.crc;
    case 'compressedSize':
      return record.compressedSize;
    case 'size':
      return record.data.length;
    case 'nameLength':
      return record.name.length;
    case 'offset':
      return record.offset;
    case 'extraLength':
    case 'commentLength':
    case 'diskLength':
    case 'internalAttributes':
    case 'externalAttributes':
      return 0;
  }
}

function assembleHeader(
  record: LocalRecord,
  stamp: DosTimestamp,
  layout: ReadonlyArray<readonly [HeaderPart, 2 | 4]>
): Buffer {
  const header = Buffer.alloc(layout.reduce((total, [, width]) => total + width, 0));
  let offset = 0;
  for (const [part, width] of layout) {
    const value = headerPartValue(part, record, stamp);
    if (width === 2) header.writeUInt16LE(value, offset);
    else header.writeUInt32LE(value, offset);
    offset += width;
  }
  return header;
}

function buildLocalHeader(record: LocalRecord, stamp: DosTimestamp): Buffer {
  return assembleHeader(record, stamp, LOCAL_LAYOUT);
}

function buildCentralHeader(record: LocalRecord, stamp: DosTimestamp): Buffer {
  return assembleHeader(record, stamp, CENTRAL_LAYOUT);
}

export function buildZip(entries: readonly ZipEntry[], when: Date = new Date()): Buffer {
  const stamp = toDosTimestamp(when);
  const chunks: Buffer[] = [];
  const records: LocalRecord[] = [];
  let offset = 0;

  for (const entry of entries) {
    if (!entry.name || entry.name.startsWith('/') || entry.name.includes('..')) {
      throw new Error(`ZIP entry name rejected: ${entry.name}`);
    }
    const payload = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = deflateEntry(payload);
    const record: LocalRecord = {
      name: Buffer.from(entry.name, 'utf8'),
      data: payload,
      deflated: compressed.deflated,
      crc: crc32(payload),
      compressedSize: compressed.data.length,
      offset
    };
    const header = buildLocalHeader(record, stamp);
    chunks.push(header, record.name, compressed.data);
    records.push(record);
    offset += header.length + record.name.length + compressed.data.length;
  }

  const centralStart = offset;
  let centralSize = 0;
  for (const record of records) {
    const header = buildCentralHeader(record, stamp);
    chunks.push(header, record.name);
    centralSize += header.length + record.name.length;
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(records.length, 8);
  end.writeUInt16LE(records.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20);
  chunks.push(end);

  return Buffer.concat(chunks);
}

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;'
};

/** Escape text for XML content and attribute values alike. */
export function escapeXml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[&<>"']/g, (char) => XML_ESCAPES[char]);
}

/** Escape a value for an XML attribute (same rules, no control characters). */
export function xmlAttr(value: unknown): string {
  return escapeXml(value).replace(/[\r\n\t]/g, ' ');
}

/** Wrap a body in the OOXML XML declaration and a namespace-bearing root. */
export function xmlDocument(root: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${root}`;
}

/** Fixed-width byte length of a string in UTF-8, used for footers and names. */
export function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}
