#!/usr/bin/env node
'use strict';

/**
 * scripts/check_workspace_source_boundaries.ts — Issues #67 & #72.
 *
 * AST-based (TypeScript compiler API + Svelte compiler) source-level dependency
 * boundary checker for `packages/*\/src/**` and `apps/*\/src/**`. Complements the
 * legacy `src/` boundary audit and workspace manifest checks in `scripts/check_layers.ts`.
 */

const fs = require('node:fs');
const moduleBuiltin = require('node:module');
const path = require('node:path');
import type * as fsTypes from 'node:fs';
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

export interface SourceEdgeBase {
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
}

export interface SourceImportEdge extends SourceEdgeBase {
  declaredDependency: boolean | null;
  barrelTargets: string[];
  allowed: boolean;
  exemptedBy: string | null;
}

export interface SourceBoundaryViolation extends SourceEdgeBase {
  rule: SourceViolationRule;
  message: string;
}

export interface WorkspaceSourceReport {
  filesScanned: number;
  fileTypeCounts: Record<string, number>;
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

interface CollectedEdge {
  file: string;
  pkg: WorkspaceManifestMeta;
  ref: RawReference;
  resolved: string | null;
}

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.svelte']);
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.svelte', '.js', '.jsx', '.mjs', '.cjs', '.json'];
const WORKSPACE_DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;
const BUILTIN_MODULES = new Set(moduleBuiltin.builtinModules.flatMap((m: string) => [m, m.replace(/^node:/, '')]));

const { WORKSPACE_SOURCE_EXCEPTIONS } = require('./workspace_source_exceptions.ts');
const DEFAULT_SOURCE_EXCEPTIONS: WorkspaceSourceException[] = WORKSPACE_SOURCE_EXCEPTIONS;

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function relPosix(rootDir: string, absPath: string): string {
  return toPosix(path.relative(rootDir, absPath));
}

function isBuiltinModule(specifier: string): boolean {
  return specifier.startsWith('node:') || BUILTIN_MODULES.has(specifier);
}

function isInsideDir(candidate: string, dir: string): boolean {
  const rel = path.relative(dir, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  let entries: fsTypes.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', 'build', '.svelte-kit'].includes(entry.name)) continue;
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

function extractCallReference(sf: ts.SourceFile, node: ts.CallExpression): RawReference | null {
  const isDynamicImport = node.expression.kind === tsRuntime.SyntaxKind.ImportKeyword;
  const isRequireCall = tsRuntime.isIdentifier(node.expression) && node.expression.text === 'require';
  if (!isDynamicImport && !isRequireCall) return null;
  const arg = node.arguments[0];
  const { line, column } = getLineCol(sf, arg || node);
  if (arg && tsRuntime.isStringLiteralLike(arg)) {
    return {
      specifier: arg.text,
      kind: isDynamicImport ? 'dynamic-import' : 'static-require',
      typeOnly: false,
      dynamic: false,
      line,
      column
    };
  }
  return {
    specifier: arg ? arg.getText(sf) : '<empty>',
    kind: isDynamicImport ? 'dynamic-import' : 'dynamic-require',
    typeOnly: false,
    dynamic: true,
    line,
    column
  };
}

function extractNodeReference(sf: ts.SourceFile, node: ts.Node): RawReference | null {
  if (tsRuntime.isImportDeclaration(node) && tsRuntime.isStringLiteral(node.moduleSpecifier)) {
    const { line, column } = getLineCol(sf, node.moduleSpecifier);
    const isSideEffect = !node.importClause;
    const typeOnly = Boolean(node.importClause && isImportClauseTypeOnly(node.importClause));
    return {
      specifier: node.moduleSpecifier.text,
      kind: isSideEffect ? 'side-effect-import' : (typeOnly ? 'type-import' : 'static-import'),
      typeOnly,
      dynamic: false,
      line,
      column
    };
  }
  if (tsRuntime.isExportDeclaration(node) && node.moduleSpecifier && tsRuntime.isStringLiteral(node.moduleSpecifier)) {
    const { line, column } = getLineCol(sf, node.moduleSpecifier);
    const typeOnly = isExportClauseTypeOnly(node);
    return { specifier: node.moduleSpecifier.text, kind: typeOnly ? 'type-export' : 're-export', typeOnly, dynamic: false, line, column };
  }
  if (
    tsRuntime.isImportEqualsDeclaration(node) &&
    tsRuntime.isExternalModuleReference(node.moduleReference) &&
    tsRuntime.isStringLiteral(node.moduleReference.expression)
  ) {
    const expr = node.moduleReference.expression;
    const { line, column } = getLineCol(sf, expr);
    const typeOnly = Boolean(node.isTypeOnly);
    return { specifier: expr.text, kind: typeOnly ? 'type-import' : 'import-equals', typeOnly, dynamic: false, line, column };
  }
  if (tsRuntime.isImportTypeNode(node)) {
    const { line, column } = getLineCol(sf, node);
    const isStatic = tsRuntime.isLiteralTypeNode(node.argument) && tsRuntime.isStringLiteralLike(node.argument.literal);
    return isStatic
      ? { specifier: (node.argument as ts.LiteralTypeNode & { literal: ts.StringLiteralLike }).literal.text, kind: 'type-import', typeOnly: true, dynamic: false, line, column }
      : { specifier: node.argument.getText(sf), kind: 'dynamic-import', typeOnly: true, dynamic: true, line, column };
  }
  return tsRuntime.isCallExpression(node) ? extractCallReference(sf, node) : null;
}

function extractSourceReferences(filePath: string, content: string): RawReference[] {
  const scriptKind = filePath.endsWith('.tsx') ? tsRuntime.ScriptKind.TSX : tsRuntime.ScriptKind.TS;
  const sf = tsRuntime.createSourceFile(filePath, content, tsRuntime.ScriptTarget.Latest, true, scriptKind);
  const refs: RawReference[] = [];
  const visit = (node: ts.Node): void => {
    const ref = extractNodeReference(sf, node);
    if (ref) refs.push(ref);
    tsRuntime.forEachChild(node, visit);
  };
  visit(sf);
  return refs;
}

interface SvelteScriptBlock {
  content?: { start?: number; end?: number } | null;
}

interface SvelteModernAst {
  instance?: SvelteScriptBlock | null;
  module?: SvelteScriptBlock | null;
}

interface SvelteCompilerModule {
  parse: (source: string, options?: { modern?: boolean }) => SvelteModernAst;
}

const svelteCompilerCache = new Map<string, SvelteCompilerModule>();

function loadSvelteCompiler(pkgDir: string): SvelteCompilerModule {
  const cached = svelteCompilerCache.get(pkgDir);
  if (cached) return cached;
  const fallbackPkgJson = path.resolve(__dirname, '..', 'apps', 'web', 'package.json');
  const candidates = [path.join(pkgDir, 'package.json'), fallbackPkgJson];
  let lastErr: unknown = null;
  for (const pkgJsonPath of candidates) {
    try {
      const req = moduleBuiltin.createRequire(pkgJsonPath);
      const compiler = req('svelte/compiler') as SvelteCompilerModule;
      svelteCompilerCache.set(pkgDir, compiler);
      return compiler;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Unable to load svelte/compiler from ${pkgDir} or ${fallbackPkgJson}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
  );
}

function computeLineColOffset(content: string, startIndex: number): { lineOffset: number; colOffset: number } {
  const prefix = content.slice(0, startIndex);
  let lineOffset = 0;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix.charCodeAt(i) === 10) lineOffset += 1;
  }
  const lastNl = prefix.lastIndexOf('\n');
  const colOffset = lastNl === -1 ? startIndex : startIndex - (lastNl + 1);
  return { lineOffset, colOffset };
}

function extractSvelteReferences(filePath: string, content: string, pkgDir: string): RawReference[] {
  const svelte = loadSvelteCompiler(pkgDir);
  const ast = svelte.parse(content, { modern: true });
  const blocks: Array<{ start: number; end: number }> = [];
  for (const scriptNode of [ast.module, ast.instance]) {
    const start = scriptNode?.content?.start;
    const end = scriptNode?.content?.end;
    if (typeof start === 'number' && typeof end === 'number' && end >= start) {
      blocks.push({ start, end });
    }
  }
  blocks.sort((a, b) => a.start - b.start);
  const refs: RawReference[] = [];
  for (const block of blocks) {
    const { lineOffset, colOffset } = computeLineColOffset(content, block.start);
    const scriptContent = content.slice(block.start, block.end);
    for (const ref of extractSourceReferences(filePath, scriptContent)) {
      refs.push({
        ...ref,
        line: ref.line + lineOffset,
        column: ref.line === 1 ? ref.column + colOffset : ref.column
      });
    }
  }
  return refs;
}

function readTsConfigPaths(tsconfigPath: string): TsPathEntry[] {
  if (!fs.existsSync(tsconfigPath)) return [];
  const configFile = tsRuntime.readConfigFile(tsconfigPath, tsRuntime.sys.readFile);
  if (configFile.error || !configFile.config || typeof configFile.config !== 'object') return [];
  const compilerOpts = (configFile.config as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }).compilerOptions;
  if (!compilerOpts?.paths || typeof compilerOpts.paths !== 'object') return [];
  const cfgDir = path.dirname(tsconfigPath);
  const baseDir = compilerOpts.baseUrl ? path.resolve(cfgDir, compilerOpts.baseUrl) : cfgDir;
  return Object.entries(compilerOpts.paths)
    .filter((entry): entry is [string, string[]] => Array.isArray(entry[1]))
    .map(([pattern, targets]) => ({ pattern, targets: targets.filter((t): t is string => typeof t === 'string'), baseDir }));
}

function resolveCandidateFile(basePath: string): string | null {
  const candidates: string[] = [];
  const ext = path.extname(basePath);
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
    const stem = basePath.slice(0, -ext.length);
    const tsMap: Record<string, string> = { '.js': '.ts', '.jsx': '.tsx', '.mjs': '.mts', '.cjs': '.cts' };
    candidates.push(`${stem}${tsMap[ext]}`, basePath);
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
    return specifier === entry.pattern ? entry.targets.map((t) => path.resolve(entry.baseDir, t)) : null;
  }
  const prefix = entry.pattern.slice(0, starIdx);
  const suffix = entry.pattern.slice(starIdx + 1);
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix) || specifier.length < prefix.length + suffix.length) return null;
  const matched = specifier.slice(prefix.length, specifier.length - suffix.length);
  return entry.targets.map((t) => path.resolve(entry.baseDir, t.replace('*', matched)));
}

