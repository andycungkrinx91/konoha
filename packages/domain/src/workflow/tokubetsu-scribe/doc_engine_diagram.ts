'use strict';

import * as fs from 'node:fs';
import { resolveDynamicOutputPath } from './document_engine_common';
import { selectGradientTheme, type GradientTheme } from './document_cover';
import type { DiagramNode, DiagramEdge, DiagramGroup } from './doc_engine_mermaid';

export interface DiagramSvgNode extends DiagramNode {
  id: string;
  label?: string;
  sublabel?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string;
}

export interface DiagramSvgEdge extends DiagramEdge {
  from: string;
  to: string;
  label?: string;
  color?: string;
}

export interface DiagramSvgGroup extends DiagramGroup {
  id?: string;
  label?: string;
  nodes?: string[];
  color?: string;
}

export interface DiagramCreateOptions {
  title?: string;
  output_path?: string;
  mermaid_path?: string;
  webp_path?: string;
  formats?: string[];
  theme?: string;
  orientation?: string;
  layout?: string;
  width?: number;
  height?: number;
  duration_sec?: number;
  fps?: number;
  nodes?: DiagramSvgNode[];
  edges?: DiagramSvgEdge[];
  groups?: DiagramSvgGroup[];
}

export interface DiagramCreateResult {
  success: boolean;
  file_path?: string;
  mermaid_path?: string;
  webp_path?: string | null;
  node_count?: number;
  edge_count?: number;
  warnings?: string[];
  error?: string;
}

interface NodeGeom {
  nw: number;
  nh: number;
  nx: number;
  ny: number;
}

interface IndexedNode {
  node: DiagramSvgNode;
  idx: number;
}

function _buildDefsSvg(colorPalette: Set<string>): string {
  let defsSvg = `
    <filter id="dropShadow" x="-10%" y="-10%" width="130%" height="130%">
      <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#0F172A" flood-opacity="0.06" />
    </filter>`;

  colorPalette.forEach((hex) => {
    const clean = hex.replace('#', '');
    defsSvg += `
    <marker id="arrowhead-${clean}" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">
      <path d="M 1 1.5 L 7 4.5 L 1 7.5 L 2.8 4.5 Z" fill="${hex}" />
    </marker>
    <filter id="glow-${clean}" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="2.5" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>`;
  });
  return defsSvg;
}

function _renderNodesSvg(
  nodes: DiagramSvgNode[],
  width: number,
  isVertical: boolean,
  theme: GradientTheme
): string {
  let nodesSvg = '';
  nodes.forEach((n, idx) => {
    const nw = n.width || (isVertical ? 260 : 220);
    const nh = n.height || 90;
    const nx = n.x !== undefined ? n.x : (isVertical ? Math.round((width - nw) / 2) : 80 + idx * 300);
    const ny = n.y !== undefined ? n.y : (isVertical ? 130 + idx * 230 : 380);
    const col = n.color || theme.colors[idx % theme.colors.length];

    nodesSvg += `
    <g class="diagram-node" transform="translate(${nx}, ${ny})">
      <rect width="${nw}" height="${nh}" rx="12" fill="#FFFFFF" stroke="${col}" stroke-width="2.5" filter="url(#dropShadow)" />
      <rect width="${nw}" height="6" rx="3" fill="${col}" />
      <text x="${nw / 2}" y="38" text-anchor="middle" font-family="'Inter', sans-serif" font-size="14" font-weight="700" fill="#0F172A">${n.label || 'Node'}</text>
      <text x="${nw / 2}" y="60" text-anchor="middle" font-family="'Inter', sans-serif" font-size="11" fill="#64748B">${n.sublabel || ''}</text>
    </g>`;
  });
  return nodesSvg;
}

function _getNodeGeom(node: DiagramSvgNode, idx: number, width: number, isVertical: boolean): NodeGeom {
  const nw = node.width || (isVertical ? 260 : 220);
  const nh = node.height || 90;
  const nx = node.x !== undefined ? node.x : (isVertical ? Math.round((width - nw) / 2) : 80 + idx * 300);
  const ny = node.y !== undefined ? node.y : (isVertical ? 130 + idx * 230 : 380);
  return { nw, nh, nx, ny };
}

