'use strict';

const moduleBuiltin = require('node:module');
const path = require('node:path');

export interface SvelteRawReference {
  specifier: string;
  kind:
    | 'static-import'
    | 'side-effect-import'
    | 'type-import'
    | 're-export'
    | 'type-export'
    | 'import-equals'
    | 'static-require'
    | 'dynamic-import'
    | 'dynamic-require';
  typeOnly: boolean;
  dynamic: boolean;
  line: number;
  column: number;
}

export interface SveltePackageMeta {
  dir: string;
  pkg: Record<string, unknown>;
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

function extractSvelteReferences(
  filePath: string,
  content: string,
  pkgDir: string,
  extractSourceReferences: (filePath: string, scriptContent: string) => SvelteRawReference[]
): SvelteRawReference[] {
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
  const refs: SvelteRawReference[] = [];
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

function resolvePackageImport(
  spec: string,
  pkgMeta: SveltePackageMeta,
  helpers: {
    pickExportTarget: (value: unknown) => string | null;
    resolveExportTarget: (pkgDir: string, target: string) => string | null;
  }
): string | null {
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
    const rawTarget = helpers.pickExportTarget(importsObj[pattern]);
    if (!rawTarget) continue;
    const expandedTarget = pattern.includes('*') ? rawTarget.replace('*', matched) : rawTarget;
    if (!expandedTarget.startsWith('./') && !expandedTarget.startsWith('../')) continue;
    const hit = helpers.resolveExportTarget(pkgMeta.dir, expandedTarget);
    if (hit) return hit;
  }
  return null;
}

module.exports = {
  loadSvelteCompiler,
  computeLineColOffset,
  extractSvelteReferences,
  matchPackageImportPattern,
  resolvePackageImport
};
