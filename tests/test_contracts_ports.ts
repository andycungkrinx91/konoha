#!/usr/bin/env node
'use strict';

/**
 * Guards `packages/contracts` against the two ways a contracts package rots:
 * it grows a runtime, or its declared ports stop matching the modules that are
 * supposed to implement them.
 *
 * ADR-0002 requires the package to be runtime-free and to be the single place a
 * port is defined. Neither property survives on review alone, so both are
 * asserted here.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CONTRACTS_DIR = path.join(ROOT, 'packages', 'contracts');
const SRC_DIR = path.join(CONTRACTS_DIR, 'src');

const portsDoc = JSON.parse(fs.readFileSync(path.join(SRC_DIR, 'ports.json'), 'utf8'));
const ports = portsDoc.ports;

function missingMembers(port, implementer) {
  if (implementer === null || typeof implementer !== 'object') {
    return [...port.functions, ...port.objects];
  }
  const missing: string[] = [];
  for (const name of port.functions) {
    if (typeof implementer[name] !== 'function') missing.push(name);
  }
  for (const name of port.objects) {
    if (implementer[name] === undefined || implementer[name] === null) missing.push(name);
  }
  return missing;
}

function listTsFiles() {
  return fs.readdirSync(SRC_DIR).filter((name) => name.endsWith('.ts')).sort();
}

function checkEveryPortIsSatisfied() {
  assert.ok(Array.isArray(ports) && ports.length >= 5, `expected at least 5 ports, got ${ports.length}`);

  const seen = new Set();
  for (const port of ports) {
    assert.ok(port.name, 'every port needs a name');
    assert.ok(!seen.has(port.name), `duplicate port name: ${port.name}`);
    seen.add(port.name);

    const directTarget = path.join(ROOT, port.implementedBy);
    const compiledTarget = path.join(ROOT, 'dist', port.implementedBy);
    const target = fs.existsSync(directTarget) ? directTarget : compiledTarget;
    assert.ok(fs.existsSync(target), `${port.name} names a missing implementer: ${port.implementedBy}`);

    const implementer = require(target);
    const missing = missingMembers(port, implementer);
    assert.deepStrictEqual(
      missing,
      [],
      `${port.name} is not satisfied by ${port.implementedBy}; missing: ${missing.join(', ')}`
    );
    console.log(`  ok   ${port.name} satisfied by ${port.implementedBy}`);
  }
}

function checkPortsJsonMatchesInterfaces() {
  const sources = listTsFiles().map((name) => fs.readFileSync(path.join(SRC_DIR, name), 'utf8')).join('\n');
  for (const port of ports) {
    assert.ok(
      new RegExp(`export interface ${port.name}\\b`).test(sources),
      `ports.json declares ${port.name} but no .ts file exports that interface`
    );
  }
  console.log(`  ok   all ${ports.length} declared ports have a matching TypeScript interface`);
}

function checkPackageIsRuntimeFree() {
  const pkg = JSON.parse(fs.readFileSync(path.join(CONTRACTS_DIR, 'package.json'), 'utf8'));
  assert.ok(!pkg.main, 'contracts must not declare a runtime entry point');
  assert.strictEqual(pkg.konoha && pkg.konoha.runtimeFree, true, 'package.json must assert konoha.runtimeFree');

  for (const name of listTsFiles()) {
    const source = fs.readFileSync(path.join(SRC_DIR, name), 'utf8');
    assert.ok(!/\brequire\s*\(/.test(source), `packages/contracts/src/${name} must not call require()`);
    assert.ok(
      !/^\s*import\s+[^t]/m.test(source),
      `packages/contracts/src/${name} must not import a runtime value; use \`import type\``
    );
    assert.ok(
      !/console\.(log|error|warn)/.test(source),
      `packages/contracts/src/${name} must not perform I/O`
    );
  }
  console.log(`  ok   ${listTsFiles().length} contract files are runtime-free`);
}

function checkMissingMemberIsDetected() {
  const fakePort = { name: 'FakePort', functions: ['present', 'absent'], objects: ['CONST'] };

  assert.deepStrictEqual(missingMembers(fakePort, { present() {}, CONST: 1 }), ['absent']);
  assert.deepStrictEqual(missingMembers(fakePort, {}), ['present', 'absent', 'CONST']);
  assert.deepStrictEqual(missingMembers(fakePort, null), ['present', 'absent', 'CONST']);
  console.log('  ok   a missing member is reported rather than ignored');
}

function main() {
  console.log('test_contracts_ports');
  checkEveryPortIsSatisfied();
  checkPortsJsonMatchesInterfaces();
  checkPackageIsRuntimeFree();
  checkMissingMemberIsDetected();
  console.log('\nAll test_contracts_ports checks passed successfully!');
}

try {
  main();
} catch (err) {
  const e = err as { stack?: string };
  console.error(e && e.stack ? e.stack : err);
  process.exitCode = 1;
}
