'use strict';

/**
 * One call, both artefacts. The SVG/WebP pipeline and the Mermaid emitter already
 * exist; this only sequences them so a caller does not have to hold three output
 * paths and two contracts in its head.
 */

const fs = require('fs');
const path = require('path');
const { resolveDynamicOutputPath } = require('./document_engine_common');
const { buildMermaid } = require('./doc_engine_mermaid');
const { diagramCreate } = require('./doc_engine_diagram');
const { animationExport } = require('./doc_engine_animation');

function _derivePath(explicitPath, basePath, baseExt, nextExt) {
  if (explicitPath) return resolveDynamicOutputPath(explicitPath, `diagram${nextExt}`);
  if (basePath) {
    const withoutExt = basePath.slice(0, basePath.length - path.extname(basePath).length);
    return `${withoutExt}${nextExt}`;
  }
  return resolveDynamicOutputPath(null, `diagram${nextExt}`);
}

function _mermaidDirection(options) {
  const orientation = String(options.orientation || options.layout || 'horizontal').toLowerCase();
  if (['lr', 'horizontal', 'right'].includes(orientation)) return 'LR';
  if (['rl', 'left'].includes(orientation)) return 'RL';
  if (['bt', 'bottom-up'].includes(orientation)) return 'BT';
  return 'TD';
}

/**
 * @param {object} options same node/edge model as `diagram_create`
 * @returns {Promise<{success:boolean, mermaid_path?:string, svg_path?:string, webp_path?:string,
 *   node_count?:number, edge_count?:number, warnings:string[], error?:string}>}
 */
async function diagramExport(options = {}) {
  const warnings = [];
  const nodes = Array.isArray(options.nodes) ? options.nodes : [];
  if (!nodes.length) {
    return { success: false, error: 'diagram_export needs at least one node', warnings };
  }

  const svgPath = resolveDynamicOutputPath(options.output_path, 'diagram.svg');
  const mermaidPath = _derivePath(options.mermaid_path, svgPath, '.svg', '.mmd');

  let mermaid;
  try {
    mermaid = buildMermaid({
      title: options.title,
      nodes,
      edges: options.edges || [],
      groups: options.groups || [],
      direction: options.direction || _mermaidDirection(options)
    });
  } catch (err) {
    return { success: false, error: err.message, warnings };
  }

  try {
    fs.writeFileSync(mermaidPath, mermaid, 'utf8');
  } catch (err) {
    return { success: false, error: `cannot write Mermaid output: ${err.message}`, warnings };
  }

  const svg = await diagramCreate({ ...options, formats: ['svg'], output_path: svgPath });
  if (!svg.success) {
    return { success: false, error: svg.error || 'SVG render failed', mermaid_path: mermaidPath, warnings };
  }

  const webpPath = _derivePath(options.webp_path, svgPath, '.svg', '.webp');
  const anim = await animationExport({
    input_path: svgPath,
    output_path: webpPath,
    duration_sec: options.duration_sec != null ? options.duration_sec : 2.4,
    fps: options.fps
  });

  // A missing ffmpeg encoder degrades to a static PNG. That is a usable diagram
  // but not the requested animation, so the caller is told instead of guessing.
  if (!anim.success) {
    warnings.push(`animated WebP export failed: ${anim.error}`);
  } else if (anim.format !== 'webp') {
    warnings.push(`animated WebP unavailable, wrote ${anim.format} instead (${anim.file_path})`);
  }

  return {
    success: true,
    mermaid_path: mermaidPath,
    svg_path: svgPath,
    webp_path: anim.success ? anim.file_path : null,
    webp_format: anim.format || null,
    node_count: nodes.length,
    edge_count: (options.edges || []).length,
    warnings
  };
}

module.exports = { diagramExport };
