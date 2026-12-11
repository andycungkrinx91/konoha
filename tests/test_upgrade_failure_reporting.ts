#!/usr/bin/env node
'use strict';

/**
 * tests/test_upgrade_failure_reporting.js
 *
 * `konoha upgrade` used to discard the install result and fall back to the
 * requested version, so a total failure still printed "successfully upgraded".
 * These assertions pin the failure path: unverified versions are never invented,
 * and the install result is checked before the post-upgrade lifecycle runs.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFakeCli } = require('./helpers/fake_cli.ts');

const ROOT = path.resolve(__dirname, '..');
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_upgrade_'));
process.env.HOME = tempHome;
process.env.USERPROFILE = tempHome;
process.env.KONOHA_DB_PATH = path.join(tempHome, 'test.db');

const upgrade = require('../dist/bin/commands/upgrade.js');

let failures = 0;
function check(label, fn) {
  try {
    fn();
    console.log(`  PASS ${label}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${label}: ${(err instanceof Error ? err.message : String(err))}`);
  }
}

check('readInstalledVersion never returns the requested target', () => {
  const bogusRoot = path.join(tempHome, 'no-such-root');
  const result = upgrade.readInstalledVersion(bogusRoot);
  assert.strictEqual(result.source, 'unverified', `source was ${result.source}`);
  assert.strictEqual(result.version, null, `invented version ${result.version}`);
  assert.ok(result.error, 'error detail missing');
});

check('semver helpers still exported and correct', () => {
  assert.strictEqual(typeof upgrade.parseSemver, 'function');
  assert.strictEqual(typeof upgrade.semverCompare, 'function');
  assert.ok(upgrade.semverCompare('2.2.19', '2.2.18') > 0);
  assert.ok(upgrade.semverCompare('2.2.19', '2.2.19') === 0);
});

check('locateGlobalPackageRoot is exported', () => {
  assert.strictEqual(typeof upgrade.locateGlobalPackageRoot, 'function');
});

check('runtime mirror is never accepted as upgrade proof', () => {
  // Behavioral: seed ONLY the runtime mirror (~/.konoha/bin/cli.js), which the
  // post-upgrade sync refreshes even when the npm package replacement failed.
  // Verification must report unverified rather than resolve the repo's own CLI.
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_mirror_proof_'));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, KONOHA_DB_PATH: process.env.KONOHA_DB_PATH };
  try {
    process.env.HOME = tmpHome;
    process.env.USERPROFILE = tmpHome;
    process.env.KONOHA_DB_PATH = path.join(tmpHome, 'test.db');
    const { SKILLS_DB_DIR } = require(path.join(ROOT, 'dist', 'bin', 'lib', 'paths'));
    fs.mkdirSync(path.join(SKILLS_DB_DIR, 'dist', 'bin'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'dist', 'bin', 'cli.js'), path.join(SKILLS_DB_DIR, 'dist', 'bin', 'cli.js'));

    const result = upgrade.readInstalledVersion(null);
    assert.strictEqual(result.version, null, `mirror was accepted as proof: ${result.version}`);
    assert.strictEqual(result.source, 'unverified');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

const readUpgradeSource = () => [
  path.join(ROOT, 'bin', 'commands', 'upgrade.ts'),
  path.join(ROOT, 'bin', 'commands', 'upgrade_marker.ts')
].filter((p) => fs.existsSync(p)).map((p) => fs.readFileSync(p, 'utf8')).join('\n');

check('Windows root discovery does not append .cmd twice', () => {
  const src = readUpgradeSource();
  // PowerShell does not apply PATHEXT to a name that already has an extension.
  assert.strictEqual(
    /`\$\{cmd\}\.cmd root -g`/.test(src),
    false,
    'runRootCmd appends .cmd to an already-suffixed command'
  );
});

check('GitHub fallback install receives the Windows flag', () => {
  const src = readUpgradeSource();
  const call = src.match(/tryInstallCandidate\(pm, fallbackArgs, spawnOptions[^)]*\)/);
  assert.ok(call, 'fallback install call not found');
  assert.match(call![0], /isWin/, 'fallback omits isWin, so .cmd spawning fails on Windows');
});

check('a fresh confirmed attempt clears a stale marker', () => {
  const src = readUpgradeSource();
  const confirmIdx = src.indexOf('if (!doUpgrade)');
  const clearIdx = src.indexOf('clearUpgradePendingMarker()', confirmIdx);
  assert.ok(confirmIdx > -1, 'confirm branch not found');
  assert.ok(clearIdx > -1 && clearIdx - confirmIdx < 400, 'confirmed upgrade does not clear a stale marker');
});

check('install result is checked before the post-upgrade lifecycle', () => {
  const src = readUpgradeSource();
  const match = src.match(/const pkgInstall = executePackageInstall\([^)]*\);\s*if \(!pkgInstall\.ok\) \{([\s\S]*?)\n {2}\}/);
  assert.ok(match, 'no `if (!pkgInstall.ok)` guard found around the install call');
  assert.match(match![1], /process\.exit\(1\)/, 'guard does not abort the upgrade');
  assert.match(match![1], /Upgrade aborted/, 'guard lacks an actionable message');
});

check('upgrade-pending marker is written before install on Windows only', () => {
  const src = readUpgradeSource();
  const markerIdx = src.indexOf('if (isWin) writeUpgradePendingMarker(cleanTarget);');
  const installIdx = src.indexOf('const pkgInstall = executePackageInstall');
  assert.ok(markerIdx > -1, 'marker write missing');
  assert.ok(markerIdx < installIdx, 'marker must be written before the install');
});

check('marker write is atomic (temp file + rename)', () => {
  // A truncated marker would read back as no-upgrade-in-flight and lose the
  // recovery signal, so the writer must swap a completely-written file into place.
  const src = readUpgradeSource();
  const writer = src.match(/function writeUpgradePendingMarker[\s\S]*?\n}/);
  assert.ok(writer, 'marker writer not found');
  assert.match(writer![0], /renameSync/, 'marker is written in place, not swapped');
});

check('marker helpers round-trip and clear', () => {
  const upgradeModulePath = path.join(ROOT, 'dist', 'bin', 'commands', 'upgrade.js');
  const fresh = require(upgradeModulePath);
  const markerPath = path.join(tempHome, '.konoha', '.upgrade_pending.json');
  fs.mkdirSync(path.dirname(markerPath), { recursive: true });
  fs.writeFileSync(markerPath, JSON.stringify({ target: '2.2.19' }));
  const read = fresh.readUpgradePendingMarker();
  assert.strictEqual(read.target, '2.2.19');
  fresh.clearUpgradePendingMarker();
  assert.strictEqual(fs.existsSync(markerPath), false);
  assert.strictEqual(fresh.readUpgradePendingMarker(), null);
});

check('clean install failure clears the marker; verification failure keeps it', () => {
  // A reported package-manager failure leaves the old install intact, so the
  // marker must go. A verification failure may mean a partially replaced
  // runtime, so the recovery warning is retained for the next CLI start.
  const src = readUpgradeSource();
  const installFail = src.match(/if \(!pkgInstall\.ok\) \{([\s\S]*?)process\.exit\(1\)/);
  assert.ok(installFail, 'install failure block not found');
  assert.match(installFail![1], /clearUpgradePendingMarker\(\)/, 'install failure leaves marker behind');
  const verifyFail = src.match(/if \(installed\.source === 'unverified'[\s\S]*?process\.exit\(1\)/);
  assert.ok(verifyFail, 'verification failure block not found');
  assert.strictEqual(
    /clearUpgradePendingMarker\(\)/.test(verifyFail![0]),
    false,
    'verification failure must retain the marker'
  );
});

check('a root-owned global prefix is reported as a permission failure', () => {
  // npm on a system prefix retires /usr/lib/node_modules/<pkg> and then fails
  // renaming /usr/bin/konoha with EACCES. Generic "no package manager could
  // install" text sends the user hunting for a registry problem, so the failure
  // must carry the permission flag and name sudo / a user prefix as recovery.
  const mod = require('../dist/bin/commands/upgrade.js');
  assert.strictEqual(typeof mod.executePackageInstall, 'function');
  const pbar = { stopPulse() {}, logStep() {} };
  const result = mod.executePackageInstall(
    [{
      name: 'npm',
      cmd: process.execPath,
      args: ['-e', "console.error(\"npm error code EACCES\nnpm error Error: EACCES: permission denied, rename '/usr/bin/konoha' -> '/usr/bin/.konoha-qVbEiRw5'\"); process.exit(1)"]
    }],
    'konoha-mcp@9.9.9.tgz',
    'v9.9.9',
    false,
    pbar
  );
  assert.strictEqual(result.ok, false, 'install reported success');
  assert.strictEqual(result.permissionDenied, true, 'EACCES was not detected');

  const src = readUpgradeSource();
  const block = src.match(/if \(pkgInstall\.permissionDenied\) \{([\s\S]*?)\n {4}\}/);
  assert.ok(block, 'no permission-specific remediation block');
  assert.match(block![1], /sudo npm install -g/, 'recovery omits the sudo install');
  assert.match(block![1], /npm config set prefix/, 'recovery omits the user-owned prefix');
});

check('vector_search tolerates partially initialized config_access during circular require', () => {
  const Module = require('module');
  const configAccessPath = require.resolve('../packages/kernel/dist/config_access.js');
  const vectorSearchPath = require.resolve('../packages/kernel/dist/vector_search.js');
  const prevConfigAccess = require.cache[configAccessPath];
  const prevVectorSearch = require.cache[vectorSearchPath];
  try {
    const stub = new Module(configAccessPath);
    stub.exports = {};
    require.cache[configAccessPath] = stub;
    delete require.cache[vectorSearchPath];
    const vs = require(vectorSearchPath);
    assert.strictEqual(typeof vs.findSkillSemantic, 'function');
  } finally {
    if (prevConfigAccess) require.cache[configAccessPath] = prevConfigAccess;
    else delete require.cache[configAccessPath];
    if (prevVectorSearch) require.cache[vectorSearchPath] = prevVectorSearch;
    else delete require.cache[vectorSearchPath];
  }
});

check('marker helpers tolerate BOM, missing dir, non-object JSON, KONOHA_HOME, and Windows locks', () => {
  const { spawnSync } = require('child_process');
  const mod = require('../dist/bin/commands/upgrade.js');
  const markerMod = require('../dist/bin/commands/upgrade_marker.js');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_marker_edge_'));
  const savedEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    KONOHA_HOME: process.env.KONOHA_HOME,
    KONOHA_SKILLS_DB_DIR: process.env.KONOHA_SKILLS_DB_DIR
  };
  try {
    const customKonohaHome = path.join(sandbox, 'custom-konoha-home');
    process.env.KONOHA_HOME = customKonohaHome;
    delete process.env.KONOHA_SKILLS_DB_DIR;

    // Missing parent dir is created cleanly when writing marker.
    mod.writeUpgradePendingMarker('2.2.28');
    const customMarker = path.join(customKonohaHome, '.upgrade_pending.json');
    assert.strictEqual(fs.existsSync(customMarker), true, 'writeUpgradePendingMarker must create missing parent dir under KONOHA_HOME');

    // BOM-prefixed valid object parses cleanly.
    fs.writeFileSync(customMarker, `\uFEFF${JSON.stringify({ target: '2.2.28' })}`, 'utf8');
    assert.strictEqual(mod.readUpgradePendingMarker()?.target, '2.2.28');

    // Empty and non-object JSON values return null instead of propagating primitives/arrays/null.
    for (const rawBody of ['', '   ', '\uFEFF', 'null', '123', '"str"', '[1,2]', '{corrupt']) {
      fs.writeFileSync(customMarker, rawBody, 'utf8');
      assert.strictEqual(mod.readUpgradePendingMarker(), null, `expected null for marker body ${JSON.stringify(rawBody)}`);
    }

    // Transient Windows EBUSY/EPERM locks retry and recover cleanly on write and clear.
    let renameCalls = 0;
    let chmodWriteCalls = 0;
    markerMod.writeUpgradePendingMarker('2.2.29', {
      platform: 'win32',
      sleepFn: () => {},
      renameSync: (src: string, dest: string) => {
        renameCalls++;
        if (renameCalls < 3) {
          const e = Object.assign(new Error('EBUSY: resource busy'), { code: renameCalls === 1 ? 'EBUSY' : 'EPERM' });
          throw e;
        }
        fs.renameSync(src, dest);
      },
      chmodSync: (p: string, mode: number) => {
        chmodWriteCalls++;
        fs.chmodSync(p, mode);
      }
    });
    assert.strictEqual(renameCalls, 3, 'writeUpgradePendingMarker must retry transient Windows locks');
    assert.strictEqual(chmodWriteCalls >= 1, true, 'writeUpgradePendingMarker must clear read-only attribute on EPERM');
    assert.strictEqual(mod.readUpgradePendingMarker()?.target, '2.2.29');

    // Exhausted Windows lock cleans up sibling .tmp without crashing.
    markerMod.writeUpgradePendingMarker('2.2.30', {
      platform: 'win32',
      sleepFn: () => {},
      renameSync: () => { throw Object.assign(new Error('EBUSY persistent'), { code: 'EBUSY' }); },
      chmodSync: () => {}
    });
    assert.strictEqual(fs.existsSync(`${customMarker}.tmp`), false, 'failed marker write must remove orphan .tmp');

    let rmCalls = 0;
    let chmodClearCalls = 0;
    markerMod.clearUpgradePendingMarker({
      platform: 'win32',
      rmSync: (p: string, opts: { force?: boolean }) => {
        rmCalls++;
        if (rmCalls === 1) throw Object.assign(new Error('EPERM locked'), { code: 'EPERM' });
        fs.rmSync(p, opts);
      },
      chmodSync: (p: string, mode: number) => {
        chmodClearCalls++;
        fs.chmodSync(p, mode);
      }
    });
    assert.strictEqual(rmCalls, 2);
    assert.strictEqual(chmodClearCalls, 1);
    assert.strictEqual(fs.existsSync(customMarker), false);

    // warnInterruptedUpgrade must never crash when kernel fails to load and must warn for BOM/null/array/corrupt/EBUSY.
    const cliEntry = path.join(ROOT, 'dist', 'bin', 'cli.js');
    const unitScript = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const path = require('node:path');
      const Module = require('node:module');
      const cli = require(${JSON.stringify(cliEntry)});
      const markerPath = path.join(${JSON.stringify(customKonohaHome)}, '.upgrade_pending.json');
      const origLoad = Module._load;
      const origReadFileSync = fs.readFileSync;
      const stderrLines = [];
      const origStderrWrite = process.stderr.write.bind(process.stderr);
      process.stderr.write = (chunk) => { stderrLines.push(String(chunk)); return true; };

      // Break @konoha/kernel after CLI loads to simulate partially upgraded global node_modules.
      Module._load = function (request, parent, isMain) {
        if (request === '@konoha/kernel') throw new Error("Cannot find module '@konoha/kernel'");
        return origLoad.call(this, request, parent, isMain);
      };

      const payloads = [
        { name: 'BOM valid', body: '\\uFEFF{"target":"2.2.28"}', expect: /Upgrade to 2\\.2\\.28 was interrupted/ },
        { name: 'JSON null', body: 'null', expect: /Upgrade was interrupted.*konoha upgrade --yes/ },
        { name: 'JSON array', body: '[]', expect: /Upgrade was interrupted.*konoha upgrade --yes/ },
        { name: 'corrupt JSON', body: '{bad-json', expect: /Upgrade was interrupted.*konoha upgrade --yes/ },
        { name: 'empty BOM', body: '\\uFEFF  ', expect: /Upgrade was interrupted.*konoha upgrade --yes/ }
      ];
      for (const p of payloads) {
        stderrLines.length = 0;
        fs.writeFileSync(markerPath, p.body, 'utf8');
        cli.warnInterruptedUpgrade();
        const combined = stderrLines.join('');
        assert.match(combined, p.expect, 'missing expected warning for ' + p.name + ': ' + combined);
      }

      // Locked marker (EBUSY) must also emit advisory stderr warning and never throw.
      stderrLines.length = 0;
      fs.readFileSync = function (file, ...rest) {
        if (path.resolve(String(file)) === path.resolve(markerPath)) {
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return origReadFileSync.call(this, file, ...rest);
      };
      cli.warnInterruptedUpgrade();
      fs.readFileSync = origReadFileSync;
      process.stderr.write = origStderrWrite;
      assert.match(stderrLines.join(''), /Upgrade was interrupted.*unable to read.*konoha upgrade --yes/);
    `;
    const unitRes = spawnSync(process.execPath, ['-e', unitScript], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, KONOHA_HOME: customKonohaHome, KONOHA_SKILLS_DB_DIR: '' }
    });
    assert.strictEqual(unitRes.status, 0, `warnInterruptedUpgrade probe failed:\n${unitRes.stderr}\n${unitRes.stdout}`);

    // Real CLI subprocesses (--help and upgrade --help) must succeed cleanly with malformed/BOM marker under KONOHA_HOME.
    for (const [markerBody, expectedRe] of [
      ['\uFEFF{"target":"2.2.28"}', /Upgrade to 2\.2\.28 was interrupted/],
      ['null', /Upgrade was interrupted.*konoha upgrade --yes/],
      ['{broken', /Upgrade was interrupted.*konoha upgrade --yes/]
    ] as Array<[string, RegExp]>) {
      fs.writeFileSync(customMarker, markerBody, 'utf8');
      for (const cliArgs of [['--help'], ['upgrade', '--help']]) {
        const res = spawnSync(process.execPath, [cliEntry, ...cliArgs], {
          cwd: ROOT,
          encoding: 'utf8',
          timeout: 30000,
          env: { ...process.env, HOME: sandbox, USERPROFILE: sandbox, KONOHA_HOME: customKonohaHome, KONOHA_SKILLS_DB_DIR: '' }
        });
        assert.strictEqual(res.status, 0, `CLI ${cliArgs.join(' ')} crashed with marker ${markerBody}:\n${res.stderr}`);
        assert.match(res.stderr, expectedRe);
      }
    }
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

check('executePackageInstall extracts stdout when stderr is whitespace, preserves multi-line ERR!/ETARGET, preserves per-candidate & github fallback errors, and avoids misleading runtime sync log', () => {
  const mod = require('../dist/bin/commands/upgrade.js');
  const { extractPackageManagerError } = require('../dist/bin/lib/upgrade_pm_error.js');
  const makeBar = () => {
    const steps: string[] = [];
    return { steps, stopPulse() {}, logStep(m: string) { steps.push(m); } };
  };

  // Unit check: empty Buffer stderr (truthy in JS!) or whitespace-only stderr must not mask stdout errors.
  assert.strictEqual(
    extractPackageManagerError({ status: 1, stderr: Buffer.alloc(0), stdout: Buffer.from('error Received 404 on stdout\ninfo Visit https://yarnpkg.com/\n') }),
    'error Received 404 on stdout'
  );
  assert.strictEqual(
    extractPackageManagerError({ status: 1, stderr: '\n   \n', stdout: 'error stdout error detail\n' }),
    'error stdout error detail'
  );

  // Whitespace-only stderr + stdout error extraction through executePackageInstall.
  const wsBar = makeBar();
  const wsRes = mod.executePackageInstall(
    [{
      name: 'yarn',
      cmd: process.execPath,
      args: ['-e', "process.stderr.write('\\n   \\n'); process.stdout.write('error Package konoha-mcp@2.2.28 failed on stdout\\ninfo Visit https://yarnpkg.com/en/docs/cli/global\\n'); process.exit(1)"]
    }],
    'konoha-mcp@9.9.9.tgz',
    'v9.9.9',
    false,
    wsBar
  );
  assert.strictEqual(wsRes.ok, false);
  assert.ok(wsRes.error && wsRes.error.includes('error Package konoha-mcp@2.2.28 failed on stdout'), `expected stdout error, got: ${wsRes.error}`);
  assert.strictEqual(/exit status 1/.test(wsRes.error), false, `generic exit status 1 masked stdout: ${wsRes.error}`);

  // Multi-line npm error extraction drops trailing log-path line and retains ERR!/ETARGET context.
  const multiBar = makeBar();
  const multiRes = mod.executePackageInstall(
    [{
      name: 'npm',
      cmd: process.execPath,
      args: ['-e', "console.error('npm warn using --force Recommended protections disabled.\\nnpm error code ETARGET\\nnpm error notarget No matching version found for konoha-mcp@2.2.28.\\nnpm error A complete log of this run can be found in: /tmp/npm-debug.log'); process.exit(1)"]
    }],
    'konoha-mcp@9.9.9.tgz',
    'v9.9.9',
    false,
    multiBar
  );
  assert.strictEqual(multiRes.ok, false);
  assert.ok(multiRes.error && multiRes.error.includes('npm error code ETARGET'), `missing ETARGET code: ${multiRes.error}`);
  assert.ok(multiRes.error.includes('No matching version found for konoha-mcp@2.2.28'), `missing ETARGET detail: ${multiRes.error}`);
  assert.strictEqual(multiRes.error.includes('/tmp/npm-debug.log'), false, `log path trailer leaked into summary: ${multiRes.error}`);

  // Per-candidate error preservation (silent last candidate does not erase earlier E404) + GitHub fallback capture + no misleading sync log.
  const comboBar = makeBar();
  const ghProbe = "const t = process.argv[1]; if (t === 'konoha-mcp@9.9.9') { console.error('npm error code E404\\nnpm error 404 Not Found - konoha-mcp@9.9.9'); } else { console.error('npm error code EOF\\nnpm error path tokenizer.json'); } process.exit(1);";
  const comboRes = mod.executePackageInstall(
    [
      { name: 'npm', cmd: process.execPath, args: ['-e', ghProbe, 'konoha-mcp@9.9.9'] },
      { name: 'yarn', cmd: process.execPath, args: ['-e', "process.stderr.write('\\n'); process.exit(1);", 'konoha-mcp@9.9.9'] }
    ],
    'konoha-mcp@9.9.9',
    'v9.9.9',
    false,
    comboBar
  );
  assert.strictEqual(comboRes.ok, false);
  assert.ok(comboRes.error && comboRes.error.includes('npm: npm error code E404'), `npm candidate error lost: ${comboRes.error}`);
  assert.ok(comboRes.error.includes('yarn: exit status 1'), `yarn candidate error missing: ${comboRes.error}`);
  assert.ok(comboRes.error.includes('npm (github fallback): npm error code EOF'), `github fallback error lost: ${comboRes.error}`);
  assert.strictEqual(
    comboBar.steps.some((s) => /synchronizing local runtime files/i.test(s)),
    false,
    `failed install must not log misleading runtime sync message: ${JSON.stringify(comboBar.steps)}`
  );
});

check('upgrade_pm isolates neutral cwd, sanitizes env, detects owning PM, and builds registry tarball URL', () => {
  const pmMod = require('../dist/bin/lib/upgrade_pm.js');
  const upgradeMod = require('../dist/bin/commands/upgrade.js');
  assert.strictEqual(fs.realpathSync(pmMod.resolveNeutralPmCwd()), fs.realpathSync(os.tmpdir()));

  const env = pmMod.buildPmSpawnEnv(
    {
      ...process.env,
      INIT_CWD: ROOT,
      npm_config_local_prefix: ROOT,
      npm_lifecycle_event: 'postinstall',
      npm_config_min_release_age: '7',
      npm_config_minimum_release_age: '1440'
    },
    path.join(tempHome, 'pnpm-bin')
  );
  assert.strictEqual(env.INIT_CWD, undefined);
  assert.strictEqual(env.npm_config_local_prefix, undefined);
  assert.strictEqual(env.npm_lifecycle_event, undefined);
  assert.strictEqual(env.COREPACK_ENABLE_DOWNLOAD_PROMPT, '0');
  assert.strictEqual(env.npm_config_min_release_age, '0');
  assert.strictEqual(env.npm_config_minimum_release_age, '0');
  assert.ok(String(env.PATH || '').startsWith(path.join(tempHome, 'pnpm-bin')));
  assert.strictEqual(env.PNPM_HOME, path.join(tempHome, 'pnpm-bin'));

  const wrappedErr = 'Error: ERR_PNPM_GLOBAL_BIN_DIR_NOT_IN_PATH\n  × The configured global bin directory "/home/u/.local/share/\n  │ pnpm/bin" is not in PATH';
  assert.strictEqual(pmMod.parsePnpmGlobalBinDirFromError(wrappedErr), '/home/u/.local/share/pnpm/bin');
  assert.strictEqual(
    pmMod.parsePnpmGlobalBinDirFromError('The configured global bin directory "./relative/pnpm" is not in PATH'),
    null,
    'relative bin directories must be rejected from PATH injection'
  );
  assert.strictEqual(
    pmMod.parsePnpmGlobalBinDirFromError('The configured global bin directory "/home/u/%TEMP%/bin" is not in PATH'),
    null,
    'percent-encoded windows env expansion must be rejected'
  );

  const winCaseEnv = pmMod.buildPmSpawnEnv(
    { Path: 'C:\\Windows\\System32' },
    path.join(tempHome, 'pnpm-win-bin')
  );
  assert.ok(String(winCaseEnv.PATH || '').startsWith(path.join(tempHome, 'pnpm-win-bin')));
  assert.strictEqual(winCaseEnv.Path, winCaseEnv.PATH, 'Windows Path key must stay synced with PATH');

  const rejectedRelEnv = pmMod.buildPmSpawnEnv({ PATH: '/usr/bin' }, 'relative/bin');
  assert.strictEqual(rejectedRelEnv.PNPM_HOME, undefined, 'relative extraPathDir must not set PNPM_HOME');

  assert.strictEqual(
    pmMod.buildRegistryTarballUrl('konoha-mcp@2.2.29'),
    'https://registry.npmjs.org/konoha-mcp/-/konoha-mcp-2.2.29.tgz'
  );
  assert.strictEqual(pmMod.buildRegistryTarballUrl('konoha-mcp@2.2.29.tgz'), null);
  assert.strictEqual(pmMod.buildRegistryTarballUrl('konoha-mcp@2.2.29.TGZ'), null);

  const registryMod = require('../dist/bin/lib/upgrade_registry.js');
  const cacheFile = path.join(tempHome, 'bad-version-cache.json');
  fs.writeFileSync(cacheFile, JSON.stringify({ version: 'v2.2.29; rm -rf /', timestamp: Date.now() }), 'utf8');
  assert.strictEqual(registryMod.readCachedVersion(cacheFile), null, 'malformed cached version must be rejected');

  assert.strictEqual(
    pmMod.detectOwningPackageManager({ scriptPath: '/home/u/.konoha/dist/bin/cli.js', globalPkgRoot: '/usr/local/lib/node_modules/konoha-mcp' }),
    'npm'
  );
  assert.strictEqual(
    pmMod.detectOwningPackageManager({ scriptPath: '/home/u/.konoha/dist/bin/cli.js', globalPkgRoot: '/home/u/.local/share/pnpm/global/5/node_modules/konoha-mcp' }),
    'pnpm'
  );

  const pkgCandidates = upgradeMod.buildPackageManagerCandidates('konoha-mcp@2.2.29', process.platform === 'win32', '/usr/local/lib/node_modules/konoha-mcp');
  assert.ok(Array.isArray(pkgCandidates) && pkgCandidates.length > 0);
  if (pkgCandidates.some((c: { name?: string }) => c.name === 'npm')) {
    assert.strictEqual(pkgCandidates[0].name, 'npm', 'npm-installed package must try npm before pnpm');
  }
});

check('executePackageInstall runs PMs in neutral cwd, retries EALLOWSCRIPTS / invalid cache / PNPM_HOME / release-age, and falls back to registry tarball before github', () => {
  const mod = require('../dist/bin/commands/upgrade.js');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pm_retry_'));
  const makeBar = () => {
    const steps: string[] = [];
    return { steps, stopPulse() {}, logStep(m: string) { steps.push(m); } };
  };
  try {
    const isWin = process.platform === 'win32';
    const cwdFile = path.join(sandbox, 'observed-cwd.txt');
    const argsLog = path.join(sandbox, 'npm-args.log');
    const fakeNpm = writeFakeCli(sandbox, 'npm', {
      nodeScript: `
        const fs = require('fs');
        fs.writeFileSync(${JSON.stringify(cwdFile)}, process.cwd(), 'utf8');
        const args = process.argv.slice(2);
        fs.appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args) + '\\n', 'utf8');
        if (args.includes('--no-cache')) {
          console.error('npm error invalid config cache=false');
          process.exit(1);
        }
        if (!args.includes('--ignore-scripts')) {
          console.error('npm error code EALLOWSCRIPTS');
          process.exit(1);
        }
        process.exit(0);
      `
    });
    const npmBar = makeBar();
    const npmRes = mod.executePackageInstall(
      [{ name: 'npm', cmd: fakeNpm, args: ['install', '--global', '--force', '--prefer-online', '--no-cache', 'konoha-mcp@2.2.29'] }],
      'konoha-mcp@2.2.29',
      'v2.2.29',
      isWin,
      npmBar
    );
    assert.strictEqual(npmRes.ok, true, `npm retry failed: ${npmRes.error}`);
    assert.strictEqual(fs.realpathSync(fs.readFileSync(cwdFile, 'utf8').trim()), fs.realpathSync(os.tmpdir()));

    const pnpmBinDir = path.join(sandbox, 'pnpm-bin-dir');
    fs.mkdirSync(pnpmBinDir, { recursive: true });
    const fakePnpm = writeFakeCli(sandbox, 'pnpm', {
      nodeScript: `
        const args = process.argv.slice(2);
        const pathParts = String(process.env.PATH || process.env.Path || '').split(require('path').delimiter);
        const expectedDir = ${JSON.stringify(pnpmBinDir)};
        const hasDir = process.platform === 'win32'
          ? pathParts.some((p) => p.toLowerCase() === expectedDir.toLowerCase())
          : pathParts.includes(expectedDir);
        if (!hasDir) {
          console.log('Error: ERR_PNPM_GLOBAL_BIN_DIR_NOT_IN_PATH\\nThe configured global bin directory "' + expectedDir + '" is not in PATH');
          process.exit(1);
        }
        if (!args.includes('--config.minimum-release-age=0')) {
          console.log('Error: ERR_PNPM_NO_MATURE_MATCHING_VERSION');
          process.exit(1);
        }
        process.exit(0);
      `
    });
    const pnpmBar = makeBar();
    const pnpmRes = mod.executePackageInstall(
      [{ name: 'pnpm', cmd: fakePnpm, args: ['add', '--global', '--force', 'konoha-mcp@2.2.29'] }],
      'konoha-mcp@2.2.29',
      'v2.2.29',
      isWin,
      pnpmBar
    );
    assert.strictEqual(pnpmRes.ok, true, `pnpm retry failed: ${pnpmRes.error}`);

    // When konoha-mcp@<ver> returns E404, registry tarball URL succeeds before github: fallback.
    const targetsLog = path.join(sandbox, 'fallback-targets.log');
    const fakeTarNpm = writeFakeCli(sandbox, 'npm-fallback', {
      nodeScript: `
        const fs = require('fs');
        const args = process.argv.slice(2);
        const target = args[args.length - 1];
        fs.appendFileSync(${JSON.stringify(targetsLog)}, target + '\\n', 'utf8');
        if (target === 'https://registry.npmjs.org/konoha-mcp/-/konoha-mcp-2.2.29.tgz') process.exit(0);
        console.error('npm error code E404');
        process.exit(1);
      `
    });
    const tgzBar = makeBar();
    const tgzRes = mod.executePackageInstall(
      [{ name: 'npm', cmd: fakeTarNpm, args: ['install', '--global', '--force', 'konoha-mcp@2.2.29'] }],
      'konoha-mcp@2.2.29',
      'v2.2.29',
      isWin,
      tgzBar
    );
    assert.strictEqual(tgzRes.ok, true, `tarball fallback failed: ${tgzRes.error}`);
    const seenTargets = fs.readFileSync(targetsLog, 'utf8').trim().split(/\r?\n/);
    assert.deepStrictEqual(seenTargets, [
      'konoha-mcp@2.2.29',
      'https://registry.npmjs.org/konoha-mcp/-/konoha-mcp-2.2.29.tgz'
    ]);

    const src = readUpgradeSource();
    assert.match(src, /Administrator terminal/, 'Windows permission recovery must omit POSIX-only sudo');
    assert.match(src, /%LOCALAPPDATA%\\\\npm/, 'Windows permission recovery must reference user-owned npm prefix');
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

check('cross-OS PM candidates and spawn env enforce 1800s fetch-timeout and single-stream concurrency', () => {
  const {
    buildResilientPmInstallArgs,
    buildPmSpawnEnv,
    buildInstallRetryAttempts,
    PM_FETCH_TIMEOUT_MS,
    PM_NETWORK_CONCURRENCY
  } = require('../dist/bin/lib/upgrade_pm.js');
  const { extractPackageManagerError } = require('../dist/bin/lib/upgrade_pm_error.js');

  assert.strictEqual(PM_FETCH_TIMEOUT_MS, 1800000);
  assert.strictEqual(PM_NETWORK_CONCURRENCY, 1);

  const pnpmArgs = buildResilientPmInstallArgs('pnpm', 'konoha-mcp@2.2.31');
  assert.ok(pnpmArgs.includes('--fetch-timeout=1800000'), 'pnpm args must include --fetch-timeout=1800000');
  assert.ok(pnpmArgs.includes('--network-concurrency=1'), 'pnpm args must include --network-concurrency=1');
  assert.strictEqual(pnpmArgs[pnpmArgs.length - 1], 'konoha-mcp@2.2.31');

  const npmArgs = buildResilientPmInstallArgs('npm', 'konoha-mcp@2.2.31');
  assert.ok(npmArgs.includes('--fetch-timeout=1800000'), 'npm args must include --fetch-timeout=1800000');
  assert.ok(npmArgs.includes('--maxsockets=1'), 'npm args must include --maxsockets=1');
  assert.strictEqual(npmArgs[npmArgs.length - 1], 'konoha-mcp@2.2.31');

  const yarnArgs = buildResilientPmInstallArgs('yarn', 'konoha-mcp@2.2.31');
  assert.ok(yarnArgs.includes('--network-timeout') && yarnArgs.includes('1800000'), 'yarn args must include --network-timeout 1800000');
  assert.ok(yarnArgs.includes('--network-concurrency') && yarnArgs.includes('1'), 'yarn args must include --network-concurrency 1');

  const env = buildPmSpawnEnv({ PATH: process.env.PATH || '' });
  assert.strictEqual(env.npm_config_fetch_timeout, '1800000');
  assert.strictEqual(env.npm_config_maxsockets, '1');
  assert.strictEqual(env.npm_config_network_concurrency, '1');

  const pnpmTimeoutOutput = '[23] The operation was aborted due to timeout\nTimeoutError: The operation was aborted due to timeout';
  const retries = buildInstallRetryAttempts(
    { name: 'pnpm', cmd: 'pnpm', args: ['add', '--global', '--force', 'konoha-mcp@2.2.31'] },
    ['add', '--global', '--force', 'konoha-mcp@2.2.31'],
    { success: false, rawOutput: pnpmTimeoutOutput, error: 'exit status 1' },
    { isWin: false, spawnEnv: env }
  );
  assert.strictEqual(retries.length, 1, 'pnpm timeout without resilient flags must schedule a retry');
  assert.ok(retries[0].args.includes('--fetch-timeout=1800000'));
  assert.ok(retries[0].args.includes('--network-concurrency=1'));

  const extracted = extractPackageManagerError({ status: 1, stderr: pnpmTimeoutOutput, stdout: '' });
  assert.match(extracted, /TimeoutError|aborted due to timeout/i, 'Timeout error must surface instead of generic exit status 1');
});

fs.rmSync(tempHome, { recursive: true, force: true });

console.log(failures === 0 ? '\nupgrade failure reporting: OK' : `\nupgrade failure reporting: ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