function resolveViaPaths(specifier: string, entries: TsPathEntry[]): string | null {
  for (const entry of entries) {
    const expanded = matchTsPathPattern(specifier, entry);
    if (!expanded) continue;
    for (const cand of expanded) {
      const hit = resolveCandidateFile(cand);
      if (hit) return hit;
    }
  }
  return null;
}

function pickExportTarget(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  for (const key of ['types', 'import', 'require', 'default']) {
    const picked = pickExportTarget(obj[key]);
    if (picked) return picked;
  }
  return null;
}

function resolveExportTarget(pkgDir: string, target: string): string | null {
  const abs = path.resolve(pkgDir, target);
  const candidates = [abs];
  const normRel = toPosix(path.relative(pkgDir, abs));
  if (normRel.startsWith('dist/')) {
    const inner = normRel.slice('dist/'.length).replace(/\.(?:d\.ts|js|mjs|cjs)$/, '');
    candidates.unshift(path.join(pkgDir, 'src', inner));
  }
  for (const cand of candidates) {
    const hit = resolveCandidateFile(cand);
    if (hit) return hit;
  }
  return null;
}

function resolveWorkspaceExport(specifier: string, pkgMeta: WorkspaceManifestMeta): string | null {
  const subpath = specifier === pkgMeta.name ? '.' : `./${specifier.slice(pkgMeta.name.length + 1)}`;
  const exportsObj = pkgMeta.pkg.exports && typeof pkgMeta.pkg.exports === 'object'
    ? (pkgMeta.pkg.exports as Record<string, unknown>)
    : null;
  if (exportsObj && Object.prototype.hasOwnProperty.call(exportsObj, subpath)) {
    const target = pickExportTarget(exportsObj[subpath]);
    const hit = target ? resolveExportTarget(pkgMeta.dir, target) : null;
    if (hit) return hit;
  }
  const fallback = subpath === '.' ? path.join(pkgMeta.dir, 'src', 'index') : path.join(pkgMeta.dir, 'src', subpath.slice(2));
  return resolveCandidateFile(fallback);
}

