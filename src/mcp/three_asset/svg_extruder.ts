'use strict';

/**
 * src/mcp/three_asset/svg_extruder.js
 *
 * Converts 2D SVG vectors into watertight 3D extruded geometry in Three.js r187.
 * Pure Node.js zero-dependency XML-to-DOM parser feeding SVGLoader.
 */

import * as fs from 'fs';
import * as depLoader from './dep_loader';
const THREE = depLoader.loadThree() as Record<string, any>;
import { ensureHeadlessShim } from './headless_shim';
import * as geometryQuality from './geometry_quality';

function createDomNode(name: string, attrs: Record<string, string> = {}): Record<string, any> {
  return {
    nodeName: name,
    tagName: name,
    nodeType: 1,
    textContent: '',
    childNodes: [],
    style: {},
    getAttribute(attr: string) {
      return attrs[attr] !== undefined ? String(attrs[attr]) : null;
    },
    hasAttribute(attr: string) {
      return attrs[attr] !== undefined;
    }
  };
}

function parseSvgXmlToDom(xmlText: string): Record<string, any> {
  const clean = String(xmlText || '').replace(/<!--[\s\S]*?-->/g, '').trim();
  const tagRegex = /<(\/?[a-zA-Z0-9:-]+)((?:\s+[a-zA-Z0-9:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
  const attrRegex = /([a-zA-Z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;

  const root = createDomNode('root');
  const stack = [root];

  let match;
  while ((match = tagRegex.exec(clean)) !== null) {
    const rawTag = match[1];
    const rawAttrs = match[2] || '';
    const isSelfClosing = match[3] === '/' || rawTag.startsWith('?') || rawTag.startsWith('!');

    if (rawTag.startsWith('/')) {
      if (stack.length > 1) stack.pop();
      continue;
    }

    if (rawTag.startsWith('?') || rawTag.startsWith('!')) continue;

    const attrs = {};
    let attrMatch;
    while ((attrMatch = attrRegex.exec(rawAttrs)) !== null) {
      const key = attrMatch[1];
      const val = attrMatch[2] !== undefined ? attrMatch[2] : (attrMatch[3] !== undefined ? attrMatch[3] : attrMatch[4]);
      (attrs as Record<string, string>)[key] = String(val);
    }

    const node = createDomNode(rawTag, attrs);
    const parent = stack[stack.length - 1];
    parent.childNodes.push(node);

    if (!isSelfClosing && !['path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'line'].includes(rawTag)) {
      stack.push(node);
    }
  }

  const docEl =
    root.childNodes.find((n: Record<string, any>) => n.nodeName.toLowerCase() === 'svg') ||
    root.childNodes[0] ||
    createDomNode('svg');
  return {
    documentElement: docEl,
    getElementById: (id: string) => {
      function findId(curr: Record<string, any>): Record<string, any> | null {
        if (curr.getAttribute('id') === id) return curr;
        for (const child of curr.childNodes) {
          const res = findId(child);
          if (res) return res;
        }
        return null;
      }
      return findId(docEl);
    },
    querySelectorAll: () => []
  };
}

class HeadlessSvgDomParser {
  parseFromString(text: string) {
    return parseSvgXmlToDom(text);
  }
}

function ensureSvgDomParser(): void {
  ensureHeadlessShim();
  const scope = globalThis as Record<string, unknown>;
  if (typeof scope.DOMParser === 'undefined') {
    scope.DOMParser = HeadlessSvgDomParser;
  }
}

function parseSvgColor(colorStr: unknown, fallbackHex: string = '#64748b'): string {
  const value = String(colorStr == null ? '' : colorStr);
  if (!value || value === 'none' || value === 'transparent') return fallbackHex;
  if (value.startsWith('#')) return value;
  if (value.startsWith('rgb')) {
    const m = value.match(/\d+/g);
    if (m && m.length >= 3) {
      const hex = ((1 << 24) + (Number(m[0]) << 16) + (Number(m[1]) << 8) + Number(m[2])).toString(16).slice(1);
      return `#${hex}`;
    }
  }
  return fallbackHex;
}

function swapAttributePair(
  attr: Record<string, any>,
  bIdx: number,
  cIdx: number
): void {
  const itemSize = attr.itemSize;
  const bBase = bIdx * itemSize;
  const cBase = cIdx * itemSize;
  for (let k = 0; k < itemSize; k += 1) {
    const tmp = attr.array[bBase + k];
    attr.array[bBase + k] = attr.array[cBase + k];
    attr.array[cBase + k] = tmp;
  }
}

function flipGeometryYAndWinding(geom: Record<string, any>): void {
  const pos = geom.attributes?.position;
  if (!pos) return;
  for (let i = 0; i < pos.count; i += 1) {
    pos.setY(i, -pos.getY(i));
  }
  pos.needsUpdate = true;

  if (geom.index) {
    const idx = geom.index;
    for (let t = 0; t + 2 < idx.count; t += 3) {
      const b = idx.getX(t + 1);
      const c = idx.getX(t + 2);
      idx.setX(t + 1, c);
      idx.setX(t + 2, b);
    }
    idx.needsUpdate = true;
    return;
  }

  for (const attrName of Object.keys(geom.attributes)) {
    const attr = geom.attributes[attrName];
    if (!attr || !attr.array || typeof attr.itemSize !== 'number') continue;
    for (let t = 0; t + 2 < attr.count; t += 3) {
      swapAttributePair(attr, t + 1, t + 2);
    }
    attr.needsUpdate = true;
  }
}

function attachDirectionalLightTarget(light: Record<string, any>): void {
  if (light.target && light.target.isObject3D) {
    light.target.position?.set(0, 0, -1);
    light.target.updateMatrix?.();
    light.add(light.target);
  }
}

function buildSvg3DScene(svgInput: unknown, options: Record<string, unknown> = {}): Record<string, unknown> {
  ensureSvgDomParser();
  const { SVGLoader } = depLoader.loadAddon('loaders/SVGLoader.js') as Record<string, any>;

  let svgText = '';
  if (typeof svgInput === 'string') {
    if (fs.existsSync(svgInput)) {
      svgText = fs.readFileSync(svgInput, 'utf8');
    } else {
      svgText = svgInput;
    }
  }

  const loader = new SVGLoader();
  const svgData = loader.parse(svgText);

  const scene = new THREE.Scene();
  scene.background = null;

  const modelGroup = new THREE.Group();
  modelGroup.name = options.name || 'ExtrudedSvgModel';
  scene.add(modelGroup);

  const depth = options.depth || 0.28;
  const extrudeSettings = {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.035,
    bevelSize: 0.02,
    bevelSegments: 4,
    curveSegments: 16
  };

  const defaultColor = options.color || '#64748b';
  let triangleCount = 0;
  let vertexCount = 0;
  let meshCount = 0;

  for (const pathItem of svgData.paths) {
    const fillColor = pathItem.userData && pathItem.userData.style
      ? parseSvgColor(pathItem.userData.style.fill, String(defaultColor))
      : defaultColor;

    const material = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(fillColor),
      roughness: options.roughness !== undefined ? options.roughness : 0.24,
      metalness: options.metalness !== undefined ? options.metalness : 0.72,
      clearcoat: options.clearcoat !== undefined ? options.clearcoat : 0.75,
      clearcoatRoughness: 0.12,
      reflectivity: 0.5
    });

    const shapes = typeof pathItem.toShapes === 'function' ? pathItem.toShapes(true) : [];

    for (const shape of shapes) {
      const rawGeometry = new THREE.ExtrudeGeometry(shape, extrudeSettings);
      // SVG coordinates are Y-down; flip geometry vertically with inverted winding
      // so the exported group keeps a positive scale determinant in glTF 2.0.
      flipGeometryYAndWinding(rawGeometry);
      const geometry = geometryQuality.finalizeGeometrySync(THREE, rawGeometry, {
        smooth: false,
        weld: true,
        uv: true
      });
      geometry.computeVertexNormals();

      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `svg_part_${meshCount}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      modelGroup.add(mesh);

      const stats = geometryQuality.geometryStats(geometry);
      triangleCount += Number(stats.triangles || 0);
      vertexCount += Number(stats.vertices || 0);
      meshCount++;
    }
  }

  // Normalize to 2-unit extent and ground at min(y) = 0 with positive scale
  const box = new THREE.Box3().setFromObject(modelGroup);
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const targetScale = 2.0 / maxDim;
  modelGroup.scale.set(targetScale, targetScale, targetScale);

  const center = new THREE.Vector3();
  box.getCenter(center);
  modelGroup.position.x = -center.x * targetScale;
  modelGroup.position.y = -box.min.y * targetScale;
  modelGroup.position.z = -center.z * targetScale;

  // Add 3-point studio lighting with explicit glTF child targets
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
  keyLight.position.set(3, 4, 3);
  keyLight.castShadow = true;
  attachDirectionalLightTarget(keyLight);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0x38bdf8, 1.2);
  fillLight.position.set(-3, 1, 2);
  attachDirectionalLightTarget(fillLight);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0x818cf8, 1.8);
  rimLight.position.set(0, 3, -3);
  attachDirectionalLightTarget(rimLight);
  scene.add(rimLight);

  const geometryValidation = geometryQuality.validateSceneGeometry(scene, { requireWatertight: false });

  return {
    scene,
    modelGroup,
    triangleCount: Math.round(triangleCount),
    vertexCount,
    meshCount,
    geometryValidation
  };
}

export { buildSvg3DScene, ensureSvgDomParser };
