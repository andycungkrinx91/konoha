#!/usr/bin/env node
'use strict';

/**
 * Guards the v3 layer gate (ADR-0001) and its CI wiring.
 *
 * The live tree is expected to violate several rules until Phase 1, so the
 * contract tested here is the script's behaviour on a known graph, not the
 * current violation count.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'check_layers.ts');
const workflow = path.join(root, '.github', 'workflows', 'cross-platform.yml');
const { classify, isAllowed, LAYER_DEPENDENCIES } = require(script);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-layers-'));

function runScript(args) {
  return cp.spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
}

function writeGraph(name, domainEdges, domains) {
  const file = path.join(tmp, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify({
    inventory: { resolvedEdges: domainEdges.reduce((sum, edge) => sum + edge.count, 0) },
    domains: (domains || []).map((domain) => ({ domain, files: 1 })),
    domainEdges: domainEdges.map((edge) => ({ edge: `${edge.from} -> ${edge.to}`, count: edge.count }))
  }));
  return file;
}

try {
  assert.deepStrictEqual(LAYER_DEPENDENCIES.contracts, [], 'contracts must depend on nothing');
  assert.deepStrictEqual(LAYER_DEPENDENCIES.primitives, [], 'primitives must depend on nothing');
  assert.strictEqual(isAllowed('kernel', 'adapters'), false, 'kernel must not reach into adapters');
  assert.strictEqual(isAllowed('domain', 'adapters'), false, 'domain must not reach into adapters');
  assert.strictEqual(isAllowed('adapters', 'apps'), false, 'adapters must not reach into apps');
  assert.strictEqual(isAllowed('adapters', 'domain'), true, 'adapters may depend on domain');
  assert.strictEqual(isAllowed('domain', 'kernel'), true, 'domain may depend on kernel');
  assert.strictEqual(isAllowed('domain', 'domain'), true, 'same-layer edges are cohesion, not a crossing');
  assert.strictEqual(isAllowed('apps', 'adapters'), true, 'apps may use anything');

  const mixed = classify({
    domains: [{ domain: 'workflow' }, { domain: 'mcp' }, { domain: 'mystery' }],
    domainEdges: [
      { edge: 'mcp -> workflow', count: 2 },
      { edge: 'workflow -> mcp', count: 3 },
      { edge: 'workflow -> mystery', count: 1 }
    ]
  });
  assert.strictEqual(mixed.summary.violatingEdges, 1, 'only workflow -> mcp breaks a rule');
  assert.strictEqual(mixed.summary.violatingRequires, 3, 'violation weight is the require count');
  assert.strictEqual(mixed.summary.unclassifiedEdges, 1, 'an unknown domain is unclassified, not allowed');
  assert.strictEqual(mixed.edges[0].allowed, true, 'adapters -> domain is allowed');

  const violatingGraph = writeGraph('violating', [{ from: 'workflow', to: 'mcp', count: 3 }], ['workflow', 'mcp']);
  const cleanGraph = writeGraph('clean', [{ from: 'mcp', to: 'workflow', count: 3 }], ['mcp', 'workflow']);

  const warnOnViolation = runScript(['--graph', violatingGraph]);
  assert.strictEqual(warnOnViolation.status, 0, `warn mode must not fail: ${warnOnViolation.stderr}`);
  assert.match(warnOnViolation.stdout, /mode: warn/, 'report names its mode');

  const enforceOnViolation = runScript(['--graph', violatingGraph, '--enforce']);
  assert.strictEqual(enforceOnViolation.status, 1, 'enforce mode must fail on a forbidden edge');

  const enforceOnClean = runScript(['--graph', cleanGraph, '--enforce']);
  assert.strictEqual(enforceOnClean.status, 0, `enforce mode must pass a clean graph: ${enforceOnClean.stderr}`);

  const jsonRun = runScript(['--graph', violatingGraph, '--json']);
  const report = JSON.parse(jsonRun.stdout);
  assert.strictEqual(report.mode, 'warn');
  assert.strictEqual(report.summary.violatingEdges, 1);
  assert.strictEqual(report.violations[0].fromLayer, 'domain');
  assert.strictEqual(report.violations[0].toLayer, 'adapters');

  const missingGraph = runScript(['--graph', path.join(tmp, 'absent.json')]);
  assert.strictEqual(missingGraph.status, 2, 'an unreadable graph is an infrastructure error, not a pass');

  const liveRun = runScript(['--json']);
  assert.strictEqual(liveRun.status, 0, `live audit must succeed: ${liveRun.stderr}`);
  const live = JSON.parse(liveRun.stdout);
  assert.ok(live.summary.crossDomainEdges > 0, 'the live graph has cross-domain edges');
  assert.strictEqual(live.summary.unclassifiedEdges, 0, 'every current src/ domain has a layer assignment');

  const workflowText = fs.readFileSync(workflow, 'utf8');
  assert.ok(workflowText.includes('scripts/check_layers.ts'), 'the layer gate is wired into CI');
  assert.ok(fs.existsSync(path.join(root, 'docs', 'adr', 'ADR-0001-v3-layer-rules.md')), 'ADR-0001 exists');
  assert.ok(fs.existsSync(path.join(root, 'docs', 'adr', 'ADR-0002-contracts-package.md')), 'ADR-0002 exists');

  console.log('check_layers: 28 assertions passed (5 rules, classification, warn/enforce, CI wiring)');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