function findOwningPackage(absPath: string, manifestsByDirDesc: WorkspaceManifestMeta[]): WorkspaceManifestMeta | null {
  return manifestsByDirDesc.find((pkg) => isInsideDir(absPath, pkg.dir)) || null;
}

function findMatchingPackageByName(specifier: string, manifestsByNameDesc: WorkspaceManifestMeta[]): WorkspaceManifestMeta | null {
  return manifestsByNameDesc.find((pkg) => Boolean(pkg.name) && (specifier === pkg.name || specifier.startsWith(`${pkg.name}/`))) || null;
}

function collectDeclaredDeps(pkgMeta: WorkspaceManifestMeta): Set<string> {
  const deps = new Set<string>();
  for (const field of WORKSPACE_DEP_FIELDS) {
    const section = pkgMeta.pkg[field];
    if (section && typeof section === 'object') {
      for (const key of Object.keys(section as Record<string, unknown>)) deps.add(key);
    }
  }
  return deps;
}

function findException(exceptions: WorkspaceSourceException[], sourceFileRel: string, kind: SourceImportKind, specifier: string): WorkspaceSourceException | null {
  return exceptions.find((ex) => ex.sourcePath === sourceFileRel && ex.kind === kind && ex.targetPattern === specifier) || null;
}

function sortEntries(entries: TsPathEntry[]): TsPathEntry[] {
  return [...entries].sort((a, b) => {
    const exactDiff = (b.pattern.includes('*') ? 0 : 1) - (a.pattern.includes('*') ? 0 : 1);
    return exactDiff !== 0 ? exactDiff : b.pattern.replace('*', '').length - a.pattern.replace('*', '').length;
  });
}

