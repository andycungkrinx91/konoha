#!/usr/bin/env node
'use strict';

/**
 * scripts/check_layers.ts — v3 Phase 0 layer boundary gate (issue #37).
 *
 * Reads the resolved-require graph that scripts/audit_src_boundaries.ts
 * already produces (`--json`), maps every src/ domain onto its target v3 layer,
 * and reports each cross-layer edge as allowed or forbidden by the rules in
 * docs/adr/ADR-0001-v3-layer-rules.md.
 *
 * Phase 0 is warn-only: it exits 0 even when it finds violations, because no
 * file has moved yet and the current tree is known to violate several rules.
 * `--enforce` (Phase 1) turns a violation into a non-zero exit code. No file is
 * moved, renamed or written by this script.
 *
 * Usage:
 *   node scripts/check_layers.ts              # warn-only report, exit 0
 *   node scripts/check_layers.ts --enforce    # exit 1 on any violation
 *   node scripts/check_layers.ts --json       # machine-readable report
 *   node scripts/check_layers.ts --graph FILE # classify a saved audit graph
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const AUDIT_SCRIPT = path.join(__dirname, 'audit_src_boundaries.ts');
const { checkWorkspaceSourceBoundaries } = require('./check_workspace_source_boundaries.ts');

// Five enforceable rules, one row per restricted layer (apps/ may use anything).
const LAYER_DEPENDENCIES = {
  contracts: [],
  primitives: [],
  kernel: ['contracts', 'primitives'],
  domain: ['contracts', 'primitives', 'kernel'],
  adapters: ['contracts', 'primitives', 'kernel', 'domain'],
  apps: ['contracts', 'primitives', 'kernel', 'domain', 'adapters']
};

// Provisional: the target structure does not exist yet, so current src/ domains
// are mapped onto their intended layer. Phase 1 replaces this table with a
// package.json-derived map once packages/* exist.
const PROVISIONAL_DOMAIN_LAYERS = {
  '(root)': 'kernel',
  file_tools: 'domain',
  workflow: 'domain',
  code_intel: 'domain',
  queue: 'domain',
  three_asset: 'domain',
  mcp: 'adapters',
  mcp_clients: 'adapters',
  web: 'adapters',
  bridge: 'adapters',
  telegram: 'adapters',
  harness: 'adapters',
  entry: 'apps'
};

function readGraph(graphPath) {
  if (graphPath) {
    return JSON.parse(fs.readFileSync(path.resolve(ROOT, graphPath), 'utf8'));
  }
  const run = spawnSync(process.execPath, [AUDIT_SCRIPT, '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  if (run.status !== 0) {
    const detail = (run.stderr || run.stdout || '').trim().split('\n').slice(-1)[0] || 'no output';
    throw new Error(`audit_src_boundaries.js --json exited ${run.status}: ${detail}`);
  }
  return JSON.parse(run.stdout);
}

function parseEdge(edge) {
  const [from, to] = edge.split(' -> ');
  return { from: from.trim(), to: to.trim() };
}

function isAllowed(fromLayer, toLayer) {
  if (fromLayer === toLayer) return true;
  const permitted = LAYER_DEPENDENCIES[fromLayer];
  if (!permitted) return false;
  return permitted.includes(toLayer);
}

function classify(graph) {
  const domainLayers = { ...PROVISIONAL_DOMAIN_LAYERS };
  for (const entry of graph.domains || []) {
    if (!domainLayers[entry.domain]) domainLayers[entry.domain] = 'unclassified';
  }

  const edges = (graph.domainEdges || []).map((entry) => {
    const { from, to } = parseEdge(entry.edge);
    const fromLayer = domainLayers[from];
    const toLayer = domainLayers[to];
    const classified = fromLayer !== 'unclassified' && toLayer !== 'unclassified';
    return {
      from,
      to,
      count: entry.count,
      fromLayer,
      toLayer,
      allowed: classified ? isAllowed(fromLayer, toLayer) : null
    };
  });

  const violations = edges.filter((edge) => edge.allowed === false);
  const unclassified = edges.filter((edge) => edge.allowed === null);
  return {
    domainLayers,
    edges,
    violations,
    unclassified,
    summary: {
      crossDomainEdges: edges.length,
      violatingEdges: violations.length,
      violatingRequires: violations.reduce((sum, edge) => sum + edge.count, 0),
      unclassifiedEdges: unclassified.length
    }
  };
}

const WORKSPACE_DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

interface WorkspacePackageMeta {
  name: string;
  group: string;
  dir: string;
  relPath: string;
  layer: string;
  pkg: Record<string, unknown>;
}

interface WorkspaceEdge {
  from: string;
  to: string | null;
  field: string;
  fromLayer: string;
  toLayer: string | null;
  allowed: boolean | null;
}

function collectWorkspaceManifests(rootDir = ROOT): WorkspacePackageMeta[] {
  const packages: WorkspacePackageMeta[] = [];
  for (const group of ['packages', 'apps']) {
    const groupDir = path.join(rootDir, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = path.join(groupDir, entry.name, 'package.json');
      if (!fs.existsSync(pkgPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const declaredLayer = pkg.konoha && typeof pkg.konoha.layer === 'string' ? pkg.konoha.layer : null;
      let layer = 'unclassified';
      if (declaredLayer) {
        layer = Object.prototype.hasOwnProperty.call(LAYER_DEPENDENCIES, declaredLayer) ? declaredLayer : 'unclassified';
      } else if (group === 'apps') {
        layer = 'apps';
      }
      packages.push({
        name: typeof pkg.name === 'string' ? pkg.name : '',
        group,
        dir: path.join(groupDir, entry.name),
        relPath: path.relative(rootDir, pkgPath),
        layer,
        pkg
      });
    }
  }
  return packages.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function buildWorkspaceEdge(
  pkgMeta: WorkspacePackageMeta,
  depName: string,
  field: string,
  byName: Map<string, WorkspacePackageMeta>
): WorkspaceEdge {
  const target = byName.get(depName);
  if (!target) {
    return {
      from: pkgMeta.name || pkgMeta.relPath,
      to: depName,
      field,
      fromLayer: pkgMeta.layer,
      toLayer: 'unclassified',
      allowed: null
    };
  }
  const selfDep = pkgMeta.name === target.name;
  const classified = pkgMeta.layer !== 'unclassified' && target.layer !== 'unclassified';
  return {
    from: pkgMeta.name,
    to: target.name,
    field,
    fromLayer: pkgMeta.layer,
    toLayer: target.layer,
    allowed: selfDep ? false : (classified ? isAllowed(pkgMeta.layer, target.layer) : null)
  };
}

function collectPackageWorkspaceEdges(
  pkgMeta: WorkspacePackageMeta,
  byName: Map<string, WorkspacePackageMeta>
): WorkspaceEdge[] {
  const edges: WorkspaceEdge[] = [];
  for (const field of WORKSPACE_DEP_FIELDS) {
    const section = pkgMeta.pkg[field];
    if (!section || typeof section !== 'object') continue;
    for (const depName of Object.keys(section)) {
      if (!depName.startsWith('@konoha/') && !byName.has(depName)) continue;
      edges.push(buildWorkspaceEdge(pkgMeta, depName, field, byName));
    }
  }
  return edges;
}

function checkWorkspacePackages(rootDir = ROOT) {
  const manifests = collectWorkspaceManifests(rootDir);
  const byName = new Map<string, WorkspacePackageMeta>(manifests.filter((m) => m.name).map((m) => [m.name, m]));
  const edges: WorkspaceEdge[] = [];
  const unclassified: WorkspaceEdge[] = [];

  for (const pkgMeta of manifests) {
    if (pkgMeta.layer === 'unclassified' || !pkgMeta.name) {
      unclassified.push({
        from: pkgMeta.name || pkgMeta.relPath,
        to: null,
        field: 'konoha.layer',
        fromLayer: pkgMeta.layer,
        toLayer: null,
        allowed: null
      });
    }
    edges.push(...collectPackageWorkspaceEdges(pkgMeta, byName));
  }

  const violations = edges.filter((edge) => edge.allowed === false);
  const unclassifiedEdges = edges.filter((edge) => edge.allowed === null);
  unclassified.push(...unclassifiedEdges);
  const source = checkWorkspaceSourceBoundaries({
    rootDir,
    manifests,
    isAllowedLayer: isAllowed
  });
  return {
    packages: manifests.map((m) => ({ name: m.name, relPath: m.relPath, layer: m.layer })),
    edges,
    violations,
    unclassified,
    source,
    summary: {
      packages: manifests.length,
      workspaceEdges: edges.length,
      violatingEdges: violations.length,
      unclassifiedEdges: unclassified.length,
      sourceFilesScanned: source.filesScanned,
      sourceFileTypeCounts: source.fileTypeCounts,
      sourceEdgesChecked: source.edgesChecked,
      sourceCrossPackageEdges: source.crossPackageEdges,
      sourceViolations: source.violations.length,
      sourceDynamicDiagnostics: source.dynamicDiagnostics,
      sourceUnresolvedDiagnostics: source.unresolvedDiagnostics,
      sourceUndeclaredDependencies: source.undeclaredDependencies,
      sourceForbiddenEdges: source.forbiddenEdges,
      sourceUnclassifiedEdges: source.unclassifiedEdges,
      sourceExemptedCount: source.exemptedCount
    }
  };
}

function main(argv) {
  const enforce = argv.includes('--enforce');
  const asJson = argv.includes('--json');
  const graphFlag = argv.indexOf('--graph');
  const graphPath = graphFlag === -1 ? null : argv[graphFlag + 1];
  const wsFlag = argv.indexOf('--workspace-root');
  let workspaceRoot = ROOT;
  if (wsFlag !== -1) {
    const rawWs = argv[wsFlag + 1];
    if (!rawWs || !fs.existsSync(path.resolve(ROOT, rawWs))) {
      console.error('✖ Layer check received invalid --workspace-root path.');
      return 2;
    }
    workspaceRoot = path.resolve(ROOT, rawWs);
  }

  let graph;
  try {
    graph = readGraph(graphPath);
  } catch (err) {
    console.error(`✖ Layer check could not read the dependency graph: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  const result = classify(graph);
  const workspace = checkWorkspacePackages(workspaceRoot);
  const mode = enforce ? 'enforce' : 'warn';
  const hasViolations =
    result.violations.length > 0 ||
    workspace.violations.length > 0 ||
    workspace.source.violations.some((v) => v.rule === 'forbidden-layer' || v.rule === 'undeclared-dependency');
  const hasUnclassified =
    result.unclassified.length > 0 ||
    workspace.unclassified.length > 0 ||
    workspace.source.violations.some((v) => v.rule !== 'forbidden-layer' && v.rule !== 'undeclared-dependency');
  const includeEdges = argv.includes('--include-edges');
  const workspaceForJson = includeEdges ? workspace : {
    ...workspace,
    source: {
      filesScanned: workspace.source.filesScanned,
      fileTypeCounts: workspace.source.fileTypeCounts,
      edgesChecked: workspace.source.edgesChecked,
      crossPackageEdges: workspace.source.crossPackageEdges,
      dynamicDiagnostics: workspace.source.dynamicDiagnostics,
      unresolvedDiagnostics: workspace.source.unresolvedDiagnostics,
      undeclaredDependencies: workspace.source.undeclaredDependencies,
      forbiddenEdges: workspace.source.forbiddenEdges,
      unclassifiedEdges: workspace.source.unclassifiedEdges,
      exemptedCount: workspace.source.exemptedCount,
      violations: workspace.source.violations,
      exempted: workspace.source.edges
        .filter((e) => Boolean(e.exemptedBy))
        .map((e) => ({ id: e.exemptedBy, sourceFile: e.sourceFile, line: e.line, column: e.column, kind: e.kind, specifier: e.specifier }))
    }
  };
  const report = {
    mode,
    rules: LAYER_DEPENDENCIES,
    domainLayers: result.domainLayers,
    summary: result.summary,
    violations: result.violations,
    unclassified: result.unclassified,
    workspace: workspaceForJson
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return enforce && (hasViolations || hasUnclassified) ? 1 : 0;
  }

  console.log(`v3 layer boundary check — mode: ${mode}`);
  console.log(`Cross-domain edges: ${result.summary.crossDomainEdges}`);
  console.log(`Violating edges: ${result.summary.violatingEdges} (${result.summary.violatingRequires} requires)`);
  console.log(
    `Workspace packages: ${workspace.summary.packages} checked, ` +
    `${workspace.summary.workspaceEdges} edges, ` +
    `${workspace.summary.violatingEdges} violating, ` +
    `${workspace.summary.unclassifiedEdges} unclassified`
  );
  const fileTypeBreakdown = Object.entries(workspace.summary.sourceFileTypeCounts || {})
    .map(([ext, count]) => `${ext}: ${count}`)
    .join(', ');
  const fileSummary = fileTypeBreakdown
    ? `${workspace.summary.sourceFilesScanned} files (${fileTypeBreakdown})`
    : `${workspace.summary.sourceFilesScanned} files`;
  console.log(
    `Workspace source imports: ${fileSummary}, ` +
    `${workspace.summary.sourceEdgesChecked} edges (${workspace.summary.sourceCrossPackageEdges} cross-package), ` +
    `${workspace.summary.sourceViolations} violations, ` +
    `${workspace.summary.sourceExemptedCount} exempted`
  );
  if (result.unclassified.length > 0) {
    console.log(`Unclassified edges: ${result.summary.unclassifiedEdges} — add the domain to PROVISIONAL_DOMAIN_LAYERS`);
    for (const edge of result.unclassified.slice(0, 10)) {
      console.log(`  ?  ${edge.from} -> ${edge.to} (${edge.count})`);
    }
  }
  for (const edge of result.violations.slice(0, 15)) {
    console.log(`  ✖  ${edge.count.toString().padStart(4)}  ${edge.from} (${edge.fromLayer}) -> ${edge.to} (${edge.toLayer})`);
  }
  if (result.violations.length > 15) {
    console.log(`  ... ${result.violations.length - 15} more violating edges (use --json for the full list)`);
  }
  for (const item of workspace.unclassified.slice(0, 10)) {
    console.log(`  ?  workspace ${item.from}${item.to ? ` -> ${item.to}` : ''} [${item.field}]`);
  }
  for (const edge of workspace.violations.slice(0, 15)) {
    console.log(`  ✖  workspace ${edge.from} (${edge.fromLayer}) -> ${edge.to} (${edge.toLayer}) [${edge.field}]`);
  }
  for (const v of workspace.source.violations.slice(0, 25)) {
    const targetInfo = v.targetPackage ? `${v.targetPackage} (${v.targetFile || 'unresolved'})` : (v.targetFile || v.specifier);
    console.log(`  ✖  source [${v.rule}] ${v.sourceFile}:${v.line}:${v.column} (${v.kind}${v.typeOnly ? ', type-only' : ''}) -> ${targetInfo}`);
  }
  if (workspace.source.violations.length > 25) {
    console.log(`  ... ${workspace.source.violations.length - 25} more source violations (use --json for the full list)`);
  }

  if (!hasViolations && !hasUnclassified) {
    console.log('✔ Every cross-domain and workspace edge respects the v3 layer rules.');
    return 0;
  }
  if (!enforce) {
    console.log('⚠ Phase 0 is warn-only: the current tree predates the v3 layout, so these edges are expected.');
    return 0;
  }
  console.error('✖ Layer boundary violated.');
  return 1;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = {
  LAYER_DEPENDENCIES,
  PROVISIONAL_DOMAIN_LAYERS,
  classify,
  collectWorkspaceManifests,
  checkWorkspacePackages,
  isAllowed,
  main
};
