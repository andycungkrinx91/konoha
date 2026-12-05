/**
 * 3D Scene Specification Schema & Validation Engine.
 * Supports PBR materials, procedural geometry, CSG hierarchies, and 16 domain archetypes.
 * Backed by production realistic templates from part_library.
 */

import { PRODUCTION_TEMPLATES, type PartNodeSpec } from './part_library';

type Triplet = [number, number, number];

export interface NormalizedPartModifiers {
  subsurf: number | null;
  bevel: number | null;
  mirror_x: boolean;
  boolean_op: string | null;
  boolean_target: string | null;
}

export interface NormalizedPart {
  name?: string;
  primitive: string;
  size: [number, number, number];
  position: Triplet;
  parent: string | null;
  mirror: boolean;
  modifiers: NormalizedPartModifiers;
}

export interface TurnaroundIntent {
  enabled: boolean;
  views: string[];
  aspectRatio: string;
  background: string;
  flatStudioLighting: boolean;
  noShadows: boolean;
}

export interface ValidatedMaterial {
  type: string;
  color: string;
  roughness: number;
  metalness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  transmission: number;
  ior: number;
  sheen: number;
  sheenRoughness: number;
  subsurface: number;
  wireframe: boolean;
  sheenColor?: string;
  emissive?: string;
  emissiveIntensity?: number;
}

export interface ValidatedMeshNode {
  name: string;
  geometry: { type: string; params: Record<string, unknown> };
  material: ValidatedMaterial;
  transform: { position: Triplet; rotation: Triplet; scale: Triplet };
  part?: NormalizedPart;
}

export interface ValidatedCsgNode {
  name: string;
  csg: { op: string; operands: ValidatedNode[] };
}

export type ValidatedNode = ValidatedMeshNode | ValidatedCsgNode;

export interface ValidatedSceneSpec {
  name: string;
  archetype: string;
  target_polycount: number;
  camera: { position: Triplet; fov: number; target: Triplet };
  lights: Array<{ type: string; color: string; intensity: number; position: Triplet }>;
  style: { bevel: number; flatShading: boolean };
  turnaround: TurnaroundIntent;
  nodes: ValidatedNode[];
  parts: NormalizedPart[];
  labels: string[];
  output_size: unknown;
}

export interface TemplateSceneSpec {
  name: string;
  archetype: string;
  target_polycount: number;
  camera: { position: Triplet; fov: number; target: Triplet };
  lights: Array<{ type: string; color: string; intensity: number; position: Triplet }>;
  style: { bevel: number; flatShading: boolean };
  nodes: PartNodeSpec[];
}