function collectBarrelTargets(startFile: string, reExportsByFile: Map<string, string[]>, visited = new Set<string>()): string[] {
  if (visited.has(startFile)) return [];
  visited.add(startFile);
  const results = new Set<string>();
  for (const next of reExportsByFile.get(startFile) || []) {
    results.add(next);
    for (const deep of collectBarrelTargets(next, reExportsByFile, visited)) results.add(deep);
  }
  return [...results].sort();
}

function matchPackageImportPattern(spec: string, pattern: string): string | null {
  const starIdx = pattern.indexOf('*');
  if (starIdx === -1) return spec === pattern ? '' : null;
  const prefix = pattern.slice(0, starIdx);
  const suffix = pattern.slice(starIdx + 1);
  if (!spec.startsWith(prefix) || !spec.endsWith(suffix) || spec.length < prefix.length + suffix.length) {
    return null;
  }
  return spec.slice(prefix.length, spec.length - suffix.length);
}

function resolvePackageImport(spec: string, pkgMeta: WorkspaceManifestMeta): string | null {
  const importsObj = pkgMeta.pkg.imports && typeof pkgMeta.pkg.imports === 'object'
    ? (pkgMeta.pkg.imports as Record<string, unknown>)
    : null;
  if (!importsObj) return null;

  const patterns = Object.keys(importsObj).sort((a, b) => {
    const exactDiff = (b.includes('*') ? 0 : 1) - (a.includes('*') ? 0 : 1);
    return exactDiff !== 0 ? exactDiff : b.replace('*', '').length - a.replace('*', '').length;
  });

  for (const pattern of patterns) {
    const matched = matchPackageImportPattern(spec, pattern);
    if (matched === null) continue;
    const rawTarget = pickExportTarget(importsObj[pattern]);
    if (!rawTarget) continue;
    const expandedTarget = pattern.includes('*') ? rawTarget.replace('*', matched) : rawTarget;
    if (!expandedTarget.startsWith('./') && !expandedTarget.startsWith('../')) continue;
    const hit = resolveExportTarget(pkgMeta.dir, expandedTarget);
    if (hit) return hit;
  }
  return null;
}

