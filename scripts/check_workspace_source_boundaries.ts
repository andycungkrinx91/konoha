#!/usr/bin/env node
'use strict';

/**
 * scripts/check_workspace_source_boundaries.ts — Issue #67.
 *
 * AST-based (TypeScript compiler API) source-level dependency boundary checker
 * for `packages/*\/src/**` and `apps/*\/src/**`. Complements the legacy `src/`
 * boundary audit and workspace manifest checks in `scripts/check_layers.ts`.
 */

const fs = require('node:fs');
const moduleBuiltin = require('node:module');
const path = require('node:path');
import type * as ts from 'typescript';
const tsRuntime = require('typescript') as typeof ts;

export type SourceImportKind =
  | 'static-import'
  | 'side-effect-import'
  | 'type-import'
  | 're-export'
  | 'type-export'
  | 'import-equals'
  | 'static-require'
  | 'dynamic-import'
  | 'dynamic-require';

export type SourceViolationRule =
  | 'forbidden-layer'
  | 'undeclared-dependency'
  | 'unclassified-layer'
  | 'unclassified-target'
  | 'unresolved-specifier'
  | 'dynamic-specifier';

export interface WorkspaceManifestMeta {
  name: string;
  group: string;
  dir: string;
  relPath: string;
  layer: string;
  pkg: Record<string, unknown>;
}

export interface WorkspaceSourceException {
  id: string;
  sourcePath: string;
  kind: SourceImportKind;
  targetPattern: string;
  rationale: string;
  owner: string;
  removalCondition: string;
}

export interface SourceImportEdge {
  sourceFile: string;
  sourcePackage: string;
  sourceLayer: string;
  line: number;
  column: number;
  specifier: string;
  kind: SourceImportKind;
  typeOnly: boolean;
  targetFile: string | null;
  targetPackage: string | null;
  targetLayer: string | null;
  declaredDependency: boolean | null;
  barrelTargets: string[];
  allowed: boolean;
  exemptedBy: string | null;
}

export interface SourceBoundaryViolation {
  rule: SourceViolationRule;
  sourceFile: string;
  sourcePackage: string;
  sourceLayer: string;
  line: number;
  column: number;
  specifier: string;
  kind: SourceImportKind;
  typeOnly: boolean;
  targetFile: string | null;
  targetPackage: string | null;
  targetLayer: string | null;
  message: string;
}

export interface WorkspaceSourceReport {
  filesScanned: number;
  edgesChecked: number;
  crossPackageEdges: number;
  dynamicDiagnostics: number;
  unresolvedDiagnostics: number;
  undeclaredDependencies: number;
  forbiddenEdges: number;
  unclassifiedEdges: number;
  exemptedCount: number;
  edges: SourceImportEdge[];
  violations: SourceBoundaryViolation[];
  exceptions: WorkspaceSourceException[];
}

interface RawReference {
  specifier: string;
  kind: SourceImportKind;
  typeOnly: boolean;
  dynamic: boolean;
  line: number;
  column: number;
}

interface TsPathEntry {
  pattern: string;
  targets: string[];
  baseDir: string;
}

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts']);
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'];
const WORKSPACE_DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;
const BUILTIN_MODULES = new Set(moduleBuiltin.builtinModules.flatMap((m) => [m, m.replace(/^node:/, '')]));

const { WORKSPACE_SOURCE_EXCEPTIONS } = require('./workspace_source_exceptions.ts');
const DEFAULT_SOURCE_EXCEPTIONS: WorkspaceSourceException[] = WORKSPACE_SOURCE_EXCEPTIONS;

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function relPosix(rootDir: string, absPath: string): string {
  return toPosix(path.relative(rootDir, absPath));
}

function isBuiltinModule(specifier: string): boolean {
  if (specifier.startsWith('node:')) return true;
  return BUILTIN_MODULES.has(specifier);
}

