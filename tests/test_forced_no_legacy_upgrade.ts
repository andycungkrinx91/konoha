'use strict';

/**
 * Verifies v2.2.26 forced no-legacy install/upgrade behavior and dynamic
 * version resolution without legacy fallback strings.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function testInitForcedNoLegacyInstall() {
  const initSrc = readRepoFile('bin/commands/init.ts');
  assert.ok(
    !/function\s+refreshExistingInstallation\b/.test(initSrc),
    'bin/commands/init.ts must not retain legacy refreshExistingInstallation()'
  );
  assert.ok(
    !/function\s+cleanStaleFilesIfForced\b/.test(initSrc),
    'bin/commands/init.ts must use unconditional cleanStaleRuntimeFiles() instead of cleanStaleFilesIfForced()'
  );
  assert.ok(
    initSrc.includes('cleanStaleRuntimeFiles();') && initSrc.includes('installFileTools(true);'),
    'bin/commands/init.ts must unconditionally run cleanStaleRuntimeFiles() and installFileTools(true)'
  );
  assert.ok(
    !/pkgSkillsDir[\s\S]{0,160}\.agents['"],\s*['"]skills['"]/.test(initSrc),
    'bin/commands/init.ts must not fall back to HOME/.agents/skills for packaged template skills'
  );
  const handleMatch = initSrc.match(/async function handleExistingInstallation\([\s\S]*?\n\}/);
  assert.ok(handleMatch, 'handleExistingInstallation must exist in bin/commands/init.ts');
  assert.ok(
    !/return\s+true\s*;/.test(handleMatch[0]) && /return\s+false\s*;/.test(handleMatch[0]),
    'handleExistingInstallation must always proceed with full replacement (never return true)'
  );
}

function testUpgradeForcedSyncAndPmFlags() {
  const upgradeSrc = readRepoFile('bin/commands/upgrade.ts');
  const verifySrc = readRepoFile('bin/lib/upgrade_verify.ts');

  assert.ok(
    upgradeSrc.includes("['add', '--global', '--force', pkgTarget]"),
    'pnpm global upgrade must pass --force'
  );
  assert.ok(
    upgradeSrc.includes("['install', '--global', '--force', '--prefer-online', '--no-cache', pkgTarget]"),
    'npm global upgrade must pass --force --prefer-online --no-cache'
  );
  assert.ok(
    upgradeSrc.includes("['global', 'add', pkgTarget, '--force']"),
    'yarn global upgrade must pass --force'
  );
  assert.ok(
    upgradeSrc.includes("await cmdInit(['--yes', '--force'],") &&
    upgradeSrc.includes('await runForcedRuntimeSync(globalPkgRoot, purgePackageCaches);'),
    'runInitOrSyncStep must force full init or runForcedRuntimeSync()'
  );
  assert.ok(
    verifySrc.includes('purgePackageCaches({ silent: true })') &&
    verifySrc.includes('cleanKonohaRuntimeDir({ silent: true, vacuumDatabase: true })') &&
    verifySrc.includes('installFileTools(true)') &&
    verifySrc.includes("installCliRuntime({ sourceRoot: globalPkgRoot })") &&
    verifySrc.includes("runMigration({ requireSkill: ['genin-skill'] })") &&
    verifySrc.includes('syncTemplateSkills()'),
    'runForcedRuntimeSync() in upgrade_verify.ts must execute cache purge, runtime clean, file-tools install, CLI sync, DB migration, and template skill sync'
  );
}

function testRuntimeLifecycleForcedRefresh() {
  const lifecycleSrc = readRepoFile('bin/lib/runtime_lifecycle.ts');
  const setupMatch = lifecycleSrc.match(/async function ensureAutoSetup\([\s\S]*?\n\}\s*\n/);
  assert.ok(setupMatch, 'ensureAutoSetup() must exist in bin/lib/runtime_lifecycle.ts');
  assert.ok(
    setupMatch[0].includes('versionChanged || _forceRefresh.force') &&
    setupMatch[0].includes('cleanKonohaRuntimeDir(') &&
    setupMatch[0].includes('installFileTools(true)') &&
    setupMatch[0].includes('syncTemplateSkills()') &&
    !setupMatch[0].includes("path.join(HOME, '.agents', 'skills')"),
    'ensureAutoSetup() must run forced runtime cleanup/sync without HOME/.agents/skills template fallback'
  );
}

function testDynamicVersionWithoutLegacyFallbacks() {
  const pkgVersion = JSON.parse(readRepoFile('package.json')).version;
  const formatMod = require(path.join(ROOT, 'dist', 'bin', 'lib', 'format.js'));
  assert.equal(formatMod.getCliVersion(), pkgVersion, 'getCliVersion() must return package.json version');

  const versionFiles = [
    'bin/commands/version.ts',
    'bin/lib/format.ts',
    'apps/mcp-server/src/file_tools_mcp.ts',
    'src/file_tools_mcp.ts',
    'src/mcp/protocol.ts',
    'src/web/controllers/csrf_health.ts'
  ];
  for (const rel of versionFiles) {
    const content = readRepoFile(rel);
    for (const staleVer of ['2.0.0', '2.2.22', '2.2.23', '0.0.0']) {
      assert.ok(
        !content.includes(`'${staleVer}'`) && !content.includes(`"${staleVer}"`),
        `${rel} must not hardcode legacy fallback version ${staleVer}`
      );
    }
  }
}

testInitForcedNoLegacyInstall();
testUpgradeForcedSyncAndPmFlags();
testRuntimeLifecycleForcedRefresh();
testDynamicVersionWithoutLegacyFallbacks();
console.log('[PASS] test_forced_no_legacy_upgrade (4 checks passed)');