function resolveSpecifierInScope(
  file: string,
  pkgMeta: WorkspaceManifestMeta,
  spec: string,
  pkgPaths: TsPathEntry[],
  manifestsByNameDesc: WorkspaceManifestMeta[]
): { inScope: boolean; resolved: string | null } {
  const isWebApp = pkgMeta.group === 'apps' && path.basename(pkgMeta.dir) === 'web';
  if (isBuiltinModule(spec) || (isWebApp && (spec.startsWith('$app/') || spec.startsWith('$env/')))) {
    return { inScope: false, resolved: null };
  }
  if (spec.startsWith('./') || spec.startsWith('../')) {
    return { inScope: true, resolved: resolveCandidateFile(path.resolve(path.dirname(file), spec)) };
  }
  if (isWebApp && spec.startsWith('$lib/')) {
    return { inScope: true, resolved: resolveCandidateFile(path.join(pkgMeta.dir, 'src', 'lib', spec.slice('$lib/'.length))) };
  }
  if (spec.startsWith('#')) {
    return { inScope: true, resolved: resolvePackageImport(spec, pkgMeta) };
  }
  if (pkgPaths.some((entry) => matchTsPathPattern(spec, entry) !== null)) {
    return { inScope: true, resolved: resolveViaPaths(spec, pkgPaths) };
  }
  const namedPkg = findMatchingPackageByName(spec, manifestsByNameDesc);
  return namedPkg ? { inScope: true, resolved: resolveWorkspaceExport(spec, namedPkg) } : { inScope: false, resolved: null };
}

function recordFileRefs(
  file: string,
  pkgMeta: WorkspaceManifestMeta,
  pkgPaths: TsPathEntry[],
  manifestsByNameDesc: WorkspaceManifestMeta[],
  seenKey: Set<string>,
  collected: CollectedEdge[],
  reExportsByFile: Map<string, string[]>
): void {
  const content = fs.readFileSync(file, 'utf8');
  const refs = file.endsWith('.svelte')
    ? extractSvelteReferences(file, content, pkgMeta.dir)
    : extractSourceReferences(file, content);
  for (const ref of refs) {
    if (ref.dynamic) {
      collected.push({ file, pkg: pkgMeta, ref, resolved: null });
      continue;
    }
    const { inScope, resolved } = resolveSpecifierInScope(file, pkgMeta, ref.specifier, pkgPaths, manifestsByNameDesc);
    if (!inScope) continue;
    const dedupKey = `${file}|${resolved || ref.specifier}|${ref.kind}|${ref.specifier}`;
    if (seenKey.has(dedupKey)) continue;
    seenKey.add(dedupKey);
    collected.push({ file, pkg: pkgMeta, ref, resolved });
    if (resolved && (ref.kind === 're-export' || ref.kind === 'type-export')) {
      const list = reExportsByFile.get(file) || [];
      if (!list.includes(resolved)) list.push(resolved);
      reExportsByFile.set(file, list);
    }
  }
}

