#!/usr/bin/env node
'use strict';

/**
 * scripts/audit_src_boundaries.ts — Issue #25 dependency audit.
 *
 * Builds a source-derived dependency graph over canonical src/**\/*.ts modules
 * (and any unmigrated non-shim src/**\/*.js files, excluding src/templates/,
 * declaration files, and compiled-output shims), then reports:
 *
 *   - in-degree hubs (modules many others reach into),
 *   - cycles (Tarjan SCC over the resolved runtime edges),
 *   - cross-domain edges and the direction they run,
 *   - dynamic/computed requires that a static graph cannot resolve,
 *   - root-level src/*.ts files by in-degree.
 *
 * Read-only: writes nothing unless --json is passed, which prints the graph.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

const ENTRY_ROOT_MODULES = new Set([
  'server.ts',
  'file_tools_mcp.ts',
  'file_tools_mcp_bridges.ts',
  'file_tools_launcher.ts',
  'web_server.ts',
  'prompt_hook.ts'
]);

const HARNESS_ROOT_MODULES = new Set([
  'agent_crud.ts',
  'agent_deployer.ts',
  'agent_manager.ts',
  'agent_storage.ts',
  'antigravity_agent_types.ts',
  'antigravity_agents.ts',
  'antigravity_manager.ts',
  'antigravity_subagent_hook.ts',
  'antigravity_tool_sanitize_hook.ts',
  'codex_manager.ts',
  'codex_manager_helpers.ts',
  'cursor_bootstrap.ts',
  'cursor_manager.ts',
  'cursor_rules.ts',
  'doctor.ts',
  'doctor_3d.ts',
  'file_tools_router.ts',
  'file_tools_router_paths.ts',
  'mcp_clients_manager.ts',
  'omp_manager.ts',
  'omp_templates.ts',
  'opencode_manager.ts',
  'pi_blocker_template.ts',
  'pi_manager.ts',
  'pi_workflow_mandate.ts',
  'project_konoha_mcp_guardrail.ts',
  'skill_manager.ts'
]);

const IMPORT_FROM_RE = /\b(?:import|export)\s+[^'"\n]*?\bfrom\s+['"](\.[^'"]+)['"]/g;
const SIDE_EFFECT_IMPORT_RE = /^\s*import\s+['"](\.[^'"]+)['"]/gm;
const STATIC_REQUIRE_RE = /\brequire\(\s*['"](\.[^'"]+)['"]\s*\)/g;
const DYNAMIC_IMPORT_RE = /\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g;
const DYNAMIC_REQUIRE_RE = /\brequire\(\s*(?!['"])/g;

function walk(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  const tsStems = new Set(
    entries
      .filter(e => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') && !e.name.endsWith('.test.ts'))
      .map(e => e.name.slice(0, -3))
  );
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'templates' || entry.name === 'node_modules') continue;
      walk(full, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    } else if (entry.name.endsWith('.js') && !tsStems.has(entry.name.slice(0, -3))) {
      out.push(full);
    }
  }
  return out;
}

function skipQuotedLiteral(source, start) {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === '\\' && i + 1 < source.length) {
      i += 2;
      continue;
    }
    if (source[i] === quote) return { slice: source.slice(start, i + 1), nextIndex: i + 1 };
    i += 1;
  }
  return { slice: source.slice(start), nextIndex: source.length };
}

function skipCommentToken(source, start) {
  const next = source[start + 1];
  if (next === '/') {
    let end = source.indexOf('\n', start + 2);
    if (end === -1) end = source.length;
    return { newlines: '', nextIndex: end };
  }
  if (next === '*') {
    let i = start + 2;
    let newlines = '';
    while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
      if (source[i] === '\n') newlines += '\n';
      i += 1;
    }
    return { newlines, nextIndex: Math.min(source.length, i + 2) };
  }
  return null;
}

function stripCommentsAndTypeOnlyImports(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const lit = skipQuotedLiteral(source, i);
      out += lit.slice;
      i = lit.nextIndex;
      continue;
    }
    if (ch === '/') {
      const cmt = skipCommentToken(source, i);
      if (cmt) {
        out += cmt.newlines;
        i = cmt.nextIndex;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out
    .replace(/^\s*(?:import|export)\s+type\s+[\s\S]*?(?:from\s+['"][^'"]+['"]|require\s*\(\s*['"][^'"]+['"]\s*\))\s*;?/gm, '')
    .replace(/\btypeof\s+import\s*\(\s*['"][^'"]+['"]\s*\)/g, 'unknown');
}

function extractLocalSpecifiers(source: string): { specifiers: string[]; dynamicCount: number } {
  const cleaned = stripCommentsAndTypeOnlyImports(source);
  const specs = new Set<string>();
  for (const re of [IMPORT_FROM_RE, SIDE_EFFECT_IMPORT_RE, STATIC_REQUIRE_RE, DYNAMIC_IMPORT_RE]) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(cleaned)) !== null) {
      specs.add(match[1]);
    }
  }
  DYNAMIC_REQUIRE_RE.lastIndex = 0;
  const dynamicCount = (cleaned.match(DYNAMIC_REQUIRE_RE) || []).length;
  return { specifiers: [...specs], dynamicCount };
}

function resolveCandidateTarget(candidate) {
  try {
    if (!fs.statSync(candidate).isFile()) return null;
  } catch (_) {
    return null;
  }
  if (!candidate.endsWith('.js')) return candidate;
  const tsSibling = `${candidate.slice(0, -3)}.ts`;
  return fs.existsSync(tsSibling) ? tsSibling : candidate;
}

function resolveSpecifier(fromFile, specifier) {
  const rawBase = path.resolve(path.dirname(fromFile), specifier);
  const noExt = rawBase.replace(/\.(js|ts)$/, '');
  const candidates = /\.(js|ts)$/.test(rawBase)
    ? [`${noExt}.ts`, rawBase]
    : [`${rawBase}.ts`, rawBase, `${rawBase}.js`, `${rawBase}.json`, path.join(rawBase, 'index.ts'), path.join(rawBase, 'index.js')];

  for (const candidate of candidates) {
    const resolved = resolveCandidateTarget(candidate);
    if (resolved) return resolved;
  }
  return null;
}

function domainOf(absPath) {
  const parts = path.relative(SRC, absPath).split(path.sep);
  if (parts.length === 1) {
    if (ENTRY_ROOT_MODULES.has(parts[0])) return 'entry';
    if (HARNESS_ROOT_MODULES.has(parts[0])) return 'harness';
    return '(root)';
  }
  if (parts[0] === 'mcp' && parts[1] === 'three_asset') return 'three_asset';
  return parts[0];
}

interface DepEdge {
  from: string;
  to: string;
}

interface DynamicRequireEntry {
  file: string;
  count: number;
}

interface UnresolvedRequireEntry {
  from: string;
  specifier: string;
}

function buildGraph() {
  const files = walk(SRC);
  const edges: DepEdge[] = [];
  const dynamic: DynamicRequireEntry[] = [];
  const unresolved: UnresolvedRequireEntry[] = [];
  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();

  for (const file of files) {
    let source: string;
    try {
      source = fs.readFileSync(file, 'utf8');
    } catch (_) {
      continue;
    }
    const { specifiers, dynamicCount } = extractLocalSpecifiers(source);
    for (const spec of specifiers) {
      const target = resolveSpecifier(file, spec);
      if (!target || !target.startsWith(SRC)) {
        if (!target) unresolved.push({ from: file, specifier: spec });
        continue;
      }
      if (target === file) continue;
      edges.push({ from: file, to: target });
      inDegree.set(target, (inDegree.get(target) || 0) + 1);
      outDegree.set(file, (outDegree.get(file) || 0) + 1);
    }
    if (dynamicCount > 0) dynamic.push({ file, count: dynamicCount });
  }

  return { files, edges, dynamic, unresolved, inDegree, outDegree };
}

function popComponent(node: string, stack: string[], onStack: Set<string>): string[] {
  const component: string[] = [];
  while (stack.length > 0) {
    const member = stack.pop();
    if (member === undefined) break;
    onStack.delete(member);
    component.push(member);
    if (member === node) break;
  }
  return component;
}

// Tarjan's strongly connected components: every SCC with more than one node is a cycle.
function findCycles(files: string[], edges: DepEdge[]): string[][] {
  const adjacency = new Map<string, string[]>(files.map(file => [file, []]));
  for (const edge of edges) {
    const neighbors = adjacency.get(edge.from);
    if (neighbors) neighbors.push(edge.to);
  }
  let index = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];

  function strongConnect(node: string) {
    indices.set(node, index);
    low.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);

    for (const next of adjacency.get(node) || []) {
      if (!indices.has(next)) {
        strongConnect(next);
        low.set(node, Math.min(low.get(node) ?? index, low.get(next) ?? index));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) ?? index, indices.get(next) ?? index));
      }
    }

    if (low.get(node) === indices.get(node)) {
      const component = popComponent(node, stack, onStack);
      if (component.length > 1) components.push(component);
    }
  }

  for (const file of files) {
    if (!indices.has(file)) strongConnect(file);
  }
  return components;
}

function rel(file: string): string {
  return path.relative(ROOT, file);
}

function main() {
  const graph = buildGraph();
  const cycles = findCycles(graph.files, graph.edges);

  const domainEdges = new Map<string, number>();
  for (const edge of graph.edges) {
    const from = domainOf(edge.from);
    const to = domainOf(edge.to);
    if (from === to) continue;
    const key = `${from} -> ${to}`;
    domainEdges.set(key, (domainEdges.get(key) || 0) + 1);
  }

  const rootFiles = graph.files.filter(file => domainOf(file) === '(root)');
  const rootByInDegree = rootFiles
    .map(file => ({ file: rel(file), inDegree: graph.inDegree.get(file) || 0 }))
    .sort((a, b) => b.inDegree - a.inDegree);

  const topHubs = [...graph.inDegree.entries()]
    .map(([file, count]) => ({ file: rel(file), inDegree: count }))
    .sort((a, b) => b.inDegree - a.inDegree)
    .slice(0, 25);

  const report = {
    generatedAt: new Date().toISOString(),
    inventory: {
      runtimeJsFiles: graph.files.length,
      rootLevelJs: rootFiles.length,
      resolvedEdges: graph.edges.length,
      unresolvedRelativeRequires: graph.unresolved.length,
      filesWithDynamicRequire: graph.dynamic.length
    },
    domains: [...new Set(graph.files.map(domainOf))].sort().map(domain => ({
      domain,
      files: graph.files.filter(file => domainOf(file) === domain).length
    })),
    domainEdges: [...domainEdges.entries()].map(([key, count]) => ({ edge: key, count })).sort((a, b) => b.count - a.count),
    cycles: cycles.map(component => component.map(rel).sort()),
    topHubs,
    rootByInDegree,
    dynamicRequires: graph.dynamic.map(item => ({ file: rel(item.file), count: item.count })).sort((a, b) => b.count - a.count),
    unresolved: graph.unresolved.map(item => ({ from: rel(item.from), specifier: item.specifier }))
  };

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`src boundary audit — ${report.inventory.runtimeJsFiles} runtime JS files\n`);
  console.log('Inventory:', JSON.stringify(report.inventory, null, 1));
  console.log('\nDomains:', report.domains.map(d => `${d.domain}=${d.files}`).join(' '));
  console.log('\nCross-domain edges (top 15):');
  for (const edge of report.domainEdges.slice(0, 15)) console.log(`  ${edge.count.toString().padStart(4)}  ${edge.edge}`);
  console.log(`\nCycles: ${report.cycles.length}`);
  for (const cycle of report.cycles.slice(0, 10)) console.log(`  ${cycle.join(' <-> ')}`);
  console.log('\nTop in-degree hubs:');
  for (const hub of report.topHubs.slice(0, 15)) console.log(`  ${hub.inDegree.toString().padStart(4)}  ${hub.file}`);
  console.log(`\nFiles with dynamic require: ${report.dynamicRequires.length}`);
  for (const item of report.dynamicRequires.slice(0, 10)) console.log(`  ${item.count.toString().padStart(3)}  ${item.file}`);
}

main();
