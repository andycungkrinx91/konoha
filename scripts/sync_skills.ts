#!/usr/bin/env node
'use strict';

/**
 * scripts/sync_skills.ts — Deploy skills from the canonical template tree to global mirrors.
 *
 * `src/templates/skills` is the single source of truth. This script copies it, unchanged,
 * into the user's `~/.agents/skills` and then runs `syncAllGlobalClientSkills()`, which
 * patches every client's own global skill directory in place. The repository's tracked
 * `.agents/skills` is *not* a destination — `tests/test_client_skills_sync.ts` holds it
 * byte-identical to `src/templates/skills`, so an edit belongs in the template tree.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const TEMPLATES_DIR = path.join(ROOT, 'src', 'templates', 'skills');
const PACKAGES_DIR = path.join(ROOT, 'packages', 'skills');

const LEGACY_CLIENT_SKILL_DIRS = [
  path.join(ROOT, '.cursor', 'skills'),
  path.join(ROOT, '.gemini', 'skills'),
  path.join(ROOT, '.commandcode', 'skills'),
  path.join(ROOT, '.claude', 'skills'),
  path.join(ROOT, '.opencode', 'skills'),
  path.join(ROOT, '.omp', 'skills'),
];

const LEGACY_FINGERPRINT_FILES = [
  path.join(ROOT, '.cursor', 'skills.fingerprint'),
  path.join(ROOT, '.gemini', 'skills.fingerprint'),
  path.join(ROOT, '.commandcode', 'skills.fingerprint'),
  path.join(ROOT, '.claude', 'skills.fingerprint'),
  path.join(ROOT, '.opencode', 'skills.fingerprint'),
  path.join(ROOT, '.omp', 'skills.fingerprint'),
];

const ALLOWED_DEPLOYED_ONLY = new Set();
const ALLOWED_EXTS = new Set(['.md', '.yaml', '.yml', '.json', '.py', '.js', '.ts']);

function safeRemove(targetPath, isDir = false) {
  if (!fs.existsSync(targetPath)) return 0;
  try {
    if (isDir) fs.rmSync(targetPath, { recursive: true, force: true });
    else fs.rmSync(targetPath, { force: true });
    return 1;
  } catch (err) {
    if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[sync_skills:safeRemove] ${err instanceof Error ? err.message : String(err)}\n`);
    return 0;
  }
}

function pruneLegacyClientMirrors() {
  let pruned = 0;
  for (const dir of LEGACY_CLIENT_SKILL_DIRS) {
    pruned += safeRemove(dir, true);
  }
  for (const file of LEGACY_FINGERPRINT_FILES) {
    pruned += safeRemove(file, false);
  }
  return pruned;
}

function lockedSkillRoots() {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'skills-lock.json'), 'utf-8'));
    return new Set(Object.keys(lock.skills || {}));
  } catch (_) {
    return new Set();
  }
}

function copyFileIfChanged(src, dest) {
  const destDir = path.dirname(dest);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }
  const srcBuf = fs.readFileSync(src);
  if (fs.existsSync(dest)) {
    const destBuf = fs.readFileSync(dest);
    if (srcBuf.equals(destBuf)) {
      return false; // unchanged
    }
  }
  fs.writeFileSync(dest, srcBuf);
  return true;
}

function pruneEmptyDir(dirPath) {
  try {
    if (fs.readdirSync(dirPath).length === 0) fs.rmdirSync(dirPath);
  } catch (err) { if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[sync_skills:pruneEmptyDir] ${err instanceof Error ? err.message : String(err)}\n`); }
}

function pruneStaleEntry(se, curr, opts) {
  const subFull = path.join(curr, se.name);
  if (se.isDirectory()) {
    const count = walkAndPruneDir(subFull, opts);
    pruneEmptyDir(subFull);
    return count;
  }
  const rel = path.relative(opts.targetDir, subFull).replace(/\\/g, '/');
  if (opts.context.isTemplate && ALLOWED_DEPLOYED_ONLY.has(rel)) return 0;
  if (!opts.context.validRelFiles.has(rel)) {
    return safeRemove(subFull, false);
  }
  return 0;
}

function walkAndPruneDir(curr, opts) {
  let subEntries;
  try {
    subEntries = fs.readdirSync(curr, { withFileTypes: true });
  } catch (err) {
    if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[sync_skills:walkAndPruneDir] ${err instanceof Error ? err.message : String(err)}\n`);
    return 0;
  }
  let count = 0;
  for (const se of subEntries) {
    count += pruneStaleEntry(se, curr, opts);
  }
  return count;
}

function pruneTopLevelEntry(e, targetDir, opts) {
  if (e.name === '.ignore' || e.name.endsWith('.fingerprint') || e.name === '.fingerprint') return 0;
  const full = path.join(targetDir, e.name);
  if (opts.context.validTopLevels && !opts.context.validTopLevels.has(e.name)) {
    return safeRemove(full, true);
  }
  if (e.isDirectory()) {
    return walkAndPruneDir(full, opts);
  }
  return 0;
}

function pruneStaleFiles(targetDir, context = {}) {
  if (!fs.existsSync(targetDir)) return 0;
  let entries;
  try {
    entries = fs.readdirSync(targetDir, { withFileTypes: true });
  } catch (err) {
    if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[sync_skills:pruneStaleFiles] ${err instanceof Error ? err.message : String(err)}\n`);
    return 0;
  }

  let removedCount = 0;
  const opts = { targetDir, context };
  for (const e of entries) {
    removedCount += pruneTopLevelEntry(e, targetDir, opts);
  }
  return removedCount;
}

function syncSkillFile(full, baseDir, state) {
  const ext = path.extname(full).toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) return;

  const rel = path.relative(baseDir, full).replace(/\\/g, '/');
  const skillRoot = rel.split('/')[0];
  state.validRelFiles.add(rel);
  state.totalCount++;

  if (!ALLOWED_DEPLOYED_ONLY.has(rel) && !state.lockedRoots.has(skillRoot)) {
    const dest = path.join(state.destDir, rel);
    if (copyFileIfChanged(full, dest)) state.updatedCount++;
  }
}

function walkSyncFiles(currentDir, baseDir, state) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(currentDir, e.name);
    if (e.isDirectory()) {
      walkSyncFiles(full, baseDir, state);
    } else if (e.isFile()) {
      syncSkillFile(full, baseDir, state);
    }
  }
}

function syncSkills() {
  const sourceDir = TEMPLATES_DIR;
  if (!fs.existsSync(sourceDir)) {
    console.error(`Error: Canonical templates directory ${sourceDir} does not exist`);
    process.exit(1);
  }

  const legacyPruned = pruneLegacyClientMirrors();
  const packageResult = syncSkillPackages();
  const lockedRoots = lockedSkillRoots();
  const globalMirror = path.join(os.homedir(), '.agents', 'skills');
  const destDir = globalMirror;
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  const validRelFiles = new Set();
  const validTopLevels = new Set();
  const topEntries = fs.readdirSync(sourceDir, { withFileTypes: true });
  for (const t of topEntries) {
    if (t.isDirectory()) validTopLevels.add(t.name);
  }

  const state = { validRelFiles, lockedRoots, destDir, updatedCount: 0, totalCount: 0 };
  walkSyncFiles(sourceDir, sourceDir, state);

  const prunedCount = pruneStaleFiles(destDir, { validTopLevels, validRelFiles, isTemplate: false });
  const soulUpdated = syncSoul();
  let clientSynced = 0;
  try {
    const { syncAllGlobalClientSkills } = require('@konoha/domain');
    const res = syncAllGlobalClientSkills();
    clientSynced = (res.installed || 0) + (res.patched || 0);
  } catch (err) { if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[sync_skills:syncAllGlobalClientSkills] ${err instanceof Error ? err.message : String(err)}\n`); }

  console.log(`✓ Skill sync complete: ${state.totalCount} files checked, ${state.updatedCount} copies updated, ${clientSynced} global client files synced, ${prunedCount} stray items pruned, ${legacyPruned} legacy client mirrors cleaned (SOUL.md synced: ${soulUpdated} updated).`);
  if (packageResult.packages) {
    console.log(`✓ Skill packages: ${packageResult.packages} package(s) regenerated from templates (${packageResult.updated} files written, ${packageResult.pruned} stray files pruned).`);
  }
}

/**
 * The package is generated FROM the template tree, never edited directly, which is
 * what keeps `test_client_skills_sync.ts` able to assert byte equality in one place.
 * Only packages that already declare themselves are touched, so adding a skill to
 * the npm surface is a package.json away.
 */