function clamp<T extends number | null>(val: unknown, min: number, max: number, fallback: T): number | T {
  const num = Number(val);
  if (Number.isNaN(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function normalizeVector3(arr: unknown, fallback: Triplet = [0, 0, 0]): Triplet {
  if (!Array.isArray(arr) || arr.length < 3) return fallback;
  return [Number(arr[0]) || 0, Number(arr[1]) || 0, Number(arr[2]) || 0];
}

function normalizeColor(val: unknown, fallback = '#ffffff'): string {
  if (typeof val === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(val)) return val;
  if (typeof val === 'number' && val >= 0 && val <= 0xffffff) return `#${val.toString(16).padStart(6, '0')}`;
  return fallback;
}

const PART_PRIMITIVES = ['box', 'roundedBox', 'sphere', 'capsule', 'cylinder', 'cone', 'torus', 'metaball'];
const PART_MODIFIER_OPS = ['union', 'subtract', 'intersect'];

function normalizePart(
  rawPart: unknown,
  fallbackPrimitive: string,
  transform: { position: Triplet },
  params: Record<string, unknown>
): NormalizedPart | null {
  if (!rawPart || typeof rawPart !== 'object') return null;
  const partObj = rawPart as Record<string, unknown>;
  const primitive = PART_PRIMITIVES.includes(String(partObj.primitive || '')) ? String(partObj.primitive) : 'box';
  const rawSize = Array.isArray(partObj.size) ? partObj.size : (Array.isArray(params.size) ? params.size : [1, 1, 1]);
  const size: [number, number, number] = [
    Math.max(0.001, Number(rawSize[0]) || 1),
    Math.max(0.001, Number(rawSize[1]) || 1),
    Math.max(0.001, Number(rawSize[2]) || 1)
  ];
  const position = Array.isArray(partObj.position)
    ? normalizeVector3(partObj.position, transform.position)
    : ([...transform.position] as Triplet);
  const rawMods = partObj.modifiers && typeof partObj.modifiers === 'object' ? (partObj.modifiers as Record<string, unknown>) : {};
  const boolOp = typeof rawMods.boolean_op === 'string' ? rawMods.boolean_op : '';
  const modifiers: NormalizedPartModifiers = {
    subsurf: clamp(rawMods.subsurf, 0, 3, null),
    bevel: clamp(rawMods.bevel, 0, 1, null),
    mirror_x: Boolean(rawMods.mirror_x ?? partObj.mirror),
    boolean_op: PART_MODIFIER_OPS.includes(boolOp) ? boolOp : null,
    boolean_target: rawMods.boolean_target ? String(rawMods.boolean_target) : null
  };
  return {
    primitive: primitive || fallbackPrimitive,
    size,
    position,
    parent: partObj.parent ? String(partObj.parent) : null,
    mirror: Boolean(partObj.mirror || modifiers.mirror_x),
    modifiers
  };
}

function validateNode(node: unknown, index: number, depth = 0): ValidatedNode {
  if (!node || typeof node !== 'object') {
    throw new Error(`Node at index ${index} must be an object`);
  }
  const n = node as Record<string, unknown>;

  if (n.csg && typeof n.csg === 'object') {
    if (depth >= 3) throw new Error(`CSG nesting depth exceeded limit 3 at node ${index}`);
    const csgObj = n.csg as Record<string, unknown>;
    const rawOp = String(csgObj.op || 'union').toLowerCase();
    const op = ['union', 'subtract', 'intersect', 'group'].includes(rawOp) ? rawOp : 'union';
    const rawOperands = Array.isArray(csgObj.operands) ? csgObj.operands : [];
    const operands = rawOperands.map((opNode, opIdx) => validateNode(opNode, opIdx, depth + 1));
    if (op === 'intersect' && operands.length > 2) operands.length = 2;
    return { name: String(n.name || `csg_${op}_${index}`), csg: { op, operands } };
  }

  const validGeoms = [
    'box', 'roundedBox', 'sphere', 'cylinder', 'cone', 'torus', 'knot', 'capsule',
    'plane', 'dodecahedron', 'icosahedron', 'octahedron', 'tetrahedron',
    'lathe', 'tube', 'extrude'
  ];
  const geomObj = (n.geometry && typeof n.geometry === 'object' ? n.geometry : {}) as Record<string, unknown>;
  const rawType = String(geomObj.type || 'box');
  const normalizedType = rawType === 'rounded_box' || rawType === 'roundedbox' ? 'roundedBox' : rawType;
  const geomType = validGeoms.includes(normalizedType) ? normalizedType : 'box';
  const rawParams = (geomObj.params && typeof geomObj.params === 'object' ? geomObj.params : {}) as Record<string, unknown>;

  const cleanParams: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawParams)) {
    if ((typeof v === 'number' && !Number.isNaN(v)) || Array.isArray(v)) cleanParams[k] = v;
  }

  const rawMat = (n.material && typeof n.material === 'object' ? n.material : {}) as Record<string, unknown>;
  const validMatTypes = ['standard', 'physical', 'phong', 'basic', 'lambert'];
  const rawMatType = typeof rawMat.type === 'string' ? rawMat.type : '';
  const matType = validMatTypes.includes(rawMatType) ? rawMatType : 'physical';

  const cleanMat: ValidatedMaterial = {
    type: matType,
    color: normalizeColor(rawMat.color, '#cbd5e1'),
    roughness: clamp(rawMat.roughness, 0, 1, 0.35),
    metalness: clamp(rawMat.metalness, 0, 1, 0.5),
    clearcoat: clamp(rawMat.clearcoat, 0, 1, 0.2),
    clearcoatRoughness: clamp(rawMat.clearcoatRoughness, 0, 1, 0.1),
    transmission: clamp(rawMat.transmission, 0, 1, 0),
    ior: clamp(rawMat.ior, 1, 2.4, 1.5),
    sheen: clamp(rawMat.sheen, 0, 1, 0),
    sheenRoughness: clamp(rawMat.sheenRoughness, 0, 1, 0.5),
    subsurface: clamp(rawMat.subsurface, 0, 1, 0),
    wireframe: Boolean(rawMat.wireframe)
  };
  if (rawMat.sheenColor) cleanMat.sheenColor = normalizeColor(rawMat.sheenColor, '#ffffff');
  if (rawMat.emissive) {
    cleanMat.emissive = normalizeColor(rawMat.emissive, '#000000');
    cleanMat.emissiveIntensity = clamp(rawMat.emissiveIntensity, 0, 10, 1.0);
  }

  const rawTrans = (n.transform && typeof n.transform === 'object' ? n.transform : {}) as Record<string, unknown>;
  const cleanTrans = {
    position: normalizeVector3(rawTrans.position, [0, 0, 0]),
    rotation: normalizeVector3(rawTrans.rotation, [0, 0, 0]),
    scale: normalizeVector3(rawTrans.scale, [1, 1, 1])
  };

  const cleanNode: ValidatedMeshNode = {
    name: String(n.name || `node_${index}`),
    geometry: { type: geomType, params: cleanParams },
    material: cleanMat,
    transform: cleanTrans
  };

  const part = normalizePart(n.part, geomType, cleanTrans, cleanParams);
  if (part) {
    cleanNode.part = part;
    cleanNode.geometry.type = part.primitive;
    cleanNode.geometry.params = { size: part.size.slice(), ...cleanParams };
    cleanNode.transform.position = [...part.position] as Triplet;
    if (part.modifiers.bevel !== null && part.modifiers.bevel !== undefined) {
      cleanNode.geometry.params.bevel = part.modifiers.bevel;
    }
  }
  return cleanNode;
}

function flattenParts(nodes: readonly ValidatedNode[], out: NormalizedPart[] = []): NormalizedPart[] {
  for (const node of nodes) {
    if ('csg' in node && Array.isArray(node.csg.operands)) {
      flattenParts(node.csg.operands, out);
      continue;
    }
    if ('part' in node && node.part) {
      out.push({ ...node.part, name: node.name, modifiers: { ...node.part.modifiers } });
    }
  }
  return out;
}

const CREATURE_PATTERN = /\b(creature|dragon|beast|monster|dinosaur|fox|kitsune|kurama|wolf|hound|dog|cat|tiger|lion|leopard|panther|horse|stag|deer|bear|quadruped|quadriped|nine[\s-]?tailed|multi[\s-]?tailed|tailed|animal|fauna|wildlife|mount|serpent|griffin|phoenix|unicorn|rabbit|hare|panther|jaguar|lynx|otter|badger|boar)\b/i;
const CREATURE_STRONG_PATTERN = /\b(creature|dragon|beast|monster|dinosaur|fox|kitsune|kurama|quadruped|quadriped|nine[\s-]?tailed|multi[\s-]?tailed|griffin|phoenix|unicorn|serpent|wolf|tiger|lion|bear|horse|deer|stag)\b/i;
const HUMANOID_PATTERN = /\b(character|warrior|robot|hero(?!\s*(section|banner))|avatar|soldier|humanoid|knight|ninja|shinobi|mech pilot|samurai|android|cyborg)\b/i;
const TURNAROUND_PATTERN = /\b(turnaround|orthographic|front view|side view|back view|top view|blueprint|reference sheet|model sheet)\b/i;

const LABEL_KEYWORDS_SRC = 'brand|merk|merek|marque|marca|maker|label|logo|wordmark|nameplate|imprint|decal|text';
const LABEL_KEYWORD_PATTERN = new RegExp(`\\b(${LABEL_KEYWORDS_SRC})\\b`, 'i');
const QUOTED_TEXT_PATTERN = /"[^"\n]{1,48}"|\u201c[^\u201d\n]{1,48}\u201d|\u00ab[^\u00bb\n]{1,48}\u00bb|(?<=(?:^|[\s(,]))'[^'\n]{1,48}'(?=$|[\s,.;:)!])/g;
const LABEL_CLAUSE_PATTERN = new RegExp(
  '(?:\\b(?:with|by|from|under|bermerek|dengan)\\s+)?\\b(?:' + LABEL_KEYWORDS_SRC + ')\\b\\s*(?:is|:|=|called|says|reads|named|of|with|saying|that\\s+says|on)?\\s*'
  + '(?:"([^"\\n]{1,48})"|\u201c([^\u201d\\n]{1,48})\u201d|\u00ab([^\u00bb\\n]{1,48})\u00bb|'
  + '((?:[A-Z][\\w\'\\-]*)(?:\\s+(?:[A-Z][\\w\'\\-]*|[a-z][\\w\'\\-]{1,12}))*))',
  'g'
);

