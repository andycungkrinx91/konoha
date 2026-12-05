/**
 * inspect_glb.ts
 * Validates binary structure, header magic, version, and chunk layout of GLB files.
 */

interface GlbHeader {
  magic: number;
  version: number;
  totalLength: number;
}

interface GlbChunk {
  type: string;
  length: number;
  offset: number;
}

const GLB_MAGIC = 0x46546C67; // "glTF"
const CHUNK_TYPE_JSON = 0x4E4F534A; // "JSON"
const CHUNK_TYPE_BIN = 0x004E4942; // "BIN"

function parseGlbHeader(buffer: Buffer): GlbHeader {
  if (buffer.length < 12) {
    throw new Error('Buffer smaller than minimum GLB header (12 bytes)');
  }

  const magic = buffer.readUInt32LE(0);
  const version = buffer.readUInt32LE(4);
  const totalLength = buffer.readUInt32LE(8);

  if (magic !== GLB_MAGIC) {
    throw new Error(`Invalid GLB magic header: 0x${magic.toString(16)} (expected 0x46546C67)`);
  }

  if (version !== 2) {
    throw new Error(`Unsupported GLB version: ${version} (expected 2)`);
  }

  return { magic, version, totalLength };
}

function parseChunks(buffer: Buffer): GlbChunk[] {
  const chunks: GlbChunk[] = [];
  let offset = 12;

  while (offset < buffer.length) {
    if (offset + 8 > buffer.length) {
      throw new Error(`Incomplete chunk header at offset ${offset}`);
    }

    const chunkLength = buffer.readUInt32LE(offset);
    const chunkType = buffer.readUInt32LE(offset + 4);
    offset += 8;

    chunks.push({
      type: chunkType === CHUNK_TYPE_JSON ? 'JSON' : (chunkType === CHUNK_TYPE_BIN ? 'BIN' : `0x${chunkType.toString(16)}`),
      length: chunkLength,
      offset: offset - 8
    });

    offset += chunkLength;
  }

  return chunks;
}

function runSelfTest(): void {
  // Construct a minimal valid GLB buffer in memory
  const jsonText = JSON.stringify({ asset: { version: '2.0', generator: 'Konoha-Yamanaka-Spatial' } });
  const jsonByteLength = Buffer.byteLength(jsonText, 'utf8');
  // 4-byte alignment padding with spaces (0x20)
  const paddingBytes = (4 - (jsonByteLength % 4)) % 4;
  const totalChunkLength = jsonByteLength + paddingBytes;

  const totalGlbLength = 12 + 8 + totalChunkLength;
  const glbBuffer = Buffer.alloc(totalGlbLength);

  // GLB Header
  glbBuffer.writeUInt32LE(GLB_MAGIC, 0);
  glbBuffer.writeUInt32LE(2, 4);
  glbBuffer.writeUInt32LE(totalGlbLength, 8);

  // JSON Chunk Header
  glbBuffer.writeUInt32LE(totalChunkLength, 12);
  glbBuffer.writeUInt32LE(CHUNK_TYPE_JSON, 16);

  // Write JSON content and spaces
  glbBuffer.write(jsonText, 20, jsonByteLength, 'utf8');
  for (let i = 0; i < paddingBytes; i++) {
    glbBuffer.writeUInt8(0x20, 20 + jsonByteLength + i);
  }

  const header = parseGlbHeader(glbBuffer);
  const chunks = parseChunks(glbBuffer);

  if (header.version !== 2 || chunks.length === 0 || chunks[0].type !== 'JSON') {
    console.error('Self-test validation failed:', { header, chunks });
    process.exit(1);
  }

  console.log(`GLB Inspector self-test passed: Version=${header.version}, Chunks=${chunks.length}.`);
}

if (require.main === module) {
  runSelfTest();
}

module.exports = { parseGlbHeader, parseChunks, runSelfTest };