function isInsideDir(candidate: string, dir: string): boolean {
  const rel = path.relative(dir, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build' || entry.name === '.svelte-kit') continue;
      walkSourceFiles(full, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.d.ts') || entry.name.endsWith('.test.ts') || entry.name.endsWith('.spec.ts')) continue;
    if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

function getLineCol(sourceFile: ts.SourceFile, node: ts.Node): { line: number; column: number } {
  const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return { line: pos.line + 1, column: pos.character + 1 };
}

function isImportClauseTypeOnly(clause: ts.ImportClause): boolean {
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  if (!bindings || !tsRuntime.isNamedImports(bindings) || bindings.elements.length === 0) return false;
  return bindings.elements.every((el) => el.isTypeOnly);
}

function isExportClauseTypeOnly(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  if (!node.exportClause || !tsRuntime.isNamedExports(node.exportClause) || node.exportClause.elements.length === 0) return false;
  return node.exportClause.elements.every((el) => el.isTypeOnly);
}

function extractSourceReferences(filePath: string, content: string): RawReference[] {
  const scriptKind = filePath.endsWith('.tsx')
    ? tsRuntime.ScriptKind.TSX
    : tsRuntime.ScriptKind.TS;
  const sf = tsRuntime.createSourceFile(filePath, content, tsRuntime.ScriptTarget.Latest, true, scriptKind);
  const refs: RawReference[] = [];

  const visit = (node: ts.Node): void => {
    if (tsRuntime.isImportDeclaration(node) && tsRuntime.isStringLiteral(node.moduleSpecifier)) {
      const { line, column } = getLineCol(sf, node.moduleSpecifier);
      const isSideEffect = !node.importClause;
      const typeOnly = Boolean(node.importClause && isImportClauseTypeOnly(node.importClause));
      const kind: SourceImportKind = isSideEffect ? 'side-effect-import' : (typeOnly ? 'type-import' : 'static-import');
      refs.push({ specifier: node.moduleSpecifier.text, kind, typeOnly, dynamic: false, line, column });
    } else if (tsRuntime.isExportDeclaration(node) && node.moduleSpecifier && tsRuntime.isStringLiteral(node.moduleSpecifier)) {
      const { line, column } = getLineCol(sf, node.moduleSpecifier);
      const typeOnly = isExportClauseTypeOnly(node);
      refs.push({ specifier: node.moduleSpecifier.text, kind: typeOnly ? 'type-export' : 're-export', typeOnly, dynamic: false, line, column });
    } else if (
      tsRuntime.isImportEqualsDeclaration(node) &&
      tsRuntime.isExternalModuleReference(node.moduleReference) &&
      tsRuntime.isStringLiteral(node.moduleReference.expression)
    ) {
      const expr = node.moduleReference.expression;
      const { line, column } = getLineCol(sf, expr);
      const typeOnly = Boolean(node.isTypeOnly);
      refs.push({ specifier: expr.text, kind: typeOnly ? 'type-import' : 'import-equals', typeOnly, dynamic: false, line, column });
    } else if (tsRuntime.isImportTypeNode(node)) {
      const { line, column } = getLineCol(sf, node);
      if (tsRuntime.isLiteralTypeNode(node.argument) && tsRuntime.isStringLiteralLike(node.argument.literal)) {
        refs.push({ specifier: node.argument.literal.text, kind: 'type-import', typeOnly: true, dynamic: false, line, column });
      } else {
        refs.push({ specifier: node.argument.getText(sf), kind: 'dynamic-import', typeOnly: true, dynamic: true, line, column });
      }
    } else if (tsRuntime.isCallExpression(node)) {
      if (node.expression.kind === tsRuntime.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0];
        const { line, column } = getLineCol(sf, arg || node);
        if (arg && tsRuntime.isStringLiteralLike(arg)) {
          refs.push({ specifier: arg.text, kind: 'dynamic-import', typeOnly: false, dynamic: false, line, column });
        } else {
          refs.push({ specifier: arg ? arg.getText(sf) : '<empty>', kind: 'dynamic-import', typeOnly: false, dynamic: true, line, column });
        }
      } else if (tsRuntime.isIdentifier(node.expression) && node.expression.text === 'require') {
        const arg = node.arguments[0];
        const { line, column } = getLineCol(sf, arg || node);
        if (arg && tsRuntime.isStringLiteralLike(arg)) {
          refs.push({ specifier: arg.text, kind: 'static-require', typeOnly: false, dynamic: false, line, column });
        } else {
          refs.push({ specifier: arg ? arg.getText(sf) : '<empty>', kind: 'dynamic-require', typeOnly: false, dynamic: true, line, column });
        }
      }
    }
    tsRuntime.forEachChild(node, visit);
  };

  visit(sf);
  return refs;
}

function readTsConfigPaths(tsconfigPath: string): TsPathEntry[] {
  if (!fs.existsSync(tsconfigPath)) return [];
  const configFile = tsRuntime.readConfigFile(tsconfigPath, tsRuntime.sys.readFile);
  if (configFile.error || !configFile.config || typeof configFile.config !== 'object') return [];
  const raw = configFile.config as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
  const compilerOpts = raw.compilerOptions;
  if (!compilerOpts || !compilerOpts.paths || typeof compilerOpts.paths !== 'object') return [];
  const cfgDir = path.dirname(tsconfigPath);
  const baseDir = compilerOpts.baseUrl ? path.resolve(cfgDir, compilerOpts.baseUrl) : cfgDir;
  const entries: TsPathEntry[] = [];
  for (const [pattern, targets] of Object.entries(compilerOpts.paths)) {
    if (!Array.isArray(targets)) continue;
    entries.push({ pattern, targets: targets.filter((t): t is string => typeof t === 'string'), baseDir });
  }
  return entries;
}

function resolveCandidateFile(basePath: string): string | null {
  const candidates: string[] = [];
  const ext = path.extname(basePath);
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
    const stem = basePath.slice(0, -ext.length);
    const tsMap: Record<string, string> = { '.js': '.ts', '.jsx': '.tsx', '.mjs': '.mts', '.cjs': '.cts' };
    candidates.push(`${stem}${tsMap[ext]}`);
    candidates.push(basePath);
  } else {
    candidates.push(basePath);
    for (const e of RESOLVE_EXTENSIONS) candidates.push(`${basePath}${e}`);
    for (const e of RESOLVE_EXTENSIONS) candidates.push(path.join(basePath, `index${e}`));
  }
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return path.resolve(candidate);
    } catch {
      continue;
    }
  }
  return null;
}