function collectWorkspaceEdges(rootDir: string, manifests: WorkspaceManifestMeta[], manifestsByNameDesc: WorkspaceManifestMeta[]): {
  filesScanned: number;
  fileTypeCounts: Record<string, number>;
  collected: CollectedEdge[];
  reExportsByFile: Map<string, string[]>;
} {
  const rootPaths = readTsConfigPaths(path.join(rootDir, 'tsconfig.json'));
  const collected: CollectedEdge[] = [];
  const reExportsByFile = new Map<string, string[]>();
  const seenKey = new Set<string>();
  const rawCounts = new Map<string, number>();
  let filesScanned = 0;

  for (const pkgMeta of manifests) {
    const srcDir = path.join(pkgMeta.dir, 'src');
    if (!fs.existsSync(srcDir)) continue;
    const pkgPaths = sortEntries([...readTsConfigPaths(path.join(pkgMeta.dir, 'tsconfig.json')), ...rootPaths]);
    for (const file of walkSourceFiles(srcDir)) {
      filesScanned += 1;
      const ext = path.extname(file);
      rawCounts.set(ext, (rawCounts.get(ext) || 0) + 1);
      recordFileRefs(file, pkgMeta, pkgPaths, manifestsByNameDesc, seenKey, collected, reExportsByFile);
    }
  }
  const fileTypeCounts: Record<string, number> = {};
  for (const ext of [...rawCounts.keys()].sort((a, b) => a.localeCompare(b))) {
    fileTypeCounts[ext] = rawCounts.get(ext)!;
  }
  return { filesScanned, fileTypeCounts, collected, reExportsByFile };
}

function makeEdgeBase(
  item: CollectedEdge,
  sourceRel: string,
  targetFile: string | null,
  targetPackage: string | null,
  targetLayer: string | null
): SourceEdgeBase {
  return {
    sourceFile: sourceRel,
    sourcePackage: item.pkg.name,
    sourceLayer: item.pkg.layer,
    line: item.ref.line,
    column: item.ref.column,
    specifier: item.ref.specifier,
    kind: item.ref.kind,
    typeOnly: item.ref.typeOnly,
    targetFile,
    targetPackage,
    targetLayer
  };
}

function evaluateCollectedEdge(
  item: CollectedEdge,
  ctx: {
    rootDir: string;
    manifestsByDirDesc: WorkspaceManifestMeta[];
    declaredDepsByPkg: Map<string, Set<string>>;
    reExportsByFile: Map<string, string[]>;
    isAllowedLayer: (fromLayer: string, toLayer: string) => boolean;
    exceptions: WorkspaceSourceException[];
  }
): { edge: SourceImportEdge; violations: SourceBoundaryViolation[] } {
  const sourceRel = relPosix(ctx.rootDir, item.file);
  const ex = findException(ctx.exceptions, sourceRel, item.ref.kind, item.ref.specifier);

  if (item.ref.dynamic || !item.resolved) {
    const base = makeEdgeBase(item, sourceRel, null, null, null);
    const rule: SourceViolationRule = item.ref.dynamic ? 'dynamic-specifier' : 'unresolved-specifier';
    const message = item.ref.dynamic
      ? `Computed ${item.ref.kind} specifier "${item.ref.specifier}" cannot be statically verified against ADR-0001.`
      : `In-scope specifier "${item.ref.specifier}" (${item.ref.kind}) could not be resolved to a workspace source file.`;
    return {
      edge: { ...base, declaredDependency: null, barrelTargets: [], allowed: Boolean(ex), exemptedBy: ex ? ex.id : null },
      violations: ex ? [] : [{ ...base, rule, message }]
    };
  }

  const targetRel = relPosix(ctx.rootDir, item.resolved);
  const targetPkg = findOwningPackage(item.resolved, ctx.manifestsByDirDesc);
  const barrelTargets = collectBarrelTargets(item.resolved, ctx.reExportsByFile).map((t) => relPosix(ctx.rootDir, t));

  if (!targetPkg) {
    const base = makeEdgeBase(item, sourceRel, targetRel, null, 'unclassified');
    return {
      edge: { ...base, declaredDependency: null, barrelTargets, allowed: Boolean(ex), exemptedBy: ex ? ex.id : null },
      violations: ex ? [] : [{ ...base, rule: 'unclassified-target', message: `Import target "${targetRel}" escapes all registered workspace packages.` }]
    };
  }

  const base = makeEdgeBase(item, sourceRel, targetRel, targetPkg.name, targetPkg.layer);
  if (targetPkg.dir === item.pkg.dir) {
    return { edge: { ...base, declaredDependency: true, barrelTargets, allowed: true, exemptedBy: null }, violations: [] };
  }

  const declaredDependency = (ctx.declaredDepsByPkg.get(item.pkg.name) || new Set<string>()).has(targetPkg.name);
  const classified = item.pkg.layer !== 'unclassified' && targetPkg.layer !== 'unclassified';
  const directionAllowed = classified && ctx.isAllowedLayer(item.pkg.layer, targetPkg.layer);
  const edge: SourceImportEdge = {
    ...base,
    declaredDependency,
    barrelTargets,
    allowed: Boolean(ex) || (directionAllowed && declaredDependency),
    exemptedBy: ex ? ex.id : null
  };
  if (ex) return { edge, violations: [] };

  const violations: SourceBoundaryViolation[] = [];
  if (!classified) {
    violations.push({ ...base, rule: 'unclassified-layer', message: `Unclassified layer crossing ${item.pkg.name} (${item.pkg.layer}) -> ${targetPkg.name} (${targetPkg.layer}).` });
  } else if (!directionAllowed) {
    violations.push({ ...base, rule: 'forbidden-layer', message: `Forbidden ADR-0001 direction: ${item.pkg.name} (${item.pkg.layer}) -> ${targetPkg.name} (${targetPkg.layer}) via "${item.ref.specifier}".` });
  }
  if (!declaredDependency) {
    violations.push({ ...base, rule: 'undeclared-dependency', message: `Undeclared cross-package dependency: ${item.pkg.name} imports ${targetPkg.name} (${targetRel}) without declaring it in package.json.` });
  }
  return { edge, violations };
}

