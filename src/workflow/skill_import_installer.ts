'use strict';

/**
 * src/skill_import_installer.ts — install an external skill, fail-closed.
 *
 * Order matters here and is the whole point of the module:
 *
 *   1. normalize the source into Konoha's canonical layout in a staging dir;
 *   2. run the Guardian risk scan on the staged copy;
 *   3. only then copy it into the active skill tree.
 *
 * A skill that scores above the Guardian threshold, or trips a critical rule, is
 * rejected and its staging directory is deleted. Nothing reaches the active tree
 * before step 3, so a rejected skill cannot be loaded by an agent even briefly.
 *
 * The source may be a local path (already fetched by the caller) or a repository
 * URL, in which case it is fetched with the existing staged clone path. Both go
 * through the same normalize-and-scan gate.
 */

import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import childProcess = require('node:child_process');
import skillGuardian = require('./kage-reviewer/skill_guardian');
import layouts = require('./skill_import_layouts');

export interface ImportOptions {
  /** Skill to install when the source holds several. */
  selectName?: string | null;
  /** Override the active skill root. Defaults to `<home>/.agents/skills`. */
  targetRoot?: string;
  /** Keep the staging directory (diagnostics only). */
  keepStaging?: boolean;
  /** Byte ceiling for one skill. */
  maxBytes?: number;
  /** File-count ceiling for one skill. */
  maxFiles?: number;
}

export interface ImportResult {
  ok: boolean;
  skillName: string;
  layout: layouts.SkillSourceLayout;
  /** Directory written in the active skill tree; empty when rejected. */
  installedPath: string;
  guardian: {
    verdict: 'allow' | 'block';
    score: number;
    threshold: number;
    findings: string[];
  } | null;
  files: string[];
  bytes: number;
}

export class SkillImportError extends Error {
  readonly code: string;
  readonly guardian: ImportResult['guardian'];
  constructor(code: string, message: string, guardian: ImportResult['guardian'] = null) {
    super(message);
    this.name = 'SkillImportError';
    this.code = code;
    this.guardian = guardian;
  }
}

/**
 * A repository URL is fetched; anything else is treated as a local path. Only
 * these schemes are accepted, so a `file:` or `data:` string cannot reach git.
 */
function _looksLikeRepoUrl(source: string): boolean {
  return /^(?:https?|ssh|git):\/\//i.test(source) || source.startsWith('git@');
}

function _defaultTargetRoot(): string {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  return path.join(home, '.agents', 'skills');
}

/**
 * Stage a repository URL by cloning it into `stagingDir`. Only `git` runs, with
 * no shell, so a URL cannot smuggle a command. The URL itself is validated by
 * the Guardian's `validateSkillSourceTarget` before this is reached.
 */
function _stageFromRepoUrl(repoUrl: string, stagingDir: string): void {
  const run = childProcess.spawnSync('git', ['clone', '--depth', '1', '--quiet', repoUrl, stagingDir], {
    encoding: 'utf8',
    timeout: 120000,
    shell: false
  });
  if (run.error) {
    throw new SkillImportError('FETCH_FAILED', `Could not run git: ${run.error.message}`);
  }
  if (run.status !== 0) {
    const detail = (run.stderr || run.stdout || '').trim() || `exit status ${String(run.status)}`;
    throw new SkillImportError('FETCH_FAILED', `Could not fetch ${repoUrl}: ${detail}`);
  }
}

/**
 * Install an external skill from a local directory or a repository URL.
 *
 * Every rejection throws a SkillImportError with a machine-readable `code`; the
 * active skill tree is left untouched in every failure path.
 */
export function importExternalSkill(
  source: string,
  options: ImportOptions = {}
): ImportResult {
  const targetRoot = options.targetRoot || _defaultTargetRoot();
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_skill_import_'));
  const checkoutDir = path.join(stagingRoot, 'source');
  const normalizedDir = path.join(stagingRoot, 'normalized');
  const isUrl = _looksLikeRepoUrl(source);
  let sourceRoot = checkoutDir;

  try {
    if (isUrl) {
      const validated = skillGuardian.validateSkillSourceTarget(source, options.selectName || 'skill');
      _stageFromRepoUrl(validated.cleanUrl, checkoutDir);
    } else {
      let stat: fs.Stats;
      try { stat = fs.statSync(source); } catch {
        throw new SkillImportError('SOURCE_NOT_FOUND', `Skill source does not exist: ${source}`);
      }
      if (!stat.isDirectory()) {
        throw new SkillImportError('SOURCE_NOT_DIRECTORY', `Skill source is not a directory: ${source}`);
      }
      // A local tree is read in place. Copying it first would walk whatever it
      // contains (node_modules, .git, model weights) before any allowlist or
      // size bound applies, so only validated files ever reach the staging dir.
      sourceRoot = path.resolve(source);
    }

    const normalized = layouts.normalizeExternalSkill(sourceRoot, normalizedDir, {
      selectName: options.selectName ?? null,
      maxBytes: options.maxBytes,
      maxFiles: options.maxFiles
    });

    // The scan runs on the normalized copy, so what is scanned is exactly what
    // would be installed: no post-scan file can differ from the scanned one.
    const scan = skillGuardian.scanSkillDirectory(normalized.dir, normalized.name);
    const guardianSummary = {
      verdict: scan.verdict,
      score: scan.score,
      threshold: scan.threshold ?? skillGuardian.GUARDIAN_THRESHOLD,
      findings: scan.findings.map((f) => `[${f.severity}] ${f.ruleId} ${f.file}:${f.line}`)
    };

    if (scan.verdict === 'block') {
      throw new SkillImportError(
        'GUARDIAN_BLOCKED',
        `Skill "${normalized.name}" was rejected by the Guardian: risk score ${scan.score}/100 ` +
        `(threshold ${guardianSummary.threshold}). Findings: ` +
        `${guardianSummary.findings.slice(0, 5).join(', ') || 'none listed'}`,
        guardianSummary
      );
    }

    const installedPath = path.join(targetRoot, normalized.name);
    fs.mkdirSync(targetRoot, { recursive: true });
    fs.rmSync(installedPath, { recursive: true, force: true });
    fs.cpSync(normalized.dir, installedPath, { recursive: true });

    return {
      ok: true,
      skillName: normalized.name,
      layout: normalized.layout,
      installedPath,
      guardian: guardianSummary,
      files: normalized.files,
      bytes: normalized.bytes
    };
  } finally {
    if (!options.keepStaging) {
      try { fs.rmSync(stagingRoot, { recursive: true, force: true }); } catch { /* cleanup */ }
    }
  }
}

export { layouts as skillImportLayouts };