function matchTsPathPattern(specifier: string, entry: TsPathEntry): string[] | null {
  const starIdx = entry.pattern.indexOf('*');
  if (starIdx === -1) {
    if (specifier !== entry.pattern) return null;
    return entry.targets.map((t) => path.resolve(entry.baseDir, t));
  }
  const prefix = entry.pattern.slice(0, starIdx);
  const suffix = entry.pattern.slice(starIdx + 1);
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return null;
  if (specifier.length < prefix.length + suffix.length) return null;
  const matched = specifier.slice(prefix.length, specifier.length - suffix.length);
  return entry.targets.map((t) => path.resolve(entry.baseDir, t.replace('*', matched)));
}

function matchesTsPathAny(specifier: string, entries: TsPathEntry[]): boolean {
  return entries.some((entry) => matchTsPathPattern(specifier, entry) !== null);
}

function pickExportTarget(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of ['types', 'import', 'require', 'default']) {
      const picked = pickExportTarget(obj[key]);
      if (picked) return picked;
    }
  }
  return null;
}

function mapDistToSrcCandidate(pkgDir: string, relTarget: string): string[] {
  const abs = path.resolve(pkgDir, relTarget);
  const candidates = [abs];
  const normRel = toPosix(path.relative(pkgDir, abs));
  if (normRel.startsWith('dist/')) {
    const inner = normRel.slice('dist/'.length).replace(/\.(?:d\.ts|js|mjs|cjs)$/, '');
    candidates.unshift(path.join(pkgDir, 'src', inner));
  }
  return candidates;
}

function resolveWorkspaceExport(specifier: string, pkgMeta: WorkspaceManifestMeta): string | null {
  const subpath = specifier === pkgMeta.name ? '.' : `./${specifier.slice(pkgMeta.name.length + 1)}`;
  const exportsField = pkgMeta.pkg.exports;
  if (exportsField && typeof exportsField === 'object') {
    const exportsObj = exportsField as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(exportsObj, subpath)) {
      const target = pickExportTarget(exportsObj[subpath]);
      if (target) {
        for (const cand of mapDistToSrcCandidate(pkgMeta.dir, target)) {
          const hit = resolveCandidateFile(cand);
          if (hit) return hit;
        }
      }
    }
  }
  const fallback = subpath === '.' ? path.join(pkgMeta.dir, 'src', 'index') : path.join(pkgMeta.dir, 'src', subpath.slice(2));
  return resolveCandidateFile(fallback);
}

function findOwningPackage(absPath: string, manifestsByDirDesc: WorkspaceManifestMeta[]): WorkspaceManifestMeta | null {
  for (const pkg of manifestsByDirDesc) {
    if (isInsideDir(absPath, pkg.dir)) return pkg;
  }
  return null;
}