function _computeEdgeGeometry(
  fromG: NodeGeom,
  toG: NodeGeom,
  isVertical: boolean
): { pathD: string; labelTransform: string } {
  if (isVertical) {
    const fx = fromG.nx + fromG.nw / 2;
    const fy = fromG.ny + fromG.nh;
    const tx = toG.nx + toG.nw / 2;
    const ty = toG.ny;
    const midY = (fy + ty) / 2;
    return {
      pathD: `M ${fx} ${fy} C ${fx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`,
      labelTransform: `transform="translate(${Math.max(fx, tx) + 64}, ${midY})"`
    };
  }
  const fx = fromG.nx + fromG.nw;
  const fy = fromG.ny + fromG.nh / 2;
  const tx = toG.nx;
  const ty = toG.ny + toG.nh / 2;
  const midX = (fx + tx) / 2;
  return {
    pathD: `M ${fx} ${fy} C ${midX} ${fy}, ${midX} ${ty}, ${tx} ${ty}`,
    labelTransform: `transform="translate(${midX}, ${Math.min(fy, ty) - 24})"`
  };
}

function _renderSingleEdge(
  e: DiagramSvgEdge,
  eIdx: number,
  nodeMap: Map<string, IndexedNode>,
  edgeOpts: { width: number; isVertical: boolean; theme: GradientTheme }
): string {
  const { width, isVertical, theme } = edgeOpts;
  const fromEntry = nodeMap.get(e.from);
  const toEntry = nodeMap.get(e.to);
  if (!fromEntry || !toEntry) return '';

  const fromG = _getNodeGeom(fromEntry.node, fromEntry.idx, width, isVertical);
  const toG = _getNodeGeom(toEntry.node, toEntry.idx, width, isVertical);
  const { pathD, labelTransform } = _computeEdgeGeometry(fromG, toG, isVertical);

  const edgeCol = e.color || fromEntry.node.color || theme.colors[eIdx % theme.colors.length];
  const cleanCol = edgeCol.replace('#', '');

  return `
    <g class="diagram-edge" data-from="${e.from}" data-to="${e.to}">
      <path d="${pathD}" fill="none" stroke="${edgeCol}" stroke-opacity="0.15" stroke-width="6" stroke-linecap="round" />
      <path class="flow-path" d="${pathD}" fill="none" stroke="${edgeCol}" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="8 6" marker-end="url(#arrowhead-${cleanCol})" />
      <circle r="4" fill="${edgeCol}" filter="url(#glow-${cleanCol})">
        <animateMotion path="${pathD}" dur="2.4s" repeatCount="indefinite" />
      </circle>
      ${e.label ? `
      <g ${labelTransform}>
        <rect x="-48" y="-12" width="96" height="22" rx="5" fill="#FFFFFF" fill-opacity="0.95" stroke="#CBD5E1" stroke-width="1" />
        <text x="0" y="3" text-anchor="middle" font-family="'Inter', sans-serif" font-size="10" font-weight="700" fill="#334155">${e.label}</text>
      </g>` : ''}
    </g>`;
}

function _renderGroupFramesSvg(
  groups: DiagramSvgGroup[] | undefined,
  nodes: DiagramSvgNode[],
  width: number,
  isVertical: boolean,
  theme: GradientTheme
): string {
  if (!Array.isArray(groups) || !groups.length) return '';
  const index = new Map<string, IndexedNode>(nodes.map((n, i) => [String(n.id), { node: n, idx: i }]));
  let frames = '';
  groups.forEach((group, gi) => {
    const members = (Array.isArray(group.nodes) ? group.nodes : [])
      .map((id) => index.get(String(id)))
      .filter((entry): entry is IndexedNode => entry !== undefined);
    if (!members.length) return;
    const geoms = members.map((m) => _getNodeGeom(m.node, m.idx, width, isVertical));
    const pad = 26;
    const x = Math.min(...geoms.map((g) => g.nx)) - pad;
    const y = Math.min(...geoms.map((g) => g.ny)) - pad - 18;
    const w = Math.max(...geoms.map((g) => g.nx + g.nw)) - x + pad;
    const h = Math.max(...geoms.map((g) => g.ny + g.nh)) - y + pad;
    const col = group.color || theme.colors[gi % theme.colors.length];
    frames += `
    <g class="diagram-group" data-group="${group.id || gi}">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${col}" fill-opacity="0.05" stroke="${col}" stroke-opacity="0.35" stroke-width="1.5" stroke-dasharray="6 5" />
      <text x="${x + 14}" y="${y + 18}" font-family="'Inter', sans-serif" font-size="11" font-weight="700" fill="${col}">${group.label || group.id || ''}</text>
    </g>`;
  });
  return frames;
}

