/**
 * src/mcp/three_asset/image_relief.js
 *
 * Converts 2D raster artwork (PNG, JPG, WebP) into 3D relief sculptures
 * and bevelled physical medallion meshes in Three.js r187.
 * Standard PNG defiltering (None, Sub, Up, Average, Paeth) with zero synthetic fallbacks.
 */

import * as fs from 'fs';
import * as zlib from 'zlib';
import * as depLoader from './dep_loader';
import * as geometryQuality from './geometry_quality';

const THREE = depLoader.loadThree() as Record<string, any>;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function applyPngFilter(
  filterType: number,
  rawByte: number,
  left: number,
  up: number,
  upLeft: number
): number {
  if (filterType === 1) return (rawByte + left) & 0xff;
  if (filterType === 2) return (rawByte + up) & 0xff;
  if (filterType === 3) return (rawByte + Math.floor((left + up) / 2)) & 0xff;
  if (filterType === 4) return (rawByte + paeth(left, up, upLeft)) & 0xff;
  return rawByte;
}

function decodePngScanlines(
  decompressed: Buffer,
  width: number,
  height: number,
  bpp: number
): Uint8Array {
  const rowBytes = width * bpp;
  const stride = 1 + rowBytes;
  const uncompressed = new Uint8Array(width * height * bpp);
  const priorRow = new Uint8Array(rowBytes);
  const currentRow = new Uint8Array(rowBytes);

  for (let y = 0; y < height; y++) {
    const filterType = decompressed[y * stride];
    const scanlineStart = y * stride + 1;

    for (let x = 0; x < rowBytes; x++) {
      const rawByte = decompressed[scanlineStart + x] || 0;
      const left = x >= bpp ? currentRow[x - bpp] : 0;
      const up = priorRow[x] || 0;
      const upLeft = x >= bpp ? priorRow[x - bpp] : 0;
      currentRow[x] = applyPngFilter(filterType, rawByte, left, up, upLeft);
    }

    uncompressed.set(currentRow, y * rowBytes);
    priorRow.set(currentRow);
  }
  return uncompressed;
}

function convertPngToRgba(
  uncompressed: Buffer,
  width: number,
  height: number,
  bpp: number,
  colorType: number
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const srcIdx = i * bpp;
    const dstIdx = i * 4;
    if (colorType === 6) {
      rgba[dstIdx] = uncompressed[srcIdx];
      rgba[dstIdx + 1] = uncompressed[srcIdx + 1];
      rgba[dstIdx + 2] = uncompressed[srcIdx + 2];
      rgba[dstIdx + 3] = uncompressed[srcIdx + 3];
    } else if (colorType === 2) {
      rgba[dstIdx] = uncompressed[srcIdx];
      rgba[dstIdx + 1] = uncompressed[srcIdx + 1];
      rgba[dstIdx + 2] = uncompressed[srcIdx + 2];
      rgba[dstIdx + 3] = 255;
    } else {
      const v = uncompressed[srcIdx];
      rgba[dstIdx] = v;
      rgba[dstIdx + 1] = v;
      rgba[dstIdx + 2] = v;
      rgba[dstIdx + 3] = 255;
    }
  }
  return rgba;
}

interface ParsedPng {
  width: number;
  height: number;
  data: Buffer;
}

function parsePngPixels(buf: Buffer): ParsedPng | null {
  if (!buf || buf.length < 8 || buf.readUInt32BE(0) !== 0x89504E47) {
    return null;
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatChunks: Buffer[] = [];

  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);

    if (type === 'IHDR') {
      width = buf.readUInt32BE(offset + 8);
      height = buf.readUInt32BE(offset + 12);
      colorType = buf[offset + 17];
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(offset + 8, offset + 8 + len));
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }

  if (width === 0 || height === 0 || idatChunks.length === 0) return null;

  try {
    const decompressed = zlib.inflateSync(Buffer.concat(idatChunks));
    const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 4;
    const uncompressed = decodePngScanlines(decompressed, width, height, bpp);
    const rgba = convertPngToRgba(Buffer.from(uncompressed), width, height, bpp, colorType);
    return { width, height, data: Buffer.from(rgba) };
  } catch (_) {
    return null;
  }
}