function findMatchingPackageByName(specifier: string, manifestsByNameDesc: WorkspaceManifestMeta[]): WorkspaceManifestMeta | null {
  for (const pkg of manifestsByNameDesc) {
    if (!pkg.name) continue;
    if (specifier === pkg.name || specifier.startsWith(`${pkg.name}/`)) return pkg;
  }
  return null;
}

function collectDeclaredDeps(pkgMeta: WorkspaceManifestMeta): Set<string> {
  const deps = new Set<string>();
  for (const field of WORKSPACE_DEP_FIELDS) {
    const section = pkgMeta.pkg[field];
    if (!section || typeof section !== 'object') continue;
    for (const key of Object.keys(section as Record<string, unknown>)) deps.add(key);
  }
  return deps;
}

function findException(
  exceptions: WorkspaceSourceException[],
  sourceFileRel: string,
  kind: SourceImportKind,
  specifier: string
): WorkspaceSourceException | null {
  for (const ex of exceptions) {
    if (ex.sourcePath !== sourceFileRel || ex.kind !== kind) continue;
    if (ex.targetPattern === specifier) return ex;
  }
  return null;
}

function sortEntries(entries: TsPathEntry[]): TsPathEntry[] {
  return [...entries].sort((a, b) => {
    const aExact = a.pattern.includes('*') ? 0 : 1;
    const bExact = b.pattern.includes('*') ? 0 : 1;
    if (aExact !== bExact) return bExact - aExact;
    return b.pattern.replace('*', '').length - a.pattern.replace('*', '').length;
  });
}

function collectBarrelTargets(
  startFile: string,
  reExportsByFile: Map<string, string[]>,
  visited = new Set<string>()
): string[] {
  if (visited.has(startFile)) return [];
  visited.add(startFile);
  const direct = reExportsByFile.get(startFile) || [];
  const results = new Set<string>();
  for (const next of direct) {
    results.add(next);
    for (const deep of collectBarrelTargets(next, reExportsByFile, visited)) results.add(deep);
  }
  return [...results].sort();
}

export interface CheckWorkspaceSourceOptions {
  rootDir: string;
  manifests: WorkspaceManifestMeta[];
  isAllowedLayer: (fromLayer: string, toLayer: string) => boolean;
  exceptions?: WorkspaceSourceException[];
}