/** Extract surface-text label strings without letting them influence shape inference. */
function extractLabelText(text: unknown = ''): string[] {
  const src = String(text || '');
  const found = new Set<string>();
  for (const match of src.matchAll(QUOTED_TEXT_PATTERN)) {
    const value = String(match[0] || '').trim().replace(/^["'\u201c\u201d\u00ab\u00bb]|["'\u201c\u201d\u00ab\u00bb]$/g, '');
    if (value && value.length <= 48) found.add(value);
  }
  for (const match of src.matchAll(LABEL_CLAUSE_PATTERN)) {
    const value = String(match.slice(1).find((g) => Boolean(g && g.trim())) || '').trim();
    if (value && value.length <= 48) found.add(value);
  }
  return Array.from(found);
}

/** Remove label/brand text so it cannot affect archetype inference. */
function stripLabelText(text: unknown = ''): string {
  return String(text || '')
    .replace(QUOTED_TEXT_PATTERN, ' ')
    .replace(LABEL_CLAUSE_PATTERN, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const ARCHETYPE_HINTS: Array<[string, RegExp]> = [
  ['game-weapon', /\b(sword|gun|weapon|blade|shield|axe|spear|bow|rifle|pistol|katana|dagger)\b/i],
  ['game-vehicle', /\b(car|truck|vehicle|hauler|rover|spaceship|spacecraft|satellite|orbiter|lander|probe|drone|shuttle|hoverbike|hovercraft|aircraft|fighter|ship|plane|jet|tank|motorcycle)\b/i],
  ['game-building', /\b(building|tower|house|citadel|temple|castle|church|skyscraper|bunker|fortress|outpost|gatehouse|pagoda)\b/i],
  ['game-creature', CREATURE_PATTERN],
  ['game-environment', /\b(environment|diorama|landscape|island|forest|valley|terrain scene|canyon)\b/i],
  ['game-tileset', /\b(tileset|tiles|brick)\b/i],
  ['game-prop', /\b(prop|chest|crate|barrel|box|container|potion|keyboard|pen|cup|mug|bottle|vase|lantern|mainframe|terminal|console|kiosk|workstation|generator|reactor|turbine|antenna|dish|helmet|visor|armou?r|gauntlet|appliance|machine|gadget|relay|beacon|rice\s*cooker|ricecooker|cooker|kettle|toaster|blender|mixer|microwave|oven|stove|fridge|refrigerator|washer|dryer|vacuum|iron|coffee\s*maker|espresso|air\s*fryer|fryer|pot|pan|skillet|teapot|thermos|chair|stool|table|desk|sofa|couch|lamp|fan|heater|cooler|speaker|radio|camera|phone|laptop|monitor|watch|clock|backpack|suitcase)\b/i],
  ['commerce', /\b(shop|product|pedestal|ecommerce|store|checkout)\b/i],
  ['dashboard', /\b(dashboard|analytics|screen|monitor|chart|telemetry)\b/i],
  ['saas', /\b(cloud|server|saas|network|infra|kubernetes|cluster)\b/i],
  ['portfolio', /\b(portfolio|gallery|sculpture|showcase)\b/i],
  ['landing', /\b(landing|monolith|beacon|hero section)\b/i],
  ['logistics', /\b(logistics|cargo|warehouse|shipping|pallet)\b/i]
];

function inferArchetypeFromPrompt(prompt: unknown = ''): string {
  const p = stripLabelText(prompt);
  if (CREATURE_STRONG_PATTERN.test(p)) return 'game-creature';
  if (HUMANOID_PATTERN.test(p) && !CREATURE_PATTERN.test(p)) return 'game-character';
  for (const [archetype, pattern] of ARCHETYPE_HINTS) {
    if (pattern.test(p)) return archetype;
  }
  return 'application';
}

function resolveEffectiveArchetype(prompt: unknown = '', requestedArchetype: unknown = ''): string {
  const requested = String(requestedArchetype || '').trim().toLowerCase();
  const shapePrompt = stripLabelText(prompt);
  const inferred = inferArchetypeFromPrompt(shapePrompt);
  if (!requested || requested === 'auto' || requested === 'application' || requested === 'detect') return inferred;
  const hasExplicitSubject = CREATURE_STRONG_PATTERN.test(shapePrompt) || ARCHETYPE_HINTS.some(([, pattern]) => pattern.test(shapePrompt));
  if (hasExplicitSubject && inferred !== 'application' && inferred !== requested) return inferred;
  return requested;
}

function parseTurnaroundIntent(prompt: unknown = '', rawTurnaround: unknown = null): TurnaroundIntent {
  const raw = rawTurnaround && typeof rawTurnaround === 'object' ? (rawTurnaround as Record<string, unknown>) : {};
  const text = String(prompt || '');
  const requestedViews = Array.isArray(raw.views) ? raw.views.map((v) => String(v).toLowerCase()) : [];
  const promptViews: string[] = [];
  if (/front\s*view/i.test(text)) promptViews.push('front');
  if (/side\s*view|right\s*view|left\s*view|profile/i.test(text)) promptViews.push('side');
  if (/back\s*view|rear\s*view/i.test(text)) promptViews.push('back');
  if (/top\s*view|plan\s*view|above/i.test(text)) promptViews.push('top');
  const views = requestedViews.length > 0 ? requestedViews : promptViews;
  const enabled = raw.enabled === true || views.length >= 2 || TURNAROUND_PATTERN.test(stripLabelText(text));
  const finalViews = views.length > 0 ? views : ['front', 'side', 'back', 'top'];
  return {
    enabled,
    views: finalViews,
    aspectRatio: String(raw.aspectRatio || '16:9'),
    background: normalizeColor(raw.background, '#d4d4d8'),
    flatStudioLighting: raw.flatStudioLighting !== undefined ? Boolean(raw.flatStudioLighting) : /flat neutral studio lighting|no shadows|flat lighting/i.test(text),
    noShadows: raw.noShadows !== undefined ? Boolean(raw.noShadows) : /no shadows|shadowless/i.test(text)
  };
}

function createStudioLights(
  ambient = 0.85,
  dir = 2.2,
  point = 1.4,
  pointColor = '#38bdf8'
): Array<{ type: string; color: string; intensity: number; position: Triplet }> {
  return [
    { type: 'ambient', color: '#ffffff', intensity: ambient, position: [0, 8, 0] },
    { type: 'directional', color: '#fef08a', intensity: dir, position: [3, 5, 4] },
    { type: 'point', color: pointColor, intensity: point, position: [-2, 2, -2] }
  ];
}

function createCamera(pos: Triplet = [0, 1.4, 4.0], fov = 40, target: Triplet = [0, 1.0, 0]): {
  position: Triplet;
  fov: number;
  target: Triplet;
} {
  return { position: pos, fov, target };
}

function validateSceneSpec(rawSpec: unknown): ValidatedSceneSpec {
  if (!rawSpec || typeof rawSpec !== 'object') {
    throw new Error('Scene specification must be a non-null object');
  }
  const spec = rawSpec as Record<string, unknown>;
  const name = String(spec.name || 'HeroModel').replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 64);
  const archetype = String(spec.archetype || 'application').toLowerCase();
  const targetPolycount = clamp(spec.target_polycount, 500, 200000, 12000);

  if (!Array.isArray(spec.nodes) || spec.nodes.length === 0) {
    throw new Error('Scene specification must contain a non-empty nodes array');
  }

  const nodes = spec.nodes.map((n, i) => validateNode(n, i, 0));
  const parts = flattenParts(nodes);
  const nodeNames = new Set(nodes.map((n) => n.name));
  for (const part of parts) {
    if (part.parent && !nodeNames.has(part.parent)) part.parent = null;
  }

  const rawCam = (spec.camera && typeof spec.camera === 'object' ? spec.camera : {}) as Record<string, unknown>;
  const camera = {
    position: normalizeVector3(rawCam.position, [0, 1.5, 3.5]),
    fov: clamp(rawCam.fov, 10, 120, 45),
    target: normalizeVector3(rawCam.target, [0, 0.8, 0])
  };

  const rawLights = Array.isArray(spec.lights) && spec.lights.length > 0
    ? spec.lights.map((rawLight) => {
        const l = (rawLight && typeof rawLight === 'object' ? rawLight : {}) as Record<string, unknown>;
        const rawType = typeof l.type === 'string' ? l.type : '';
        return {
          type: ['ambient', 'directional', 'point'].includes(rawType) ? rawType : 'directional',
          color: normalizeColor(l.color, '#ffffff'),
          intensity: clamp(l.intensity, 0, 10, 1.5),
          position: normalizeVector3(l.position, [2, 4, 3])
        };
      })
    : createStudioLights();

  const rawStyle = spec.style && typeof spec.style === 'object' ? (spec.style as Record<string, unknown>) : {};
  const style = {
    bevel: typeof rawStyle.bevel === 'number' ? rawStyle.bevel : 0.025,
    flatShading: Boolean(rawStyle.flatShading)
  };

  return {
    name,
    archetype,
    target_polycount: targetPolycount,
    camera,
    lights: rawLights,
    style,
    turnaround: parseTurnaroundIntent(spec.__prompt || '', spec.turnaround),
    nodes,
    parts: parts.map((p) => ({ ...p, parent: p.parent || null })),
    labels: Array.isArray(spec.labels) ? spec.labels.map(String).slice(0, 12) : extractLabelText(spec.__prompt || ''),
    output_size: spec.output_size && typeof spec.output_size === 'object' ? spec.output_size : undefined
  };
}

function templateSpec(archetypeKey: string, name?: string, defaultPoly = 12000): TemplateSceneSpec {
  const nodes = PRODUCTION_TEMPLATES[archetypeKey] || PRODUCTION_TEMPLATES.application;
  return {
    name: name || `Production${archetypeKey.replace(/[^a-zA-Z0-9]/g, '')}`,
    archetype: archetypeKey,
    target_polycount: defaultPoly,
    camera: createCamera([0, 1.5, 4.0], 40, [0, 0.8, 0]),
    lights: createStudioLights(),
    style: { bevel: 0.025, flatShading: false },
    nodes: JSON.parse(JSON.stringify(nodes)) as PartNodeSpec[]
  };
}

const createGameCharacterSpec = (name?: string): TemplateSceneSpec => templateSpec('game-character', name || 'HeroCharacter', 16000);
const createGamePropSpec = (name?: string): TemplateSceneSpec => templateSpec('game-prop', name || 'TacticalCase', 8000);
const createGameWeaponSpec = (name?: string): TemplateSceneSpec => templateSpec('game-weapon', name || 'EnergySword', 9000);
const createGameVehicleSpec = (name?: string): TemplateSceneSpec => templateSpec('game-vehicle', name || 'HyperionRacer', 18000);
const createGameEnvironmentSpec = (name?: string): TemplateSceneSpec => templateSpec('game-environment', name || 'ZenithDiorama', 20000);
const createGameTilesetSpec = (name?: string): TemplateSceneSpec => templateSpec('game-tileset', name || 'ModularCityTile', 10000);
const createGameCreatureSpec = (name?: string): TemplateSceneSpec => templateSpec('game-creature', name || 'CyberMechBeast', 14000);
const createGameBuildingSpec = (name?: string): TemplateSceneSpec => templateSpec('game-building', name || 'CitadelTower', 18000);
const createCommerceSpec = (name?: string): TemplateSceneSpec => templateSpec('commerce', name || 'CommerceHeroPedestal', 9000);
const createDashboardSpec = (name?: string): TemplateSceneSpec => templateSpec('dashboard', name || 'TelemetryMonitor', 8000);
const createPortfolioSpec = (name?: string): TemplateSceneSpec => templateSpec('portfolio', name || 'SculptureStudio', 8500);
const createSaasSpec = (name?: string): TemplateSceneSpec => templateSpec('saas', name || 'CloudChassis', 9500);
const createLandingSpec = (name?: string): TemplateSceneSpec => templateSpec('landing', name || 'LandingHeroMonolith', 10000);
const createApplicationSpec = (name?: string): TemplateSceneSpec => templateSpec('application', name || 'AppFeatureModel', 9000);
const createLogisticsSpec = (name?: string): TemplateSceneSpec => templateSpec('logistics', name || 'LogisticsPalletCluster', 8500);
const createVehicleSpec = (name?: string): TemplateSceneSpec => templateSpec('vehicle', name || 'TitanCruiser', 16000);

const ARCHETYPE_BUILDERS: Record<string, (name?: string) => TemplateSceneSpec> = {
  'game-character': createGameCharacterSpec,
  'game-prop': createGamePropSpec,
  'game-weapon': createGameWeaponSpec,
  'game-vehicle': createGameVehicleSpec,
  'game-environment': createGameEnvironmentSpec,
  'game-tileset': createGameTilesetSpec,
  'game-creature': createGameCreatureSpec,
  'game-building': createGameBuildingSpec,
  logistics: createLogisticsSpec,
  vehicle: createVehicleSpec,
  commerce: createCommerceSpec,
  dashboard: createDashboardSpec,
  portfolio: createPortfolioSpec,
  saas: createSaasSpec,
  landing: createLandingSpec,
  application: createApplicationSpec
};

function customizeSpecFromPrompt<T>(baseSpec: T, prompt = ''): T {
  if (!baseSpec) return baseSpec;
  const spec = JSON.parse(JSON.stringify(baseSpec)) as { nodes: Array<{ name: string; material?: Record<string, unknown> }> };
  const p = prompt.toLowerCase();

  let primaryColor: string | null = null;
  let neonColor: string | null = null;
  if (p.includes('crimson') || p.includes('red') || p.includes('ruby')) primaryColor = '#dc2626';
  else if (p.includes('azure') || p.includes('blue') || p.includes('sapphire')) primaryColor = '#2563eb';
  else if (p.includes('emerald') || p.includes('green') || p.includes('jade')) primaryColor = '#059669';
  else if (p.includes('gold') || p.includes('yellow') || p.includes('amber')) primaryColor = '#d97706';
  else if (p.includes('purple') || p.includes('violet') || p.includes('amethyst')) primaryColor = '#7c3aed';
  else if (p.includes('obsidian') || p.includes('black') || p.includes('charcoal')) primaryColor = '#0f172a';
  else if (p.includes('platinum') || p.includes('white') || p.includes('silver')) primaryColor = '#f8fafc';

  if (p.includes('cyan') || p.includes('neon') || p.includes('electric') || p.includes('glow')) neonColor = '#06b6d4';
  else if (p.includes('laser') || p.includes('plasma')) neonColor = '#ec4899';

  if (primaryColor) {
    for (const node of spec.nodes) {
      if (node.material && (node.name.includes('body') || node.name.includes('torso') || node.name.includes('blade') || node.name.includes('hero') || node.name.includes('core'))) {
        node.material.color = primaryColor;
      }
    }
  }
  if (neonColor) {
    for (const node of spec.nodes) {
      if (node.material && (node.name.includes('visor') || node.name.includes('gem') || node.name.includes('beacon') || node.name.includes('ring') || node.name.includes('headlight'))) {
        node.material.emissive = neonColor;
        node.material.emissiveIntensity = 2.5;
      }
    }
  }
  return spec as T;
}

function createDefaultSceneSpec(
  archetype = 'application',
  name = 'HeroModel',
  targetPolycount: number | null = null
): TemplateSceneSpec {
  const norm = (archetype || 'application').toLowerCase();
  const builder = ARCHETYPE_BUILDERS[norm] || createApplicationSpec;
  const spec = builder(name);
  const budget = Number(targetPolycount);
  if (Number.isFinite(budget) && budget > 0) spec.target_polycount = budget;
  return spec;
}

const ARCHETYPES = Object.freeze(['auto', ...Object.keys(ARCHETYPE_BUILDERS).sort()]);

export {
  ARCHETYPES,
  LABEL_KEYWORD_PATTERN,
  validateSceneSpec,
  validateNode,
  createDefaultSceneSpec,
  inferArchetypeFromPrompt,
  resolveEffectiveArchetype,
  extractLabelText,
  stripLabelText,
  normalizePart,
  flattenParts,
  PART_PRIMITIVES,
  parseTurnaroundIntent,
  customizeSpecFromPrompt,
  clamp,
  normalizeVector3,
  normalizeColor,
  createGameCharacterSpec,
  createGamePropSpec,
  createGameWeaponSpec,
  createGameVehicleSpec,
  createGameEnvironmentSpec,
  createGameTilesetSpec,
  createGameCreatureSpec,
  createGameBuildingSpec,
  createCommerceSpec,
  createDashboardSpec,
  createPortfolioSpec,
  createSaasSpec,
  createLandingSpec,
  createApplicationSpec,
  createLogisticsSpec,
  createVehicleSpec
};