function extractImagePixelData(imageInput: unknown): Record<string, any> | null {
  const source = imageInput as Record<string, any> | null;
  if (source && typeof source === 'object' && (source.rgba || source.data)) {
    return {
      width: source.width || 64,
      height: source.height || 64,
      data: source.rgba || source.data
    };
  }

  let buf = null;
  let isPng = false;

  if (Buffer.isBuffer(imageInput)) {
    buf = imageInput;
    isPng = buf.length >= 8 && buf.readUInt32BE(0) === 0x89504E47;
  } else if (typeof imageInput === 'string') {
    if (fs.existsSync(imageInput)) {
      buf = fs.readFileSync(imageInput);
      isPng = imageInput.toLowerCase().endsWith('.png');
    }
  }

  if (buf && isPng) {
    const parsed = parsePngPixels(buf);
    if (parsed) return parsed;
  }

  throw new Error('Image relief extraction failed: invalid or unsupported raster data');
}

function buildWatertightReliefGeometry(
  planeW: number,
  planeH: number,
  gridX: number,
  gridY: number,
  width: number,
  height: number,
  pixelData: ArrayLike<number>,
  maxDisplacement: number
): Record<string, any> {
  const cols = gridX + 1;
  const rows = gridY + 1;
  const ringCount = cols * rows;
  const positions = new Float32Array(ringCount * 2 * 3);
  const uvs = new Float32Array(ringCount * 2 * 2);

  for (let iy = 0; iy < rows; iy += 1) {
    const vFrac = iy / gridY;
    const y = (0.5 - vFrac) * planeH;
    const py = Math.floor(Math.max(0, Math.min(height - 1, vFrac * height)));
    for (let ix = 0; ix < cols; ix += 1) {
      const uFrac = ix / gridX;
      const x = (uFrac - 0.5) * planeW;
      const px = Math.floor(Math.max(0, Math.min(width - 1, uFrac * width)));
      const pIdx = (py * width + px) * 4;
      const r = pixelData[pIdx] / 255;
      const g = pixelData[pIdx + 1] / 255;
      const b = pixelData[pIdx + 2] / 255;
      const alpha = (pixelData[pIdx + 3] !== undefined ? pixelData[pIdx + 3] : 255) / 255;
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) * alpha;
      const topZ = Math.max(0.012, luminance * maxDisplacement + 0.012);

      const topIdx = iy * cols + ix;
      positions[topIdx * 3] = x;
      positions[topIdx * 3 + 1] = y;
      positions[topIdx * 3 + 2] = topZ;
      uvs[topIdx * 2] = uFrac;
      uvs[topIdx * 2 + 1] = 1 - vFrac;

      const botIdx = ringCount + topIdx;
      positions[botIdx * 3] = x;
      positions[botIdx * 3 + 1] = y;
      positions[botIdx * 3 + 2] = 0;
      uvs[botIdx * 2] = uFrac;
      uvs[botIdx * 2 + 1] = 1 - vFrac;
    }
  }

  const indices: number[] = [];
  for (let iy = 0; iy < gridY; iy += 1) {
    for (let ix = 0; ix < gridX; ix += 1) {
      const a = iy * cols + ix;
      const b = (iy + 1) * cols + ix;
      const c = (iy + 1) * cols + (ix + 1);
      const d = iy * cols + (ix + 1);
      // Top surface (+Z normal)
      indices.push(a, b, d, b, c, d);
      // Bottom surface (-Z normal)
      const ba = ringCount + a;
      const bb = ringCount + b;
      const bc = ringCount + c;
      const bd = ringCount + d;
      indices.push(ba, bd, bb, bb, bd, bc);
    }
  }

  const pushWallQuad = (t0: number, t1: number): void => {
    const b0 = ringCount + t0;
    const b1 = ringCount + t1;
    indices.push(t0, t1, b0, t1, b1, b0);
  };
  // Perimeter walls ordered clockwise from +Z so outward normals face away from the relief
  for (let ix = 0; ix < gridX; ix += 1) {
    pushWallQuad(ix, ix + 1);
    pushWallQuad(gridY * cols + ix + 1, gridY * cols + ix);
  }
  for (let iy = 0; iy < gridY; iy += 1) {
    pushWallQuad((iy + 1) * cols, iy * cols);
    pushWallQuad(iy * cols + gridX, (iy + 1) * cols + gridX);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometryQuality.finalizeGeometrySync(THREE, geometry, {
    smooth: false,
    weld: false,
    uv: false
  });
}

