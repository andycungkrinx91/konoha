#!/usr/bin/env node
'use strict';

/**
 * scripts/check_layers.js — v3 Phase 0 layer boundary gate (issue #37).
 *
 * Reads the resolved-require graph that scripts/audit_src_boundaries.js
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
 *   node scripts/check_layers.js              # warn-only report, exit 0
 *   node scripts/check_layers.js --enforce    # exit 1 on any violation
 *   node scripts/check_layers.js --json       # machine-readable report
 *   node scripts/check_layers.js --graph FILE # classify a saved audit graph
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const AUDIT_SCRIPT = path.join(__dirname, 'audit_src_boundaries.js');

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
  file_tools: 'primitives',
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

function main(argv) {
  const enforce = argv.includes('--enforce');
  const asJson = argv.includes('--json');
  const graphFlag = argv.indexOf('--graph');
  const graphPath = graphFlag === -1 ? null : argv[graphFlag + 1];

  let graph;
  try {
    graph = readGraph(graphPath);
  } catch (err) {
    console.error(`✖ Layer check could not read the dependency graph: ${err.message}`);
    return 2;
  }

  const result = classify(graph);
  const mode = enforce ? 'enforce' : 'warn';
  const report = {
    mode,
    rules: LAYER_DEPENDENCIES,
    domainLayers: result.domainLayers,
    summary: result.summary,
    violations: result.violations,
    unclassified: result.unclassified
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return enforce && result.violations.length > 0 ? 1 : 0;
  }

  console.log(`v3 layer boundary check — mode: ${mode}`);
  console.log(`Cross-domain edges: ${result.summary.crossDomainEdges}`);
  console.log(`Violating edges: ${result.summary.violatingEdges} (${result.summary.violatingRequires} requires)`);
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

  if (result.violations.length === 0 && result.unclassified.length === 0) {
    console.log('✔ Every cross-domain edge respects the v3 layer rules.');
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
  isAllowed,
  main
};