function checkWorkspaceSourceBoundaries(opts: CheckWorkspaceSourceOptions): WorkspaceSourceReport {
  const { rootDir, manifests, isAllowedLayer } = opts;
  const exceptions = opts.exceptions ?? DEFAULT_SOURCE_EXCEPTIONS;
  const manifestsByDirDesc = [...manifests].sort((a, b) => b.dir.length - a.dir.length);
  const manifestsByNameDesc = [...manifests].filter((m) => m.name).sort((a, b) => b.name.length - a.name.length);
  const rootPaths = readTsConfigPaths(path.join(rootDir, 'tsconfig.json'));
  const declaredDepsByPkg = new Map<string, Set<string>>(manifests.map((m) => [m.name, collectDeclaredDeps(m)]));

  const fileEdges: Array<{ file: string; pkg: WorkspaceManifestMeta; ref: RawReference; resolved: string | null; inScope: boolean }> = [];
  const reExportsByFile = new Map<string, string[]>();
  const seenKey = new Set<string>();
  let filesScanned = 0;

  for (const pkgMeta of manifests) {
    const srcDir = path.join(pkgMeta.dir, 'src');
    if (!fs.existsSync(srcDir)) continue;
    const pkgPaths = sortEntries([...readTsConfigPaths(path.join(pkgMeta.dir, 'tsconfig.json')), ...rootPaths]);
    const files = walkSourceFiles(srcDir);

    for (const file of files) {
      filesScanned += 1;
      const content = fs.readFileSync(file, 'utf8');
      const refs = extractSourceReferences(file, content);

      for (const ref of refs) {
        if (ref.dynamic) {
          fileEdges.push({ file, pkg: pkgMeta, ref, resolved: null, inScope: true });
          continue;
        }
        const spec = ref.specifier;
        if (isBuiltinModule(spec)) continue;
        if (pkgMeta.group === 'apps' && path.basename(pkgMeta.dir) === 'web' && (spec.startsWith('$app/') || spec.startsWith('$env/'))) {
          continue;
        }

        let resolved: string | null = null;
        let inScope = false;

        if (spec.startsWith('./') || spec.startsWith('../')) {
          inScope = true;
          resolved = resolveCandidateFile(path.resolve(path.dirname(file), spec));
        } else if (pkgMeta.group === 'apps' && path.basename(pkgMeta.dir) === 'web' && spec.startsWith('$lib/')) {
          inScope = true;
          resolved = resolveCandidateFile(path.join(pkgMeta.dir, 'src', 'lib', spec.slice('$lib/'.length)));
        } else if (matchesTsPathAny(spec, pkgPaths)) {
          inScope = true;
          for (const entry of pkgPaths) {
            const expanded = matchTsPathPattern(spec, entry);
            if (!expanded) continue;
            for (const cand of expanded) {
              const hit = resolveCandidateFile(cand);
              if (hit) { resolved = hit; break; }
            }
            if (resolved) break;
          }
        } else {
          const namedPkg = findMatchingPackageByName(spec, manifestsByNameDesc);
          if (namedPkg) {
            inScope = true;
            resolved = resolveWorkspaceExport(spec, namedPkg);
          }
        }

        if (!inScope) continue;
        const dedupKey = `${file}|${resolved || spec}|${ref.kind}|${spec}`;
        if (seenKey.has(dedupKey)) continue;
        seenKey.add(dedupKey);
        fileEdges.push({ file, pkg: pkgMeta, ref, resolved, inScope });

        if (resolved && (ref.kind === 're-export' || ref.kind === 'type-export')) {
          const list = reExportsByFile.get(file) || [];
          if (!list.includes(resolved)) list.push(resolved);
          reExportsByFile.set(file, list);
        }
      }
    }
  }

  const edges: SourceImportEdge[] = [];
  const violations: SourceBoundaryViolation[] = [];

  for (const item of fileEdges) {
    const sourceRel = relPosix(rootDir, item.file);
    const ex = findException(exceptions, sourceRel, item.ref.kind, item.ref.specifier);

    if (item.ref.dynamic) {
      const allowed = Boolean(ex);
      edges.push({
        sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
        line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier,
        kind: item.ref.kind, typeOnly: item.ref.typeOnly, targetFile: null, targetPackage: null,
        targetLayer: null, declaredDependency: null, barrelTargets: [], allowed, exemptedBy: ex ? ex.id : null
      });
      if (!allowed) {
        violations.push({
          rule: 'dynamic-specifier', sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
          line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier, kind: item.ref.kind,
          typeOnly: item.ref.typeOnly, targetFile: null, targetPackage: null, targetLayer: null,
          message: `Computed ${item.ref.kind} specifier "${item.ref.specifier}" cannot be statically verified against ADR-0001.`
        });
      }
      continue;
    }

    if (!item.resolved) {
      const allowed = Boolean(ex);
      edges.push({
        sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
        line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier,
        kind: item.ref.kind, typeOnly: item.ref.typeOnly, targetFile: null, targetPackage: null,
        targetLayer: null, declaredDependency: null, barrelTargets: [], allowed, exemptedBy: ex ? ex.id : null
      });
      if (!allowed) {
        violations.push({
          rule: 'unresolved-specifier', sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
          line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier, kind: item.ref.kind,
          typeOnly: item.ref.typeOnly, targetFile: null, targetPackage: null, targetLayer: null,
          message: `In-scope specifier "${item.ref.specifier}" (${item.ref.kind}) could not be resolved to a workspace source file.`
        });
      }
      continue;
    }

    const targetRel = relPosix(rootDir, item.resolved);
    const targetPkg = findOwningPackage(item.resolved, manifestsByDirDesc);
    const barrelTargets = collectBarrelTargets(item.resolved, reExportsByFile).map((t) => relPosix(rootDir, t));

    if (!targetPkg) {
      const allowed = Boolean(ex);
      edges.push({
        sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
        line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier,
        kind: item.ref.kind, typeOnly: item.ref.typeOnly, targetFile: targetRel, targetPackage: null,
        targetLayer: 'unclassified', declaredDependency: null, barrelTargets, allowed, exemptedBy: ex ? ex.id : null
      });
      if (!allowed) {
        violations.push({
          rule: 'unclassified-target', sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
          line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier, kind: item.ref.kind,
          typeOnly: item.ref.typeOnly, targetFile: targetRel, targetPackage: null, targetLayer: 'unclassified',
          message: `Import target "${targetRel}" escapes all registered workspace packages.`
        });
      }
      continue;
    }

    if (targetPkg.dir === item.pkg.dir) {
      edges.push({
        sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
        line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier,
        kind: item.ref.kind, typeOnly: item.ref.typeOnly, targetFile: targetRel, targetPackage: targetPkg.name,
        targetLayer: targetPkg.layer, declaredDependency: true, barrelTargets, allowed: true, exemptedBy: null
      });
      continue;
    }

    const deps = declaredDepsByPkg.get(item.pkg.name) || new Set<string>();
    const declaredDependency = deps.has(targetPkg.name);
    const classified = item.pkg.layer !== 'unclassified' && targetPkg.layer !== 'unclassified';
    const directionAllowed = classified && isAllowedLayer(item.pkg.layer, targetPkg.layer);
    const allowed = Boolean(ex) || (directionAllowed && declaredDependency);

    edges.push({
      sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
      line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier,
      kind: item.ref.kind, typeOnly: item.ref.typeOnly, targetFile: targetRel, targetPackage: targetPkg.name,
      targetLayer: targetPkg.layer, declaredDependency, barrelTargets, allowed, exemptedBy: ex ? ex.id : null
    });

    if (ex) continue;

    if (!classified) {
      violations.push({
        rule: 'unclassified-layer', sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
        line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier, kind: item.ref.kind,
        typeOnly: item.ref.typeOnly, targetFile: targetRel, targetPackage: targetPkg.name, targetLayer: targetPkg.layer,
        message: `Unclassified layer crossing ${item.pkg.name} (${item.pkg.layer}) -> ${targetPkg.name} (${targetPkg.layer}).`
      });
    } else if (!directionAllowed) {
      violations.push({
        rule: 'forbidden-layer', sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
        line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier, kind: item.ref.kind,
        typeOnly: item.ref.typeOnly, targetFile: targetRel, targetPackage: targetPkg.name, targetLayer: targetPkg.layer,
        message: `Forbidden ADR-0001 direction: ${item.pkg.name} (${item.pkg.layer}) -> ${targetPkg.name} (${targetPkg.layer}) via "${item.ref.specifier}".`
      });
    }
    if (!declaredDependency) {
      violations.push({
        rule: 'undeclared-dependency', sourceFile: sourceRel, sourcePackage: item.pkg.name, sourceLayer: item.pkg.layer,
        line: item.ref.line, column: item.ref.column, specifier: item.ref.specifier, kind: item.ref.kind,
        typeOnly: item.ref.typeOnly, targetFile: targetRel, targetPackage: targetPkg.name, targetLayer: targetPkg.layer,
        message: `Undeclared cross-package dependency: ${item.pkg.name} imports ${targetPkg.name} (${targetRel}) without declaring it in package.json.`
      });
    }
  }

  edges.sort((a, b) =>
    a.sourceFile.localeCompare(b.sourceFile) ||
    a.line - b.line ||
    a.column - b.column ||
    a.specifier.localeCompare(b.specifier) ||
    a.kind.localeCompare(b.kind)
  );
  violations.sort((a, b) =>
    a.sourceFile.localeCompare(b.sourceFile) ||
    a.line - b.line ||
    a.column - b.column ||
    a.rule.localeCompare(b.rule) ||
    a.specifier.localeCompare(b.specifier)
  );

  return {
    filesScanned,
    edgesChecked: edges.length,
    crossPackageEdges: edges.filter((e) => e.targetPackage && e.targetPackage !== e.sourcePackage).length,
    dynamicDiagnostics: violations.filter((v) => v.rule === 'dynamic-specifier').length,
    unresolvedDiagnostics: violations.filter((v) => v.rule === 'unresolved-specifier').length,
    undeclaredDependencies: violations.filter((v) => v.rule === 'undeclared-dependency').length,
    forbiddenEdges: violations.filter((v) => v.rule === 'forbidden-layer').length,
    unclassifiedEdges: violations.filter((v) => v.rule === 'unclassified-layer' || v.rule === 'unclassified-target').length,
    exemptedCount: edges.filter((e) => Boolean(e.exemptedBy)).length,
    edges,
    violations,
    exceptions
  };
}

module.exports = {
  DEFAULT_SOURCE_EXCEPTIONS,
  checkWorkspaceSourceBoundaries
};