export interface CheckWorkspaceSourceOptions {
  rootDir: string;
  manifests: WorkspaceManifestMeta[];
  isAllowedLayer: (fromLayer: string, toLayer: string) => boolean;
  exceptions?: WorkspaceSourceException[];
}

function checkWorkspaceSourceBoundaries(opts: CheckWorkspaceSourceOptions): WorkspaceSourceReport {
  const exceptions = opts.exceptions ?? DEFAULT_SOURCE_EXCEPTIONS;
  const manifestsByDirDesc = [...opts.manifests].sort((a, b) => b.dir.length - a.dir.length);
  const manifestsByNameDesc = [...opts.manifests].filter((m) => m.name).sort((a, b) => b.name.length - a.name.length);
  const declaredDepsByPkg = new Map<string, Set<string>>(opts.manifests.map((m) => [m.name, collectDeclaredDeps(m)]));
  const { filesScanned, fileTypeCounts, collected, reExportsByFile } = collectWorkspaceEdges(opts.rootDir, opts.manifests, manifestsByNameDesc);

  const edges: SourceImportEdge[] = [];
  const violations: SourceBoundaryViolation[] = [];
  const ctx = { rootDir: opts.rootDir, manifestsByDirDesc, declaredDepsByPkg, reExportsByFile, isAllowedLayer: opts.isAllowedLayer, exceptions };
  for (const item of collected) {
    const out = evaluateCollectedEdge(item, ctx);
    edges.push(out.edge);
    violations.push(...out.violations);
  }

  edges.sort((a, b) => a.sourceFile.localeCompare(b.sourceFile) || a.line - b.line || a.column - b.column || a.specifier.localeCompare(b.specifier) || a.kind.localeCompare(b.kind));
  violations.sort((a, b) => a.sourceFile.localeCompare(b.sourceFile) || a.line - b.line || a.column - b.column || a.rule.localeCompare(b.rule) || a.specifier.localeCompare(b.specifier));

  return {
    filesScanned,
    fileTypeCounts,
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
