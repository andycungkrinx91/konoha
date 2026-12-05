/**
 * Dynamic refine-instruction suggestion builder for RefinePanel.svelte.
 * Always targets real part names on the active 3D asset instead of hardcoded
 * Sci-Fi placeholders like "reactor core" or "hull plate".
 */

export function humanizePartName(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function extractPartNamesFromSpec(spec: unknown): string[] {
  if (!spec) return [];
  let parsed: unknown = spec;
  if (typeof spec === 'string') {
    try {
      parsed = JSON.parse(spec);
    } catch {
      return [];
    }
  }
  const obj = parsed as { nodes?: Array<{ name?: string }> } | null;
  if (!obj || !Array.isArray(obj.nodes)) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const node of obj.nodes) {
    const raw = typeof node?.name === 'string' ? node.name.trim() : '';
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    names.push(raw);
  }
  return names;
}

export function buildRefineExamplePrompts(partNames: readonly string[] = []): string[] {
  const clean = partNames
    .map((p) => humanizePartName(p))
    .filter(Boolean);

  if (clean.length === 0) {
    return [
      'make the whole model gold',
      'make it 20% bigger',
      'turn all parts matte black',
      'make the whole model glossy red'
    ];
  }

  const p0 = clean[0];
  const p1 = clean[1] || p0;
  const p2 = clean[2] || p0;
  const p3 = clean[3] || p1;

  return [
    `make the ${p0} gold`,
    `make the ${p1} bigger`,
    `turn the ${p2} red glossy`,
    `make the ${p3} matte black`
  ];
}
