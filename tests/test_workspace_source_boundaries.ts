#!/usr/bin/env node
'use strict';

/**
 * Isolated fixture regression suite for workspace source-level boundary checks (Issue #67).
 * Never depends on the live repository's import counts or layout.
 */

const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CHECK_LAYERS = path.join(ROOT, 'scripts', 'check_layers.ts');
const { isAllowed, collectWorkspaceManifests } = require(CHECK_LAYERS);
const { checkWorkspaceSourceBoundaries } = require(path.join(ROOT, 'scripts', 'check_workspace_source_boundaries.ts'));
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

function writeFile(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function makeFixture(base: string, name: string): string {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  writeFile(dir, 'tsconfig.json', JSON.stringify({
    compilerOptions: {
      paths: {
        '@ws/contracts': ['./packages/contracts/src/index.ts'],
        '@ws/kernel': ['./packages/kernel/src/index.ts'],
        '@ws/kernel/*': ['./packages/kernel/src/*.ts'],
        '@ws/domain-a': ['./packages/domain-a/src/index.ts'],
        '@ws/domain-b': ['./packages/domain-b/src/index.ts'],
        '@ws/adapters': ['./packages/adapters/src/index.ts']
      }
    }
  }, null, 2));
  return dir;
}

function addPkg(root: string, relDir: string, name: string, layer: string | null, deps: Record<string, string> = {}, devDeps: Record<string, string> = {}): void {
  const pkg: Record<string, unknown> = { name, version: '0.0.0', private: true };
  if (layer !== null) pkg.konoha = { layer };
  if (Object.keys(deps).length > 0) pkg.dependencies = deps;
  if (Object.keys(devDeps).length > 0) pkg.devDependencies = devDeps;
  writeFile(root, `${relDir}/package.json`, JSON.stringify(pkg, null, 2));
}

function runCheck(wsRoot: string, graphPath: string, args: string[] = []): { status: number | null; stdout: string; stderr: string } {
  return cp.spawnSync(process.execPath, [CHECK_LAYERS, '--workspace-root', wsRoot, '--graph', graphPath, ...args], {
    cwd: ROOT,
    encoding: 'utf8'
  });
}

function runTests(): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-ws-src-bounds-'));
  try {
    const cleanGraph = path.join(tmp, 'clean-graph.json');
    fs.writeFileSync(cleanGraph, JSON.stringify({
      inventory: { resolvedEdges: 0 },
      domains: [{ domain: 'mcp', files: 1 }],
      domainEdges: []
    }));

    // Clean fixture: allowed direction, same-layer, all static import forms, aliases, barrels, comment/string decoy
    const clean = makeFixture(tmp, 'clean');
    addPkg(clean, 'packages/contracts', '@ws/contracts', 'contracts');
    addPkg(clean, 'packages/kernel', '@ws/kernel', 'kernel', { '@ws/contracts': 'workspace:*' });
    addPkg(clean, 'packages/domain-a', '@ws/domain-a', 'domain', { '@ws/kernel': 'workspace:*' });
    addPkg(clean, 'packages/domain-b', '@ws/domain-b', 'domain', { '@ws/domain-a': 'workspace:*', '@ws/kernel': 'workspace:*' });
    addPkg(clean, 'packages/adapters', '@ws/adapters', 'adapters', { '@ws/domain-b': 'workspace:*', '@ws/kernel': 'workspace:*' });

    writeFile(clean, 'packages/contracts/src/index.ts', 'export interface IdDto { id: string; }\n');
    writeFile(clean, 'packages/kernel/src/side.ts', 'export const side = 1;\n');
    writeFile(clean, 'packages/kernel/src/helper/index.ts', 'export const help = () => 42;\n');
    writeFile(clean, 'packages/kernel/src/index.ts', [
      "import type { IdDto } from '@ws/contracts';",
      "import './side';",
      "export * from './helper';",
      "export const make = (x: IdDto) => x.id;",
      "export type { IdDto } from '@ws/contracts';"
    ].join('\n'));
    writeFile(clean, 'packages/domain-a/src/index.ts', [
      "import { make } from '@ws/kernel';",
      "import { make as makeAgain } from '@ws/kernel';",
      "import type { IdDto } from '@ws/contracts';".replace('@ws/contracts', '@ws/kernel'),
      "export { make as reExportedMake } from '@ws/kernel';",
      "export const runA = (x: IdDto) => make(x) + makeAgain(x);"
    ].join('\n'));
    writeFile(clean, 'packages/domain-b/src/index.ts', [
      "import { runA } from '@ws/domain-a';",
      "const k = require('@ws/kernel');",
      "export async function loadKernel() { return import('@ws/kernel'); }",
      "// import { forbidden } from '../../adapters/src/index';",
      "/* export * from '../../adapters/src/index'; */",
      "const fakeStr = \"import { bad } from '@ws/adapters'\";",
      "const fakeTpl = `require('@ws/adapters') ${fakeStr}`;",
      "export const runB = () => `${runA({ id: String(Boolean(k)) })}:${fakeTpl.length}`;"
    ].join('\n'));
    writeFile(clean, 'packages/adapters/src/index.ts', [
      "import { runB } from '@ws/domain-b';",
      "import h = require('@ws/kernel/helper/index');",
      "export const adapt = () => `${runB()}-${h.help()}`;"
    ].join('\n'));

    const cleanReport = checkWorkspaceSourceBoundaries({
      rootDir: clean,
      manifests: collectWorkspaceManifests(clean),
      isAllowedLayer: isAllowed,
      exceptions: []
    });
    assert.strictEqual(cleanReport.violations.length, 0, `Clean fixture must have 0 violations: ${JSON.stringify(cleanReport.violations)}`);
    const kinds = new Set(cleanReport.edges.map((e: { kind: string }) => e.kind));
    assert.ok(kinds.has('static-import'), 'Detects static-import');
    assert.ok(kinds.has('side-effect-import'), 'Detects side-effect-import');
    assert.ok(kinds.has('type-import'), 'Detects type-import');
    assert.ok(kinds.has('re-export'), 'Detects re-export');
    assert.ok(kinds.has('type-export'), 'Detects type-export');
    assert.ok(kinds.has('static-require'), 'Detects static-require');
    assert.ok(kinds.has('dynamic-import'), 'Detects static-literal import()');
    assert.ok(kinds.has('import-equals'), 'Detects import = require()');
    // Duplicate import of @ws/kernel from domain-a is deduplicated
    const dupCount = cleanReport.edges.filter((e: { sourceFile: string; targetFile: string; kind: string }) =>
      e.sourceFile === 'packages/domain-a/src/index.ts' && e.targetFile === 'packages/kernel/src/index.ts' && e.kind === 'static-import'
    ).length;
    assert.strictEqual(dupCount, 1, 'Duplicate identical edges must not be double-counted');
    // Barrel target resolution
    const domainAEdge = cleanReport.edges.find((e: { sourceFile: string; targetFile: string; kind: string }) =>
      e.sourceFile === 'packages/domain-a/src/index.ts' && e.targetFile === 'packages/kernel/src/index.ts' && e.kind === 'static-import'
    );
    assert.ok(domainAEdge.barrelTargets.includes('packages/kernel/src/helper/index.ts'), 'Tracks barrel re-export chain');
    // Zero false positives from comments/strings/templates referencing @ws/adapters
    assert.strictEqual(cleanReport.edges.some((e: { specifier: string }) => e.specifier.includes('adapters')), false, 'Comments, strings, and templates must not create edges');
    assert.strictEqual(runCheck(clean, cleanGraph, ['--enforce']).status, 0, 'Clean fixture passes --enforce');

    // Negative fixture: forbidden direction, undeclared relative cross-pkg, BOTH, unclassified layer & target, unresolved, dynamic, exception
    const neg = makeFixture(tmp, 'negative');
    addPkg(neg, 'packages/contracts', '@ws/contracts', 'contracts');
    addPkg(neg, 'packages/kernel', '@ws/kernel', 'kernel', { '@ws/contracts': 'workspace:*' });
    addPkg(neg, 'packages/domain-a', '@ws/domain-a', 'domain', { '@ws/adapters': 'workspace:*' });
    addPkg(neg, 'packages/adapters', '@ws/adapters', 'adapters');
    addPkg(neg, 'packages/mystery', '@ws/mystery', 'invalid-layer');
    writeFile(neg, 'legacy/outside.ts', 'export const outside = true;\n');
    writeFile(neg, 'packages/contracts/src/index.ts', 'export const c = 1;\n');
    writeFile(neg, 'packages/adapters/src/index.ts', 'export const a = 1;\n');
    writeFile(neg, 'packages/mystery/src/index.ts', 'export const m = 1;\n');
    writeFile(neg, 'packages/kernel/src/index.ts', [
      "import { a } from '../../adapters/src/index';", // BOTH forbidden-layer AND undeclared-dependency
      "import { c } from '../../contracts/src/index';", // allowed direction + declared
      "import { m } from '../../mystery/src/index';", // unclassified-layer + undeclared-dependency
      "import { outside } from '../../../legacy/outside';", // unclassified-target
      "import { missing } from './does_not_exist';", // unresolved-specifier
      "const dynName = 'foo';",
      "export const d1 = require(dynName);", // dynamic-specifier (unexempted)
      "export const d2 = import(dynName);", // dynamic-specifier (unexempted)
      "export const ok = [a, c, m, outside, missing].length;"
    ].join('\n'));
    writeFile(neg, 'packages/kernel/src/allowed_loader.ts', [
      'export function loadAllowed(target: string) { return require(target); }',
      'export function loadBlocked(evil: string) { return require(evil); }'
    ].join('\n'));
    writeFile(neg, 'packages/domain-a/src/index.ts', [
      "import { a } from '@ws/adapters';", // declared, but forbidden-layer ONLY
      "export const d = a;"
    ].join('\n'));

    const negExceptions = [{
      id: 'EXC-TEST-01',
      sourcePath: 'packages/kernel/src/allowed_loader.ts',
      kind: 'static-require', // wrong kind test skipped; exact dynamic-require below
      targetPattern: 'nope',
      rationale: 'mismatch check',
      owner: '@anbu',
      removalCondition: 'never'
    }, {
      id: 'EXC-TEST-02',
      sourcePath: 'packages/kernel/src/allowed_loader.ts',
      kind: 'dynamic-require',
      targetPattern: 'target',
      rationale: 'documented test loader',
      owner: '@anbu',
      removalCondition: 'remove after test'
    }];

    const negReport = checkWorkspaceSourceBoundaries({
      rootDir: neg,
      manifests: collectWorkspaceManifests(neg),
      isAllowedLayer: isAllowed,
      exceptions: negExceptions
    });
    const byRule = (rule: string) => negReport.violations.filter((v: { rule: string }) => v.rule === rule);

    // kernel -> adapters via relative path produces BOTH forbidden-layer AND undeclared-dependency separately
    assert.ok(byRule('forbidden-layer').some((v: { sourceFile: string; targetPackage: string }) => v.sourceFile === 'packages/kernel/src/index.ts' && v.targetPackage === '@ws/adapters'));
    assert.ok(byRule('undeclared-dependency').some((v: { sourceFile: string; targetPackage: string }) => v.sourceFile === 'packages/kernel/src/index.ts' && v.targetPackage === '@ws/adapters'));
    // domain-a -> adapters is declared so ONLY forbidden-layer (no undeclared-dependency)
    assert.ok(byRule('forbidden-layer').some((v: { sourceFile: string; targetPackage: string }) => v.sourceFile === 'packages/domain-a/src/index.ts' && v.targetPackage === '@ws/adapters'));
    assert.strictEqual(byRule('undeclared-dependency').some((v: { sourceFile: string; targetPackage: string }) => v.sourceFile === 'packages/domain-a/src/index.ts' && v.targetPackage === '@ws/adapters'), false);
    // unclassified layer & target & unresolved
    assert.ok(byRule('unclassified-layer').some((v: { targetPackage: string }) => v.targetPackage === '@ws/mystery'));
    assert.ok(byRule('unclassified-target').some((v: { targetFile: string }) => v.targetFile === 'legacy/outside.ts'));
    assert.ok(byRule('unresolved-specifier').some((v: { specifier: string }) => v.specifier === './does_not_exist'));
    // Narrow exact-expression exception exempts `target` but NOT `evil` in the exact same file!
    assert.strictEqual(negReport.exemptedCount, 1, 'Only exact expression "target" should be exempted');
    assert.ok(byRule('dynamic-specifier').some((v: { sourceFile: string; specifier: string }) => v.sourceFile === 'packages/kernel/src/allowed_loader.ts' && v.specifier === 'evil'));
    assert.strictEqual(byRule('dynamic-specifier').some((v: { sourceFile: string; specifier: string }) => v.sourceFile === 'packages/kernel/src/allowed_loader.ts' && v.specifier === 'target'), false);

    // Warn exits 0; Enforce exits 1 with deterministic POSIX diagnostics
    const warnOut = runCheck(neg, cleanGraph);
    assert.strictEqual(warnOut.status, 0, `warn mode must exit 0: ${warnOut.stderr}`);
    const enforceOut1 = runCheck(neg, cleanGraph, ['--enforce', '--json']);
    const enforceOut2 = runCheck(neg, cleanGraph, ['--enforce', '--json']);
    assert.strictEqual(enforceOut1.status, 1, 'enforce mode must exit 1 on source violations');
    assert.strictEqual(enforceOut1.stdout, enforceOut2.stdout, 'JSON diagnostics must be byte-for-byte deterministic');
    const parsedEnforce = JSON.parse(enforceOut1.stdout);
    assert.ok(parsedEnforce.workspace.source.violations.every((v: { sourceFile: string }) => !v.sourceFile.includes('\\')), 'Diagnostics use POSIX separators');

    console.log('test_workspace_source_boundaries: all isolated fixture assertions passed');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
}

runTests();
