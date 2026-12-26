#!/usr/bin/env node
'use strict';

/**
 * scripts/bump_version.ts — Automated, deterministic version bumping & consistency check.
 *
 * Usage:
 *   node scripts/bump_version.ts <newVersion>   # Bumps version across all managed files
 *   node scripts/bump_version.ts --check        # Verifies all managed files reflect package.json
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = process.env.KONOHA_BUMP_ROOT
  ? path.resolve(process.env.KONOHA_BUMP_ROOT)
  : path.resolve(__dirname, '..');

const { discoverVersionClaims, claimDrift, rewriteStaleClaims } = require('./lib/version_claims.ts');
const { checkUpstreamSkills } = require('./check_upstream_skills.ts');
const { MANIFEST_REL_PATH, verifyRenderedAssetsManifest } = require('./lib/rendered_assets_manifest.ts');

const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?$/;

function readJson(relPath) {
  const full = path.join(ROOT_DIR, relPath);
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

function writeJson(relPath, obj) {
  const full = path.join(ROOT_DIR, relPath);
  fs.writeFileSync(full, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function replaceInFile(relPath, pattern, replacement) {
  const full = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(full)) {
    throw new Error(`Managed file missing: ${relPath}`);
  }
  const original = fs.readFileSync(full, 'utf8');
  let count = 0;
  const updated = original.replace(pattern, (...args) => {
    count++;
    return typeof replacement === 'function' ? replacement(...args) : replacement;
  });
  if (count === 0) {
    if (typeof replacement === 'string' && original.includes(replacement)) {
      return 0;
    }
    throw new Error(`Zero replacements in ${relPath} for pattern ${pattern}`);
  }
  fs.writeFileSync(full, updated, 'utf8');
  return count;
}

function getPackageFiles(version) {
  return [
    {
      path: 'package.json',
      check: (c) => JSON.parse(c).version === version,
      bump: (oldV, newV) => {
        const pkg = readJson('package.json');
        pkg.version = newV;
        writeJson('package.json', pkg);
        return 1;
      }
    },
    {
      path: 'apps/web/package.json',
      check: (c) => JSON.parse(c).version === version,
      bump: (oldV, newV) => {
        const pkg = readJson('apps/web/package.json');
        pkg.version = newV;
        writeJson('apps/web/package.json', pkg);
        return 1;
      }
    },
    {
      path: 'apps/web/src/routes/+layout.svelte',
      check: (c) => c.includes(`version: '${version}'`),
      bump: (oldV, newV) => replaceInFile('apps/web/src/routes/+layout.svelte', new RegExp(`version: '${oldV}'`, 'g'), `version: '${newV}'`)
    }
  ];
}

function getTemplateAndConfigFiles(version) {
  return [
    {
      path: 'Dockerfile',
      check: (c) => c.includes(`(v${version})`),
      bump: (oldV, newV) => replaceInFile('Dockerfile', new RegExp(`\\(v${oldV}\\)`, 'g'), `(v${newV})`)
    },
    {
      path: 'packages/domain/src/agent_contract.ts',
      check: (c) => c.includes(`CONTRACT_VERSION = '${version}';`),
      bump: (oldV, newV) => replaceInFile('packages/domain/src/agent_contract.ts', new RegExp(`CONTRACT_VERSION = '${oldV}';`, 'g'), `CONTRACT_VERSION = '${newV}';`)
    },
    {
      path: 'src/templates/AGENTS.md',
      check: (c) => c.includes(`## Konoha runtime contract (${version})`),
      bump: (oldV, newV) => replaceInFile('src/templates/AGENTS.md', new RegExp(`## Konoha runtime contract \\(${oldV}\\)`, 'g'), `## Konoha runtime contract (${newV})`)
    },
    {
      path: 'src/templates/GEMINI.md',
      check: (c) => c.includes(`## Konoha runtime contract (${version})`),
      bump: (oldV, newV) => replaceInFile('src/templates/GEMINI.md', new RegExp(`## Konoha runtime contract \\(${oldV}\\)`, 'g'), `## Konoha runtime contract (${newV})`)
    }
  ];
}

function getDocumentationFiles(version) {
  return [
    {
      path: 'README.md',
      check: (c) => c.includes(`Release-v${version}-blue`) && c.includes(`alt="Release v${version}"`),
      bump: (oldV, newV) => {
        let n = replaceInFile('README.md', new RegExp(`Release-v${oldV}-blue`, 'g'), `Release-v${newV}-blue`);
        n += replaceInFile('README.md', new RegExp(`alt="Release v${oldV}"`, 'g'), `alt="Release v${newV}"`);
        return n;
      }
    },
    {
      path: 'docs/QA-TEST-CHECKLIST.md',
      // Anchored to the matrix header and the `konoha version` row: the per-section
      // `(vX.Y.Z)` tags below the header are historical records and must never be rewritten.
      check: (c) => c.includes(`Authoritative verification matrix for Konoha MCP Tools Orchestrator (v${version})`)
        && c.includes(`| Displays \`${version}\`, queries npm registry`),
      bump: (oldV, newV) => {
        let n = replaceInFile(
          'docs/QA-TEST-CHECKLIST.md',
          new RegExp(`(Authoritative verification matrix for Konoha MCP Tools Orchestrator \\(v)${oldV.replace(/\./g, '\\.')}(\\))`),
          (_m, a, b) => `${a}${newV}${b}`
        );
        n += replaceInFile(
          'docs/QA-TEST-CHECKLIST.md',
          new RegExp(`(\\| Displays \`)${oldV.replace(/\./g, '\\.')}(\`, queries npm registry)`),
          (_m, a, b) => `${a}${newV}${b}`
        );
        return n;
      }
    },
    {
      path: 'docs/SECURITY.md',
      // Anchored to the document title: section tags record the release a control landed in.
      check: (c) => c.includes(`# Konoha MCP Security Architecture & Ingress Controls (v${version})`),
      bump: (oldV, newV) => replaceInFile(
        'docs/SECURITY.md',
        new RegExp(`(^# Konoha MCP Security Architecture & Ingress Controls \\(v)${oldV.replace(/\./g, '\\.')}(\\))`, 'm'),
        (_m, a, b) => `${a}${newV}${b}`
      )
    },
    {
      path: 'docs/BENCHMARK.md',
      check: (c) => c.includes(`(v${version})`),
      bump: (oldV, newV) => replaceInFile('docs/BENCHMARK.md', new RegExp(`\\(v${oldV}\\)`, 'g'), `(v${newV})`)
    },
    {
      path: 'docs/ARCHITECTURE.md',
      check: (c) => c.includes(`(version ${version})`),
      bump: (oldV, newV) => replaceInFile('docs/ARCHITECTURE.md', new RegExp(`\\(version ${oldV}\\)`, 'g'), `(version ${newV})`)
    },
    {
      path: 'docs/SETUP-CURSOR.md',
      // `verified at <version>` below the intro is a dated record of the last run, not a
      // current-version claim, so only the intro marker is managed.
      check: (c) => c.includes(`Konoha **v${version}**`),
      bump: (oldV, newV) => replaceInFile('docs/SETUP-CURSOR.md', new RegExp(`Konoha \\*\\*v${oldV.replace(/\./g, '\\.')}\\*\\*`, 'g'), `Konoha **v${newV}**`)
    },
    {
      path: 'docs/TELEGRAM_INTEGRATION_GUIDE.md',
      check: (c) => c.includes(`**Konoha MCP Version:** v${version}`),
      bump: (oldV, newV) => replaceInFile('docs/TELEGRAM_INTEGRATION_GUIDE.md', new RegExp(`\\*\\*Konoha MCP Version:\\*\\* v${oldV.replace(/\./g, '\\.')}`, 'g'), `**Konoha MCP Version:** v${newV}`)
    },
    {
      path: 'docs/architecture/CANONICAL-CLI.md',
      check: (c) => c.includes(`(Konoha v${version})`),
      bump: (oldV, newV) => replaceInFile('docs/architecture/CANONICAL-CLI.md', new RegExp(`\\(Konoha v${oldV.replace(/\./g, '\\.')}\\)`, 'g'), `(Konoha v${newV})`)
    },
    {
      path: 'docs/VPS-INSTALL.md',
      check: (c) => c.includes(`akatsuki-cyber-pack-${version}.tar.zst`),
      bump: (oldV, newV) => replaceInFile('docs/VPS-INSTALL.md', new RegExp(`akatsuki-cyber-pack-${oldV.replace(/\./g, '\\.')}\\.tar\\.zst`, 'g'), `akatsuki-cyber-pack-${newV}.tar.zst`)
    },
    {
      // The table is asserted by tests/test_manual_book.js, which requires
      // `| Manual version | <package.json version> |`. Bumping only the
      // "Version of record" line left that assertion failing after a release
      // bump, so every version-bearing row in the header is managed here.
      path: 'docs/MANUAL.md',
      check: (c) => c.includes(`**Version of record: ${version}**`) && c.includes(`| Manual version | ${version} |`),
      bump: (oldV, newV) => {
        const esc = (v) => v.replace(/\./g, '\\.');
        replaceInFile('docs/MANUAL.md', new RegExp(`\\*\\*Version of record: ${esc(oldV)}\\*\\*`, 'g'), `**Version of record: ${newV}**`);
        replaceInFile('docs/MANUAL.md', new RegExp(`\\| Manual version \\| ${esc(oldV)} \\|`, 'g'), `| Manual version | ${newV} |`);
        replaceInFile('docs/MANUAL.md', new RegExp(`\\| Code reference \\| \\x60package\\.json\\x60 version \\x60${esc(oldV)}\\x60`, 'g'), `| Code reference | \x60package.json\x60 version \x60${newV}\x60`);
        const full = path.join(ROOT_DIR, 'docs/MANUAL.md');
        let text = fs.readFileSync(full, 'utf8');
        text = text.replace(new RegExp(`tagged \\x60v${esc(oldV)}\\x60`, 'g'), `tagged \x60v${newV}\x60`);
        text = text.replace(new RegExp(`\\*\\*${esc(oldV)} unreleased\\*\\*`, 'g'), `**${newV} unreleased**`);
        text = text.replace(new RegExp(`Because ${esc(oldV)} is not on the registry`, 'g'), `Because ${newV} is not on the registry`);
        fs.writeFileSync(full, text, 'utf8');
        return 1;
      }
    },
    {
      path: 'docs/README.md',
      check: (c) => c.includes(`Capability to file to tool mapping for v${version}`)
        && c.includes(`| v${version} ingress, auth`)
        && c.includes(`The whole product for ${version}`),
      bump: (oldV, newV) => {
        let n = replaceInFile('docs/README.md', new RegExp(`Capability to file to tool mapping for v${oldV.replace(/\./g, '\\.')}`, 'g'), `Capability to file to tool mapping for v${newV}`);
        n += replaceInFile('docs/README.md', new RegExp(`\\| v${oldV.replace(/\./g, '\\.')} ingress, auth`, 'g'), `| v${newV} ingress, auth`);
        n += replaceInFile('docs/README.md', new RegExp(`The whole product for ${oldV.replace(/\./g, '\\.')}`, 'g'), `The whole product for ${newV}`);
        return n;
      }
    },
    {
      path: 'docs/SETUP-CLI.md',
      check: (c) => c.includes(`\`${version}\``),
      bump: (oldV, newV) => replaceInFile('docs/SETUP-CLI.md', new RegExp(`\`${oldV}\``, 'g'), `\`${newV}\``)
    },
    {
      path: 'docs/architecture/CANONICAL-API.md',
      check: (c) => c.includes(`**Document Version:** ${version}`),
      bump: (oldV, newV) => {
        let n = replaceInFile('docs/architecture/CANONICAL-API.md', new RegExp(`\\*\\*Document Version:\\*\\* ${oldV}`, 'g'), `**Document Version:** ${newV}`);
        n += replaceInFile('docs/architecture/CANONICAL-API.md', new RegExp(`v${oldV.replace(/\./g, '\\.')}`, 'g'), `v${newV}`);
        return n;
      }
    },
    {
      path: 'docs/architecture/CAPABILITY-MAP.md',
      check: (c) => c.includes(`**Document Version:** ${version}`),
      bump: (oldV, newV) => {
        let n = replaceInFile('docs/architecture/CAPABILITY-MAP.md', new RegExp(`\\*\\*Document Version:\\*\\* ${oldV}`, 'g'), `**Document Version:** ${newV}`);
        n += replaceInFile('docs/architecture/CAPABILITY-MAP.md', new RegExp(`v${oldV.replace(/\./g, '\\.')}`, 'g'), `v${newV}`);
        return n;
      }
    },
    {
      path: 'scripts/lib/data.json',
      check: (c) => c.includes(`v${version}`),
      bump: (oldV, newV) => replaceInFile('scripts/lib/data.json', new RegExp(oldV, 'g'), newV)
    },
    {
      path: 'CHANGELOG.md',
      check: (c) => c.includes(`## [${version}]`),
      bump: (oldV, newV) => {
        const full = path.join(ROOT_DIR, 'CHANGELOG.md');
        const content = fs.readFileSync(full, 'utf8');
        const dateStr = new Date().toISOString().slice(0, 10);
        const header = `## [${newV}] - ${dateStr}\n\n`;
        if (content.includes(`## [${newV}]`)) {
          return 1;
        }
        fs.writeFileSync(full, header + content, 'utf8');
        return 1;
      }
    }
  ];
}

function getDiagramFiles(version) {
  return [
    {
      path: 'docs/diagrams/konoha-architecture.drawio',
      check: (c) => c.includes(`(v${version})`),
      bump: (oldV, newV) => replaceInFile('docs/diagrams/konoha-architecture.drawio', new RegExp(`v${oldV.replace(/\./g, '\\.')}\\b`, 'g'), `v${newV}`)
    },
    {
      path: 'docs/diagrams/konoha-infrastructure-architecture.drawio',
      check: (c) => c.includes(`(v${version})`),
      bump: (oldV, newV) => replaceInFile('docs/diagrams/konoha-infrastructure-architecture.drawio', new RegExp(`v${oldV.replace(/\./g, '\\.')}\\b`, 'g'), `v${newV}`)
    },
    {
      path: 'docs/diagrams/yamanaka-2d-workflow.drawio',
      check: (c) => c.includes(`· v${version}`),
      bump: (oldV, newV) => replaceInFile('docs/diagrams/yamanaka-2d-workflow.drawio', new RegExp(`v${oldV.replace(/\./g, '\\.')}\\b`, 'g'), `v${newV}`)
    },
    {
      path: 'docs/diagrams/yamanaka-3d-workflow.drawio',
      check: (c) => c.includes(`· v${version}`),
      bump: (oldV, newV) => replaceInFile('docs/diagrams/yamanaka-3d-workflow.drawio', new RegExp(`v${oldV.replace(/\./g, '\\.')}\\b`, 'g'), `v${newV}`)
    }
  ];
}

function getManagedFileList(version) {
  return [
    ...getPackageFiles(version),
    ...getTemplateAndConfigFiles(version),
    ...getDocumentationFiles(version),
    ...getDiagramFiles(version)
  ];
}

const COMPLIANCE_DIR_REL = 'docs/SecurityCompliance';

function verifySecurityComplianceReport(
  version: string,
  options: { rootDir?: string } = {}
): { ok: boolean; matches: string[]; errors: string[] } {
  const rootDir = options.rootDir || ROOT_DIR;
  const complianceDir = path.join(rootDir, COMPLIANCE_DIR_REL);
  const errors: string[] = [];
  if (!fs.existsSync(complianceDir)) {
    return {
      ok: false,
      matches: [],
      errors: [`Missing ${COMPLIANCE_DIR_REL}/ directory; every release must include a security compliance report for v${version}`]
    };
  }
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const filePattern = new RegExp(`_${escaped}(?:_|\\.md$)`, 'i');
  const entries = fs.readdirSync(complianceDir).filter((name: string) => name.endsWith('.md') && filePattern.test(name));
  const matches: string[] = [];
  for (const name of entries) {
    const abs = path.join(complianceDir, name);
    const content = fs.readFileSync(abs, 'utf8').trim();
    if (content.length >= 200) {
      matches.push(`${COMPLIANCE_DIR_REL}/${name}`);
    } else {
      errors.push(`${COMPLIANCE_DIR_REL}/${name} is empty or too short (${content.length} chars)`);
    }
  }
  if (matches.length === 0) {
    errors.push(
      `Missing required security compliance report for v${version} under ${COMPLIANCE_DIR_REL}/ (expected e.g. ${COMPLIANCE_DIR_REL}/security_compliance_report_${version}_YYYY-MM-DD.md)`
    );
  }
  return { ok: matches.length > 0 && errors.length === 0, matches, errors };
}

function runCheck() {
  const pkg = readJson('package.json');
  const currentVersion = pkg.version;
  console.log(`Checking version consistency against package.json (v${currentVersion})...\n`);

  const manifest = getManagedFileList(currentVersion);
  let hasErrors = false;

  for (const item of manifest) {
    const full = path.join(ROOT_DIR, item.path);
    if (!fs.existsSync(full)) {
      console.error(`  ✗ [MISSING] ${item.path}`);
      hasErrors = true;
      continue;
    }
    const content = fs.readFileSync(full, 'utf8');
    if (item.check(content)) {
      console.log(`  ✓ ${item.path}`);
    } else {
      console.error(`  ✗ [STALE/INCONSISTENT] ${item.path} does not reflect v${currentVersion}`);
      hasErrors = true;
    }
  }

  if (hasErrors) {
    console.error('\nVersion consistency check FAILED.');
    process.exit(1);
  }

  // The manifest covers the files a bump rewrites. Discovery covers every other
  // active claim in the tree — a doc that asserts a release version without
  // being on the manifest still has to agree with package.json.
  const drift = claimDrift(currentVersion, { rootDir: ROOT_DIR });
  if (drift.length > 0) {
    console.error('\nActive version claims disagree with package.json:');
    for (const claim of drift) {
      console.error(`  ✗ ${claim.path}:${claim.line} [${claim.label}] claims ${claim.version}`);
    }
    console.error(`\n${drift.length} stale claim(s). Run \`node scripts/bump_version.ts <version>\` to rewrite them.`);
    process.exit(1);
  }
  console.log(`  ✓ ${discoverVersionClaims({ rootDir: ROOT_DIR }).length} discovered version claims agree with v${currentVersion}`);

  const upstreamManifestPath = path.join(ROOT_DIR, 'scripts', 'upstream_skills_manifest.json');
  if (fs.existsSync(upstreamManifestPath) || ROOT_DIR === path.resolve(__dirname, '..')) {
    const upstreamCheck = checkUpstreamSkills({ rootDir: ROOT_DIR, expectedVersion: currentVersion });
    if (!upstreamCheck.ok) {
      console.error('\nUpstream skills manifest check FAILED:');
      for (const err of upstreamCheck.errors) {
        console.error(`  ✗ ${err}`);
      }
      process.exit(1);
    }
    console.log(`  ✓ Upstream skills manifest verified (${upstreamCheck.checkedSkills} sources, ${upstreamCheck.checkedFiles} files reviewed for v${currentVersion})`);
  }

  const renderedManifestPath = path.join(ROOT_DIR, MANIFEST_REL_PATH);
  if (fs.existsSync(renderedManifestPath) || ROOT_DIR === path.resolve(__dirname, '..')) {
    const assetCheck = verifyRenderedAssetsManifest(currentVersion, { rootDir: ROOT_DIR, minAssets: 36 });
    if (!assetCheck.ok) {
      console.error('\nRendered version-bearing assets check FAILED:');
      for (const err of assetCheck.errors) {
        console.error(`  ✗ ${err}`);
      }
      process.exit(1);
    }
    console.log(`  ✓ Rendered assets manifest verified (${assetCheck.checked} assets match v${currentVersion} SHA-256)`);
  }

  const complianceDirPath = path.join(ROOT_DIR, COMPLIANCE_DIR_REL);
  if (fs.existsSync(complianceDirPath) || ROOT_DIR === path.resolve(__dirname, '..')) {
    const complianceCheck = verifySecurityComplianceReport(currentVersion, { rootDir: ROOT_DIR });
    if (!complianceCheck.ok) {
      console.error('\nSecurityCompliance report check FAILED:');
      for (const err of complianceCheck.errors) {
        console.error(`  ✗ ${err}`);
      }
      process.exit(1);
    }
    console.log(`  ✓ SecurityCompliance report verified (${complianceCheck.matches.join(', ')})`);
  }

  console.log(`\nVersion consistency check PASSED (all ${manifest.length} files synchronized at v${currentVersion}).`);
}

function runBump(newVersion) {
  if (!SEMVER_REGEX.test(newVersion)) {
    console.error(`Invalid semver version: "${newVersion}". Expected format: x.y.z`);
    process.exit(1);
  }

  const pkg = readJson('package.json');
  const oldVersion = pkg.version;

  if (oldVersion === newVersion) {
    console.error(`Target version "${newVersion}" equals current version. Nothing to bump.`);
    process.exit(1);
  }

  console.log(`Bumping Konoha MCP version: v${oldVersion} → v${newVersion}\n`);
  const manifest = getManagedFileList(oldVersion);
  const results: Array<{ path: string; status: string; count: number }> = [];

  for (const item of manifest) {
    try {
      const count = item.bump(oldVersion, newVersion);
      results.push({ path: item.path, status: 'UPDATED', count });
    } catch (err) {
      console.error(`Failed bumping ${item.path}: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }

  console.log('┌────────────────────────────────────────────────────────┬───────────┬───────┐');
  console.log('│ Managed Target File                                    │ Status    │ Repl  │');
  console.log('├────────────────────────────────────────────────────────┼───────────┼───────┤');
  for (const r of results) {
    const p = r.path.padEnd(54, ' ');
    const s = r.status.padEnd(9, ' ');
    const c = String(r.count).padStart(5, ' ');
    console.log(`│ ${p} │ ${s} │ ${c} │`);
  }
  console.log('└────────────────────────────────────────────────────────┴───────────┴───────┘');

  // Claims outside the manifest (client mirrors, architecture intros, badges)
  // are found by discovery rather than listed, so a bump keeps them coherent
  // without anyone remembering to add the file.
  const discovered = rewriteStaleClaims(oldVersion, newVersion, { rootDir: ROOT_DIR });
  if (discovered.length > 0) {
    console.log(`\nRewrote ${discovered.length} discovered claim file(s): ${discovered.join(', ')}`);
  }
  const leftover = claimDrift(newVersion, { rootDir: ROOT_DIR });
  if (leftover.length > 0) {
    console.error('\nClaims still disagree after the bump:');
    for (const claim of leftover) {
      console.error(`  ✗ ${claim.path}:${claim.line} [${claim.label}] claims ${claim.version}`);
    }
    process.exit(1);
  }

  // The PDF trailer ID is derived from docs/MANUAL.md, so a bumped manual
  // without a rebuild fails tests/test_manual_book.js on every platform.
  const { spawnSync } = require('child_process');
  const rebuild = spawnSync(process.execPath, [path.join(ROOT_DIR, 'scripts', 'build_manual_pdf.ts')], { stdio: 'inherit' });
  if (rebuild.status !== 0) {
    console.error(`\n✗ docs/MANUAL.pdf rebuild failed (exit ${rebuild.status}). Run: node scripts/build_manual_pdf.ts`);
    process.exit(1);
  }

  const benchTasks: Array<[string, string[]]> = [
    ['scripts/bench_goals.ts', ['--run']],
    ['scripts/generate_benchmark.ts', []]
  ];
  for (const [benchScript, args] of benchTasks) {
    const benchRes = spawnSync(process.execPath, [path.join(ROOT_DIR, benchScript), ...args], { cwd: ROOT_DIR, stdio: 'inherit' });
    if (benchRes.status !== 0) {
      console.error(`\n✗ Benchmark refresh failed: ${benchScript} (exit ${benchRes.status})`);
      process.exit(1);
    }
  }

  // Regenerate built runtime + version-bearing assets and update
  // scripts/lib/rendered_assets_manifest.json unless --skip-assets is passed.
  if (!process.argv.includes('--skip-assets')) {
    for (const buildScript of ['build:ts', 'build:web']) {
      console.log(`\n▶ Running pnpm ${buildScript} before regenerating assets...`);
      const buildRes = spawnSync('pnpm', [buildScript], { cwd: ROOT_DIR, stdio: 'inherit', shell: process.platform === 'win32' });
      if (buildRes.status !== 0) {
        console.error(`\n✗ Build step failed before asset regeneration: pnpm ${buildScript} (exit ${buildRes.status})`);
        process.exit(1);
      }
    }

    const generators: Array<[string, string[]]> = [
      ['scripts/generate_drawio_flow_webp.ts', []],
      ['scripts/generate_tokubetsu_flow_webp.ts', []],
      ['scripts/generate_all_command_screenshots.ts', []],
      ['scripts/generate_real_demo_gifs.ts', []],
      ['scripts/generate_skill_embed_demo.ts', []],
      ['scripts/generate_web_demo_gif.ts', ['--isolated']]
    ];
    for (const [generator, args] of generators) {
      console.log(`\n▶ Regenerating assets via ${generator}...`);
      const genRes = spawnSync(process.execPath, [path.join(ROOT_DIR, generator), ...args], { cwd: ROOT_DIR, stdio: 'inherit' });
      if (genRes.status !== 0) {
        console.error(`\n✗ Asset regeneration failed: ${generator} (exit ${genRes.status})`);
        process.exit(1);
      }
    }
  }

  console.log(`\n✨ Successfully bumped all ${manifest.length} files to v${newVersion}.`);
  console.log('ℹ Next required step before release: run `node scripts/check_upstream_skills.ts --fetch`, review upstream skill updates safely, update `scripts/upstream_skills_manifest.json` (`reviewed_for_version`), and run `pnpm sync:skills`.');
  console.log(`ℹ Required compliance report: generate \`docs/SecurityCompliance/security_compliance_report_${newVersion}_YYYY-MM-DD.md\`, index it in \`docs/README.md\`, verify \`NO_PATTERN_FLAGS\` via \`docs_ai_detector\`, and pass \`node scripts/bump_version.ts --check\`.`);
}

function main() {
  const arg = process.argv[2];
  if (!arg || arg === '--help' || arg === '-h') {
    console.log('Usage:');
    console.log('  node scripts/bump_version.ts <newVersion>   # Bump version');
    console.log('  node scripts/bump_version.ts --check        # Verify consistency');
    process.exit(0);
  }

  if (arg === '--check') {
    runCheck();
  } else {
    runBump(arg);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  getManagedFileList,
  verifySecurityComplianceReport,
  runCheck,
  runBump,
  ROOT_DIR
};
