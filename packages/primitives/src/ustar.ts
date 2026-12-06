export interface TarFileEntry {
  name: string;
  data: Uint8Array;
}

const TAR_MTIME = 0;

function _octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, '0')}\0`;
}

function _encodeUtf8(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        i += 1;
        continue;
      }
      out.push(0xef, 0xbf, 0xbd);
    } else if (code >= 0xd800 && code <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd);
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return Uint8Array.from(out);
}

function _decodeUtf8(bytes: Uint8Array): string {
  const parts: string[] = [];
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      parts.push(String.fromCharCode(b0));
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length && (bytes[i + 1] & 0xc0) === 0x80) {
      const cp = ((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f);
      parts.push(cp >= 0x80 ? String.fromCharCode(cp) : '\ufffd');
      i += 2;
    } else if (
      (b0 & 0xf0) === 0xe0 &&
      i + 2 < bytes.length &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80
    ) {
      const cp = ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
      parts.push(cp >= 0x800 && (cp < 0xd800 || cp > 0xdfff) ? String.fromCharCode(cp) : '\ufffd');
      i += 3;
    } else if (
      (b0 & 0xf8) === 0xf0 &&
      i + 3 < bytes.length &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80 &&
      (bytes[i + 3] & 0xc0) === 0x80
    ) {
      const cp =
        ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
      if (cp >= 0x10000 && cp <= 0x10ffff) {
        const adj = cp - 0x10000;
        parts.push(String.fromCharCode(0xd800 | (adj >> 10), 0xdc00 | (adj & 0x3ff)));
      } else {
        parts.push('\ufffd');
      }
      i += 4;
    } else {
      parts.push('\ufffd');
      i += 1;
    }
  }
  return parts.join('');
}

function _writeBytes(buf: Uint8Array, offset: number, bytes: Uint8Array, maxLen = bytes.length): void {
  const len = Math.min(bytes.length, maxLen, buf.length - offset);
  buf.set(bytes.subarray(0, len), offset);
}

function _writeAscii(buf: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length && offset + i < buf.length; i += 1) {
    buf[offset + i] = text.charCodeAt(i) & 0x7f;
  }
}

function _header(name: string, size: number, typeflag: string): Uint8Array {
  const buf = new Uint8Array(512);
  _writeBytes(buf, 0, _encodeUtf8(name.slice(0, 100)), 100);
  _writeAscii(buf, 100, _octal(0o644, 8));
  _writeAscii(buf, 108, _octal(0, 8));
  _writeAscii(buf, 116, _octal(0, 8));
  _writeAscii(buf, 124, _octal(size, 12));
  // Fixed mtime: mtime is metadata, not content. Embedding Date.now() makes
  // the archive hash differ per build and breaks published-sha256 verification.
  _writeAscii(buf, 136, _octal(TAR_MTIME, 12));
  _writeAscii(buf, 148, '        ');
  _writeAscii(buf, 156, typeflag);
  _writeAscii(buf, 257, 'ustar\0');
  _writeAscii(buf, 265, '00');
  let sum = 0;
  for (const byte of buf) sum += byte;
  _writeAscii(buf, 148, `${sum.toString(8).padStart(6, '0')}\0 `);
  return buf;
}

function _pad(buf: Uint8Array): Uint8Array {
  const rem = buf.length % 512;
  if (rem === 0) return buf;
  const out = new Uint8Array(buf.length + (512 - rem));
  out.set(buf, 0);
  return out;
}

function _concat(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Serializes file entries into a deterministic USTAR archive (GNU `@LongLink` for paths > 100 bytes).
 */
export function createTar(files: readonly TarFileEntry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const file of files) {
    const nameBytes = _encodeUtf8(file.name);
    if (nameBytes.length > 100) {
      const longName = new Uint8Array(nameBytes.length + 1);
      longName.set(nameBytes, 0);
      parts.push(_header('././@LongLink', longName.length, 'L'), _pad(longName));
    }
    parts.push(_header(file.name, file.data.length, '0'), _pad(file.data));
  }
  parts.push(new Uint8Array(1024));
  return _concat(parts);
}

function _readString(buf: Uint8Array, start: number, len: number): string {
  const slice = buf.subarray(start, start + len);
  const end = slice.indexOf(0);
  return _decodeUtf8(slice.subarray(0, end === -1 ? slice.length : end));
}

/**
 * Extracts file entries from a USTAR archive, resolving GNU `@LongLink` names when present.
 */
export function readTar(tar: Uint8Array): TarFileEntry[] {
  const entries: TarFileEntry[] = [];
  let offset = 0;
  let pendingName: string | null = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const size = parseInt(_readString(header, 124, 12).trim() || '0', 8);
    const typeflag = String.fromCharCode(header[156]);
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (typeflag === 'L') {
      pendingName = _readString(data, 0, data.length);
      continue;
    }
    if (typeflag === '5') continue;
    if (typeflag !== '0' && typeflag !== '\0') continue;

    const name = pendingName || _readString(header, 0, 100);
    pendingName = null;
    entries.push({ name, data });
  }
  return entries;
}
