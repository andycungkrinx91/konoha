'use strict';

/**
 * Resolve skills that ship as npm packages instead of being copied into every
 * client directory.
 *
 * A package is a skill when its `package.json` carries
 *
 *   "konoha": { "skill": true, "canonicalName": "konoha" }
 *
 * and holds `skills/<canonicalName>/SKILL.md`. Nothing here publishes or installs
 * anything: it only answers "which skill packages are present, and where".
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const SCOPE = '@konoha';
const NAME_PREFIX = 'skill-';

function _readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return null;
  }
}

/**
 * Validate one installed package. A malformed package is skipped, never thrown:
 * a broken third-party skill must not stop the indexer from reading the rest.
 */
function readSkillPackage(packageDir) {
  const manifestPath = path.join(packageDir, 'package.json');
  const manifest = _readJson(manifestPath);
  if (!manifest) return { skipped: `no readable package.json at ${manifestPath}` };

  const konoha = manifest.konoha;
  if (!konoha || konoha.skill !== true) return { skipped: `${manifest.name || packageDir} is not a konoha skill package` };
  if (typeof konoha.canonicalName !== 'string' || !konoha.canonicalName.trim()) {
    return { skipped: `${manifest.name || packageDir} declares konoha.skill but no konoha.canonicalName` };
  }

  const canonicalName = konoha.canonicalName.trim();
  const skillsDir = path.join(packageDir, 'skills');
  const skillFile = path.join(skillsDir, canonicalName, 'SKILL.md');
  if (!fs.existsSync(skillFile)) {
    return { skipped: `${manifest.name || packageDir} has no skills/${canonicalName}/SKILL.md` };
  }

  return {
    name: manifest.name,
    version: manifest.version || '0.0.0',
    canonicalName,
    skillsDir,
    packageDir,
    provenance: `pkg:${manifest.name}@${manifest.version || '0.0.0'}`
  };
}

function _nodeModulesDirs(roots) {
  const found = new Set();
  for (const root of roots) {
    let current = path.resolve(root);
    for (let depth = 0; depth < 6; depth++) {
      const candidate = path.join(current, 'node_modules');
      if (fs.existsSync(candidate)) found.add(candidate);
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return [...found];
}

function _declaredSkillPackages(roots) {
  const names = new Set();
  for (const root of roots) {
    const manifest = _readJson(path.join(path.resolve(root), 'package.json'));
    if (!manifest) continue;
    for (const field of ['dependencies', 'optionalDependencies', 'devDependencies']) {
      for (const name of Object.keys(manifest[field] || {})) {
        if (name.startsWith(`${SCOPE}/${NAME_PREFIX}`)) names.add(name);
      }
    }
    for (const name of Array.isArray(manifest.konohaSkillPackages) ? manifest.konohaSkillPackages : []) {
      if (typeof name === 'string') names.add(name);
    }
  }
  return [...names];
}

/**
 * @param {object} [options]
 * @param {string[]} [options.roots] search roots; defaults to cwd, the install root and ~/.konoha
 * @returns {{packages: Array, skipped: string[]}}
 */
function resolveSkillPackages(options = {}) {
  const roots = Array.isArray(options.roots) && options.roots.length
    ? options.roots.map((r) => path.resolve(r))
    : [process.cwd(), path.resolve(__dirname, '..'), path.join(os.homedir(), '.konoha')];

  const packages = new Map();
  const skipped = [];

  const consider = (packageDir) => {
    const result = readSkillPackage(packageDir);
    if (result.skipped) {
      // A directory that is simply not a skill package is not a finding.
      if (!result.skipped.endsWith('is not a konoha skill package')) skipped.push(result.skipped);
      return;
    }
    if (!packages.has(result.name)) packages.set(result.name, result);
  };

  // Declared names first, so an undeclared copy elsewhere cannot win precedence.
  for (const name of _declaredSkillPackages(roots)) {
    for (const nodeModules of _nodeModulesDirs(roots)) {
      const packageDir = path.join(nodeModules, ...name.split('/'));
      if (fs.existsSync(packageDir)) consider(packageDir);
    }
  }

  // Then every @konoha/skill-* actually on disk, which covers a workspace package
  // that is linked but never listed as a dependency of the install root.
  for (const nodeModules of _nodeModulesDirs(roots)) {
    const scopedDir = path.join(nodeModules, SCOPE);
    let entries = [];
    try {
      entries = fs.readdirSync(scopedDir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (!entry.name.startsWith(NAME_PREFIX)) continue;
      consider(path.join(scopedDir, entry.name));
    }
  }

  return { packages: [...packages.values()], skipped };
}

/** The skill directories those packages contribute, in resolution order. */
function getSkillPackageDirs(options = {}) {
  return resolveSkillPackages(options).packages.map((p) => p.skillsDir);
}

module.exports = {
  readSkillPackage,
  resolveSkillPackages,
  getSkillPackageDirs,
  SCOPE,
  NAME_PREFIX
};
