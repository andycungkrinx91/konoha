/**
 * Headless Three.js Multi-Format Exporter.
 * Supports GLB, GLTF, OBJ, STL, and PLY with binary glTF 2.0 header validation.
 */

import * as fs from 'fs';
import * as path from 'path';
import { ensureHeadlessShim } from './headless_shim';
import * as depLoader from './dep_loader';
import * as geometryQuality from './geometry_quality';

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function getGLTFExporter(): Promise<unknown> {
  ensureHeadlessShim();
  try {
    // three's addons ship no type declarations; resolved at runtime by design.
    const mod = (await import('three/addons/exporters/GLTFExporter.js' as string)) as Record<string, any>;
    return mod.GLTFExporter;
  } catch {
    const mod = depLoader.loadAddon('exporters/GLTFExporter.js') as Record<string, any>;
    return mod.GLTFExporter;
  }
}

function validateGlbHeader(
  buffer: Buffer
): { magic: string; version: number; length: number } {
  if (!buffer || buffer.byteLength < 20) {
    throw new Error(`Invalid GLB file size: ${buffer ? buffer.byteLength : 0} bytes (expected >= 20)`);
  }

  const magic = buffer.toString('utf8', 0, 4);
  if (magic !== 'glTF') {
    throw new Error(`Invalid GLB magic bytes: expected 'glTF', got '${magic}'`);
  }

  const version = buffer.readUInt32LE(4);
  if (version !== 2) {
    throw new Error(`Unsupported glTF binary version: expected 2, got ${version}`);
  }

  const declaredLength = buffer.readUInt32LE(8);
  if (declaredLength !== buffer.byteLength) {
    throw new Error(`GLB header length mismatch: header declared ${declaredLength}, actual is ${buffer.byteLength}`);
  }

  return { magic, version, length: declaredLength };
}

async function exportScene(
  scene: Record<string, any>,
  outputPath: string,
  options: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const geometryValidation = typeof scene?.traverse === 'function'
    ? geometryQuality.validateSceneGeometry(scene, {
        requireWatertight: options.requireWatertight === true
      })
    : null;
  if (options.strictGeometry === true && geometryValidation && !geometryValidation.passed) {
    throw new Error(`Geometry validation failed prior to export: ${geometryValidation.issues.join('; ')}`);
  }

  const GLTFExporter = (await getGLTFExporter()) as new () => Record<string, any>;
  const exporter = new GLTFExporter();
  const isBinary = options.binary !== false && (options.format !== 'gltf');

  const exportOpts = {
    binary: isBinary,
    embedImages: true,
    animations: options.animations || [],
    onlyVisible: true
  };

  const rawResult = await new Promise((resolve, reject) => {
    exporter.parse(
      scene,
      (result: unknown) => resolve(result),
      (err: unknown) => reject(err),
      exportOpts
    );
  });

  const outDir = path.dirname(outputPath);
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  let finalBuffer;
  if (isBinary) {
    if (rawResult instanceof ArrayBuffer) {
      finalBuffer = Buffer.from(rawResult);
    } else if (Buffer.isBuffer(rawResult)) {
      finalBuffer = rawResult;
    } else {
      throw new Error(`Unexpected GLTFExporter binary result type: ${typeof rawResult}`);
    }

    validateGlbHeader(finalBuffer);
    fs.writeFileSync(outputPath, finalBuffer);
  } else {
    const jsonStr = typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult, null, 2);
    finalBuffer = Buffer.from(jsonStr, 'utf8');
    fs.writeFileSync(outputPath, finalBuffer);
  }

  return {
    bytes: finalBuffer.byteLength,
    outputPath,
    format: isBinary ? 'glb' : 'gltf',
    headerValid: isBinary,
    buffer: finalBuffer,
    geometryValidation
  };
}

async function exportObjFormat(scene: Record<string, any>, outDir: string, name: string): Promise<unknown> {
  try {
    const { OBJExporter } = await import('three/addons/exporters/OBJExporter.js' as string);
    const objText = new OBJExporter().parse(scene);
    const objPath = path.join(outDir, `${name}.obj`);
    fs.writeFileSync(objPath, objText, 'utf8');
    return objPath;
  } catch (err) {
    process.stderr.write(`[exporter] OBJ export error: ${message(err)}\n`);
    return null;
  }
}

async function exportStlFormat(scene: Record<string, any>, outDir: string, name: string): Promise<unknown> {
  try {
    const { STLExporter } = await import('three/addons/exporters/STLExporter.js' as string);
    const stlData = new STLExporter().parse(scene, { binary: true });
    const stlPath = path.join(outDir, `${name}.stl`);
    const buf = stlData.buffer ? Buffer.from(stlData.buffer, stlData.byteOffset, stlData.byteLength) : Buffer.from(stlData);
    fs.writeFileSync(stlPath, buf);
    return stlPath;
  } catch (err) {
    process.stderr.write(`[exporter] STL export error: ${message(err)}\n`);
    return null;
  }
}

async function exportPlyFormat(scene: Record<string, any>, outDir: string, name: string): Promise<unknown> {
  try {
    const { PLYExporter } = await import('three/addons/exporters/PLYExporter.js' as string);
    const plyData = await new Promise<unknown>((resolve) => {
      new PLYExporter().parse(scene, (res: unknown) => resolve(res), { binary: true });
    });
    const plyPath = path.join(outDir, `${name}.ply`);
    const buf = plyData instanceof ArrayBuffer
      ? Buffer.from(plyData)
      : Buffer.isBuffer(plyData)
        ? plyData
        : Buffer.from(plyData as ArrayBufferLike);
    fs.writeFileSync(plyPath, buf);
    return plyPath;
  } catch (err) {
    process.stderr.write(`[exporter] PLY export error: ${message(err)}\n`);
    return null;
  }
}

async function exportFormats(
  scene: Record<string, any>,
  outDir: string,
  name: string,
  requestedFormats: readonly string[] = ['glb'],
  options: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  ensureHeadlessShim();
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const formats = Array.isArray(requestedFormats) && requestedFormats.length > 0
    ? requestedFormats.map(f => String(f).toLowerCase().trim())
    : ['glb'];

  const results: Record<string, unknown> = {};

  // Always produce primary GLB
  const glbPath = path.join(outDir, `${name}.glb`);
  const glbRes = (await exportScene(scene, glbPath, { ...options, binary: true })) as { outputPath: unknown };
  results.glb = glbRes.outputPath;

  for (const fmt of formats) {
    if (fmt === 'gltf' && !results.gltf) {
      const gltfPath = path.join(outDir, `${name}.gltf`);
      const gltfRes = (await exportScene(scene, gltfPath, {
        ...options,
        binary: false,
        format: 'gltf'
      })) as { outputPath: unknown };
      results.gltf = gltfRes.outputPath;
    } else if (fmt === 'obj' && !results.obj) {
      const p = await exportObjFormat(scene, outDir, name);
      if (p) results.obj = p;
    } else if (fmt === 'stl' && !results.stl) {
      const p = await exportStlFormat(scene, outDir, name);
      if (p) results.stl = p;
    } else if (fmt === 'ply' && !results.ply) {
      const p = await exportPlyFormat(scene, outDir, name);
      if (p) results.ply = p;
    }
  }

  return results;
}

export { validateGlbHeader, exportScene, exportFormats };