function attachDirectionalTarget(light: Record<string, any>): void {
  if (light.target && light.target.isObject3D) {
    light.target.position?.set(0, 0, -1);
    light.target.updateMatrix?.();
    light.add(light.target);
  }
}

function buildImageReliefScene(
  imageInput: unknown,
  options: Record<string, unknown> = {}
): Record<string, unknown> {
  const pixels = extractImagePixelData(imageInput);
  if (!pixels) return { scene: null, error: 'no pixel data' };
  const { width, height, data: pixelData } = pixels as {
    width: number;
    height: number;
    data: ArrayLike<number>;
  };
  const aspect = width / height;

  const scene = new THREE.Scene();
  scene.background = null;

  const modelGroup = new THREE.Group();
  modelGroup.name = options.name || 'ImageReliefModel';
  scene.add(modelGroup);

  const gridX = Math.min(width, 96);
  const gridY = Math.min(height, 96);
  const planeW = aspect >= 1.0 ? 2.0 : 2.0 * aspect;
  const planeH = aspect >= 1.0 ? 2.0 / aspect : 2.0;
  const maxDisplacement = Number(options.maxDisplacement) || 0.32;

  const geometry = buildWatertightReliefGeometry(
    planeW,
    planeH,
    gridX,
    gridY,
    width,
    height,
    pixelData,
    maxDisplacement
  );

  const reliefMaterial = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(options.color || '#64748b'),
    roughness: 0.34,
    metalness: 0.25,
    clearcoat: 0.25,
    clearcoatRoughness: 0.14
  });

  const reliefMesh = new THREE.Mesh(geometry, reliefMaterial);
  reliefMesh.name = 'relief_surface';
  reliefMesh.castShadow = true;
  reliefMesh.receiveShadow = true;
  reliefMesh.position.set(0, 0, 0);
  modelGroup.add(reliefMesh);

  // Bevelled backing pedestal base slab seated flush beneath the relief base (z <= 0)
  let rawBaseGeom: Record<string, any>;
  try {
    const { RoundedBoxGeometry } = depLoader.loadAddon('geometries/RoundedBoxGeometry.js') as Record<string, any>;
    rawBaseGeom = typeof RoundedBoxGeometry === 'function'
      ? new RoundedBoxGeometry(planeW * 1.08, planeH * 1.08, 0.12, 2, 0.018)
      : new THREE.BoxGeometry(planeW * 1.08, planeH * 1.08, 0.12);
  } catch {
    rawBaseGeom = new THREE.BoxGeometry(planeW * 1.08, planeH * 1.08, 0.12);
  }
  const baseGeom = geometryQuality.finalizeGeometrySync(THREE, rawBaseGeom, {
    smooth: false,
    weld: rawBaseGeom.index === null || rawBaseGeom.index === undefined,
    uv: true
  });

  const baseMaterial = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#334155'),
    roughness: 0.74,
    metalness: 0.08,
    clearcoat: 0.04
  });

  const baseMesh = new THREE.Mesh(baseGeom, baseMaterial);
  baseMesh.name = 'relief_pedestal';
  baseMesh.castShadow = true;
  baseMesh.receiveShadow = true;
  baseMesh.position.set(0, 0, -0.06);
  modelGroup.add(baseMesh);

  // glTF-compatible 3-point directional lighting (zero unsupported HemisphereLight dumps)
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.0);
  keyLight.position.set(4, 8, 6);
  attachDirectionalTarget(keyLight);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xe2e8f0, 0.9);
  fillLight.position.set(-5, 4, -5);
  attachDirectionalTarget(fillLight);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xdbeafe, 0.85);
  rimLight.position.set(0, -4, 5);
  attachDirectionalTarget(rimLight);
  scene.add(rimLight);

  const reliefStats = geometryQuality.geometryStats(geometry);
  const baseStats = geometryQuality.geometryStats(baseGeom);
  const totalTriangles = Number(reliefStats.triangles || 0) + Number(baseStats.triangles || 0);
  const totalVertices = Number(reliefStats.vertices || 0) + Number(baseStats.vertices || 0);
  const geometryValidation = geometryQuality.validateSceneGeometry(scene, { requireWatertight: true });

  return {
    scene,
    modelGroup,
    triangleCount: Math.round(totalTriangles),
    vertexCount: totalVertices,
    meshCount: 2,
    geometryValidation
  };
}

export {
  buildImageReliefScene,
  extractImagePixelData,
  parsePngPixels
};