function syncSkillPackages() {
  if (!fs.existsSync(PACKAGES_DIR)) return { packages: 0, updated: 0, pruned: 0 };
  let packageDirs = [];
  try {
    packageDirs = fs.readdirSync(PACKAGES_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(PACKAGES_DIR, e.name));
  } catch (_) {
    return { packages: 0, updated: 0, pruned: 0 };
  }

  let packages = 0;
  let updated = 0;
  let pruned = 0;
  for (const packageDir of packageDirs) {
    const manifestPath = path.join(packageDir, 'package.json');
    if (!fs.existsSync(manifestPath)) continue;
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (_) {
      continue;
    }
    const canonicalName = manifest.konoha && manifest.konoha.skill === true ? manifest.konoha.canonicalName : null;
    if (!canonicalName) continue;
    const templateDir = path.join(TEMPLATES_DIR, canonicalName);
    if (!fs.existsSync(templateDir)) {
      console.warn(`! ${manifest.name}: no src/templates/skills/${canonicalName} to generate from`);
      continue;
    }

    const targetDir = path.join(packageDir, 'skills', canonicalName);
    const validRelFiles = new Set();
    const state = { validRelFiles, lockedRoots: new Set(), destDir: targetDir, updatedCount: 0, totalCount: 0 };
    walkSyncFiles(templateDir, templateDir, state);
    // Pruning needs the template's own top-level entries, not an empty set: every
    // file and subdirectory of a skill is real content, and an empty allowlist
    // would delete it right after the copy. Both kinds count, because a skill
    // directory mixes SKILL.md with references/.
    const validTopLevels = new Set(fs.readdirSync(templateDir).map((name) => name));
    pruned += pruneStaleFiles(targetDir, { validTopLevels, validRelFiles, isTemplate: false });
    updated += state.updatedCount;
    packages++;
  }
  return { packages, updated, pruned };
}

function syncSoul() {
  const soulSrc = fs.existsSync(path.join(ROOT, 'src', 'templates', 'SOUL.md'))
    ? path.join(ROOT, 'src', 'templates', 'SOUL.md')
    : path.join(os.homedir(), '.agents', 'SOUL.md');

  if (!fs.existsSync(soulSrc)) return 0;

  // One writer: @konoha/domain soulSync rewrites the managed block and leaves whatever
  // the user wrote outside <!-- KONOHA-START -->/<!-- KONOHA-END --> untouched.
  // Copying the raw template here would delete that prose on every sync.
  const { syncSoulAcrossClients } = require('@konoha/domain');
  const res = syncSoulAcrossClients({ home: os.homedir() });
  return (res.updated || 0) + (res.appended || 0);
}

if (require.main === module) {
  syncSkills();
}

module.exports = { syncSkills, syncSoul, syncSkillPackages };
