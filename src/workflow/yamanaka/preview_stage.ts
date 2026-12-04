'use strict';

/**
 * Preview fallback for runs that finish without Blender.
 *
 * Promotion requires a real preview.png on disk, so a deterministic mesh that cannot be
 * refined still has to produce one. The WebGL renderer already turns a GLB into a PNG, so
 * the fallback reuses it instead of adding a second rasteriser. When even that fails the
 * caller gets null and promotion blocks as before — a missing preview is never faked.
 */

import * as fs from 'fs';
import * as path from 'path';
import { renderPreview } from '../../mcp/three_asset/preview_renderer';
import { renderPreviewWithForma } from '../../mcp/three_asset/forma_engine';

const PREVIEW_NAME = 'preview';
const FORMA_PREVIEW_FILE = 'forma_preview.png';
const FORMA_SCRIPT_FILE = 'scene.forma';

/**
 * Renders `<stagingDir>/preview.png` from Forma's zero-GPU studio preview first,
 * falling back to the Playwright/Threlte GLB preview renderer when no Forma artifact exists.
 * @returns {Promise<string|null>} absolute preview path, or null when nothing was produced.
 */
async function ensureStagingPreview(
  glbPath: string | null | undefined,
  stagingDir: string | null | undefined,
  options: Record<string, unknown> = {}
): Promise<string | null> {
  if (!glbPath || !fs.existsSync(glbPath) || !stagingDir) return null;
  const target = path.join(stagingDir, `${PREVIEW_NAME}.png`);
  if (fs.existsSync(target)) return target;

  const formaPreview = typeof options.formaPreviewPath === 'string' && options.formaPreviewPath
    ? options.formaPreviewPath
    : path.join(stagingDir, FORMA_PREVIEW_FILE);
  if (fs.existsSync(formaPreview)) {
    fs.copyFileSync(formaPreview, target);
    return target;
  }

  const formaScript = typeof options.formaScriptPath === 'string' && options.formaScriptPath
    ? options.formaScriptPath
    : path.join(stagingDir, FORMA_SCRIPT_FILE);
  if (fs.existsSync(formaScript)) {
    const renderedByForma = await renderPreviewWithForma(formaScript, target, {
      timeoutMs: typeof options.timeoutMs === 'number' ? options.timeoutMs : undefined
    });
    if (renderedByForma) return renderedByForma;
  }

  const rendered = await renderPreview(glbPath, stagingDir, PREVIEW_NAME, {
    computeMode: options.computeMode,
    timeoutMs: options.timeoutMs
  });
  const renderedPath = rendered && (rendered.previewPath as string | null | undefined);
  if (!renderedPath) return null;
  if (renderedPath === target) return target;

  // renderPreview names the file `<name>.preview.png`; promotion expects exactly preview.png.
  try {
    fs.renameSync(renderedPath, target);
    return target;
  } catch (_) {
    fs.copyFileSync(renderedPath, target);
    fs.unlinkSync(renderedPath);
    return target;
  }
}

export { ensureStagingPreview, PREVIEW_NAME };