async function diagramCreate(options: DiagramCreateOptions = {}): Promise<DiagramCreateResult> {
  const requestedFormats = Array.isArray(options.formats)
    ? options.formats.map((f) => String(f).toLowerCase())
    : ['svg'];
  // Dual output reuses the orchestrator instead of growing a second sequencer.
  // Required lazily: diagram_export is built on top of this module.
  if (requestedFormats.some((f) => f === 'mermaid' || f === 'webp')) {
    const { diagramExport } = require('./doc_engine_diagram_export') as typeof import('./doc_engine_diagram_export');
    const dual = await diagramExport(options);
    return {
      success: dual.success,
      file_path: dual.svg_path,
      mermaid_path: requestedFormats.includes('mermaid') ? dual.mermaid_path : undefined,
      webp_path: requestedFormats.includes('webp') ? dual.webp_path : undefined,
      node_count: dual.node_count,
      edge_count: dual.edge_count,
      warnings: dual.warnings,
      error: dual.error
    };
  }
  const outputPath = resolveDynamicOutputPath(options.output_path, 'diagram.svg');
  const title = options.title || 'Architecture & Operational Workflow';
  const nodes = options.nodes || [];
  const edges = options.edges || [];
  const theme = selectGradientTheme(options.theme, title);

  const orientation = (options.orientation || options.layout || 'horizontal').toLowerCase();
  const isVertical = orientation === 'vertical';
  const width = options.width || (isVertical ? 900 : 1600);
  const height = options.height || (isVertical ? 1400 : 900);

  const colorPalette = new Set(['#3B82F6', '#10B981', '#8B5CF6', '#F59E0B', '#64748B']);
  theme.colors.forEach((c) => colorPalette.add(c));
  nodes.forEach((n) => { if (n.color) colorPalette.add(n.color); });
  edges.forEach((e) => { if (e.color) colorPalette.add(e.color); });

  const defsSvg = _buildDefsSvg(colorPalette);
  const groupsSvg = _renderGroupFramesSvg(options.groups, nodes, width, isVertical, theme);
  const nodesSvg = _renderNodesSvg(nodes, width, isVertical, theme);

  const nodeMap = new Map<string, IndexedNode>();
  nodes.forEach((node, idx) => nodeMap.set(node.id, { node, idx }));

  const edgeOpts = { width, isVertical, theme };
  let edgesSvg = '';
  edges.forEach((e, eIdx) => {
    edgesSvg += _renderSingleEdge(e, eIdx, nodeMap, edgeOpts);
  });

  const svgContent = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    ${defsSvg}
  </defs>

  <style>
    @keyframes flowDash {
      from { stroke-dashoffset: 28; }
      to { stroke-dashoffset: 0; }
    }
    .flow-path {
      animation: flowDash 1.2s linear infinite;
    }
  </style>

  <rect width="100%" height="100%" fill="#FAFBFD" />

  <g transform="translate(60, 40)">
    <text x="0" y="32" font-family="'Inter', sans-serif" font-size="24" font-weight="800" fill="#0F172A">${title}</text>
    <text x="0" y="56" font-family="'Inter', sans-serif" font-size="13" fill="#64748B">Production Architectural Topology &amp; Automated Pipeline Flow</text>
  </g>

  ${edgesSvg}
  ${groupsSvg}
  ${nodesSvg}

  <g transform="translate(0, ${height - 8})">
    <rect x="0" y="0" width="${width * 0.25}" height="8" fill="${theme.colors[0]}" />
    <rect x="${width * 0.25}" y="0" width="${width * 0.25}" height="8" fill="${theme.colors[1]}" />
    <rect x="${width * 0.50}" y="0" width="${width * 0.25}" height="8" fill="${theme.colors[2]}" />
    <rect x="${width * 0.75}" y="0" width="${width * 0.25}" height="8" fill="${theme.colors[3]}" />
  </g>
</svg>`;

  fs.writeFileSync(outputPath, svgContent, 'utf8');
  return {
    success: true,
    file_path: outputPath,
    node_count: nodes.length,
    edge_count: edges.length
  };
}

export { diagramCreate };
