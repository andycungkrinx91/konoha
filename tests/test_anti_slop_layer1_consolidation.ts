const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { rmSyncWithRetry } = require("./helpers/fs_cleanup.ts");
const { writeFakeCli } = require("./helpers/fake_cli.ts");
const {
  buildAislopEnv,
  executeAislopScan,
  executeAislopScanAsync,
  isAislopInstallIntact,
  isBrokenModuleCacheError,
  resolveAislopIndexEntry,
  resolveScanCommand
} = require("../dist/src/mcp/anti_slop");
const workflow = require("../dist/src/mcp/workflow");

test("Layer 1 anti-slop scanner gate fails closed on missing scanner, timeout, corrupt output, warnings, and breaker trip", async (t) => {
  assert.strictEqual(typeof executeAislopScan, "function", "executeAislopScan must be exported from anti_slop.js");

  // Missing scanner / command failure fails closed
  const failCmdRes = executeAislopScan(process.cwd(), {
    customCmd: "nonexistent_scanner_binary_xyz",
    targetFiles: ["index.js"]
  });
  assert.strictEqual(failCmdRes.ok, false, "missing scanner must fail closed (ok: false)");
  assert.strictEqual(failCmdRes.pass, false, "missing scanner must fail closed (pass: false)");
  assert.ok(failCmdRes.error || failCmdRes.findings.length > 0, "must report failure details");

  // Corrupt / invalid output fails closed
  const corruptRes = executeAislopScan(process.cwd(), {
    mockOutput: "Not JSON output at all!",
    mockStatus: 0,
    targetFiles: ["index.js"]
  });
  assert.strictEqual(corruptRes.ok, false, "corrupt output must fail closed");
  assert.strictEqual(corruptRes.pass, false, "corrupt output must fail closed");

  // Warnings count as failures
  const warningRes = executeAislopScan(process.cwd(), {
    mockOutput: JSON.stringify({
      score: 95,
      findings: [{ rule: "comment_slop", severity: "warning", message: "suspicious comment" }]
    }),
    mockStatus: 0,
    targetFiles: ["index.js"]
  });
  assert.strictEqual(warningRes.ok, false, "warnings must count as failures (ok: false)");
  assert.strictEqual(warningRes.pass, false, "warnings must count as failures (pass: false)");
  assert.strictEqual(warningRes.warnings, 1, "warning count must be 1");

  // Circuit breaker open never returns pass
  const breakerRes = workflow.runAislopGate(process.cwd(), {
    _forceBreakerOpen: true,
    changed_files: ["src/index.js"]
  });
  assert.strictEqual(breakerRes.ok, false, "tripped circuit breaker must fail closed (ok: false)");
  assert.strictEqual(breakerRes.pass, false, "tripped circuit breaker must fail closed (pass: false)");
});

function writeMockAislopInstall(pkgDir, { withWcwidth = true, withWcwidthIndex = true } = {}) {
  const distDir = path.join(pkgDir, "dist");
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgDir, "package.json"),
    JSON.stringify({
      name: "aislop",
      version: "0.24.0",
      type: "module",
      dependencies: { wcwidth: "^1.0.1" }
    }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(distDir, "index.js"),
    withWcwidth && withWcwidthIndex
      ? 'import wcwidth from "wcwidth";\nexport async function scanCommand() {\n  wcwidth("ok");\n  console.log(JSON.stringify({ score: 100, findings: [] }));\n  return { exitCode: 0 };\n}\n'
      : 'import wcwidth from "wcwidth";\nexport async function scanCommand() { wcwidth("broken"); return { exitCode: 1 }; }\n',
    "utf8"
  );
  if (withWcwidth) {
    const wcDir = path.join(path.dirname(pkgDir), "wcwidth");
    fs.mkdirSync(wcDir, { recursive: true });
    fs.writeFileSync(
      path.join(wcDir, "package.json"),
      JSON.stringify({ name: "wcwidth", version: "1.0.1", main: "index.js" }),
      "utf8"
    );
    if (withWcwidthIndex) {
      fs.writeFileSync(
        path.join(wcDir, "index.js"),
        "module.exports = function wcwidth(str) { return String(str || '').length; };\n",
        "utf8"
      );
    }
  }
}

test("Aislop resolver skips half-extracted _npx caches and builds isolated retry env", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "konoha-aislop-resolver-"));
  const prevCache = process.env.npm_config_cache;
  const prevCacheUpper = process.env.NPM_CONFIG_CACHE;
  const prevOffline = process.env.npm_config_prefer_offline;
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  try {
    const cacheDir = path.join(tmpRoot, "npm-cache");
    const corruptPkg = path.join(cacheDir, "_npx", "74a4a2793e1dc310", "node_modules", "aislop");
    const missingEntryPkg = path.join(cacheDir, "_npx", "missing_wcwidth_entry", "node_modules", "aislop");
    const intactPkg = path.join(cacheDir, "_npx", "intact_aislop_cache", "node_modules", "aislop");

    writeMockAislopInstall(intactPkg, { withWcwidth: true, withWcwidthIndex: true });
    writeMockAislopInstall(corruptPkg, { withWcwidth: false, withWcwidthIndex: false });
    writeMockAislopInstall(missingEntryPkg, { withWcwidth: true, withWcwidthIndex: false });

    // Force corrupt cache entry to appear newer than intact cache entry
    const futureSec = Date.now() / 1000 + 30;
    fs.utimesSync(path.join(corruptPkg, "dist", "index.js"), futureSec, futureSec);
    fs.utimesSync(path.join(missingEntryPkg, "dist", "index.js"), futureSec - 5, futureSec - 5);

    assert.strictEqual(isAislopInstallIntact(corruptPkg), false, "missing wcwidth dependency must fail integrity check");
    assert.strictEqual(isAislopInstallIntact(missingEntryPkg), false, "missing wcwidth main file must fail integrity check");
    assert.strictEqual(isAislopInstallIntact(intactPkg), true, "complete install with wcwidth must pass integrity check");

    const projectDir = path.join(tmpRoot, "sample-project");
    fs.mkdirSync(path.join(projectDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(projectDir, "src", "clean.js"), "export const ok = 1;\n", "utf8");

    const emptyHome = path.join(tmpRoot, "home");
    fs.mkdirSync(emptyHome, { recursive: true });
    process.env.HOME = emptyHome;
    process.env.USERPROFILE = emptyHome;
    process.env.npm_config_cache = cacheDir;
    process.env.NPM_CONFIG_CACHE = cacheDir;
    process.env.npm_config_prefer_offline = "true";

    const resolvedFromEnv = resolveAislopIndexEntry(false, projectDir, { home: emptyHome, skipSystemFallback: true });
    assert.strictEqual(
      resolvedFromEnv,
      path.join(intactPkg, "dist", "index.js"),
      "must skip corrupted _npx entries via npm_config_cache and pick the intact install"
    );

    const localProj = path.join(tmpRoot, "local-proj");
    const localPkg = path.join(localProj, "node_modules", "aislop");
    fs.mkdirSync(path.join(localProj, "src"), { recursive: true });
    fs.writeFileSync(path.join(localProj, "src", "clean.js"), "'use strict';\nmodule.exports = 1;\n", "utf8");
    writeMockAislopInstall(localPkg, { withWcwidth: true, withWcwidthIndex: true });

    const scanRes = executeAislopScan(localProj, {
      home: emptyHome,
      targetFiles: ["src/clean.js"]
    });
    assert.strictEqual(scanRes.ok, true, `executeAislopScan must pass with local intact install: ${scanRes.error}`);
    assert.strictEqual(scanRes.pass, true);
    assert.strictEqual(scanRes.score, 100);

    // Broken module cache error detection & isolated cache retry command/env checks
    const ciStderr =
      "Error: Cannot find package 'C:\\npm\\cache\\_npx\\74a4a2793e1dc310\\node_modules\\wcwidth\\index.js' " +
      "imported from C:\\npm\\cache\\_npx\\74a4a2793e1dc310\\node_modules\\aislop\\dist\\cli.js";
    assert.strictEqual(
      isBrokenModuleCacheError({ status: 1, stdout: "", stderr: ciStderr }),
      true,
      "must recognize ERR_MODULE_NOT_FOUND / Cannot find package inside _npx cache"
    );
    assert.strictEqual(
      isBrokenModuleCacheError({ status: 1, stdout: '{"score":90,"findings":[{"rule":"x"}]}', stderr: ciStderr }),
      false,
      "must not treat valid scanner JSON output as broken cache error"
    );
    assert.strictEqual(
      isBrokenModuleCacheError({ status: 1, stdout: "", stderr: "spawnSync nonexistent ENOENT" }),
      false,
      "must not trigger broken cache retry on unrelated spawn errors"
    );

    const retryCmd = resolveScanCommand(process.platform === "win32", localProj, true);
    assert.strictEqual(
      retryCmd.scanArgs.includes("--prefer-offline"),
      false,
      "fresh isolated retry must omit --prefer-offline"
    );
    const isolatedDir = path.join(tmpRoot, "isolated-npx-cache");
    const retryEnv = buildAislopEnv(
      { client: null, source: "test", configDir: null, configPath: null, ignorePath: null, config: {}, disabledRules: [] },
      isolatedDir
    );
    assert.strictEqual(retryEnv.npm_config_cache, isolatedDir);
    assert.strictEqual(retryEnv.NPM_CONFIG_CACHE, isolatedDir);
    assert.strictEqual(retryEnv.npm_config_prefer_offline, undefined);
  } finally {
    if (prevCache === undefined) delete process.env.npm_config_cache;
    else process.env.npm_config_cache = prevCache;
    if (prevCacheUpper === undefined) delete process.env.NPM_CONFIG_CACHE;
    else process.env.NPM_CONFIG_CACHE = prevCacheUpper;
    if (prevOffline === undefined) delete process.env.npm_config_prefer_offline;
    else process.env.npm_config_prefer_offline = prevOffline;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
});

test("executeAislopScanAsync scopes runner via config.include, closes stdin on CLI fallback, and settles on timeout", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "konoha-aislop-async-"));
  try {
    // Runner invocation must populate config.include with targetFiles so clean file scans ignore sibling sloppy files.
    const scopedProj = path.join(tmpRoot, "scoped-proj");
    const scopedPkg = path.join(scopedProj, "node_modules", "aislop");
    fs.mkdirSync(path.join(scopedProj, "src"), { recursive: true });
    fs.writeFileSync(path.join(scopedProj, "src", "clean.js"), "'use strict';\nmodule.exports = 1;\n", "utf8");
    fs.writeFileSync(path.join(scopedProj, "src", "sloppy.js"), "function f(){ try { eval('1'); } catch (e) {} }\n", "utf8");
    writeMockAislopInstall(scopedPkg, { withWcwidth: true, withWcwidthIndex: true });
    fs.writeFileSync(
      path.join(scopedPkg, "dist", "index.js"),
      [
        'import wcwidth from "wcwidth";',
        "export async function scanCommand(_dir, config) {",
        '  wcwidth("ok");',
        "  const includes = Array.isArray(config?.include) ? config.include : [];",
        '  if (!includes.includes("src/clean.js") || includes.includes("src/sloppy.js")) {',
        '    console.log(JSON.stringify({ score: 50, findings: [{ rule: "unscoped", severity: "error", message: JSON.stringify(includes) }] }));',
        "    return { exitCode: 1 };",
        "  }",
        "  console.log(JSON.stringify({ score: 100, findings: [] }));",
        "  return { exitCode: 0 };",
        "}"
      ].join("\n"),
      "utf8"
    );

    const scopedRes = await executeAislopScanAsync(scopedProj, {
      home: tmpRoot,
      targetFiles: [path.join(scopedProj, "src", "clean.js")]
    });
    assert.strictEqual(scopedRes.ok, true, `Runner scan must scope config.include to src/clean.js: ${JSON.stringify(scopedRes)}`);
    assert.strictEqual(scopedRes.score, 100);

    // When a real aislop installation is already present on disk, verify targetFiles isolates from sibling sloppy files
    if (resolveAislopIndexEntry(process.platform === "win32")) {
      const realProj = path.join(tmpRoot, "real-scoped-proj");
      fs.mkdirSync(path.join(realProj, "src"), { recursive: true });
      fs.writeFileSync(path.join(realProj, "src", "clean.js"), "'use strict';\nexport const ok = 1;\n", "utf8");
      fs.writeFileSync(path.join(realProj, "src", "sloppy.js"), "function bad(){ try { eval('1'); } catch (e) {} }\n", "utf8");
      const realRes = await executeAislopScanAsync(realProj, {
        targetFiles: [path.join(realProj, "src", "clean.js")]
      });
      assert.strictEqual(realRes.ok, true, `Real aislop must ignore unscoped sloppy.js: ${JSON.stringify(realRes.findings)}`);
    }

    // CLI fallback must close stdin (so commands waiting for stdin EOF never hang) and handle quoted args with spaces.
    const spacedDir = path.join(scopedProj, "spaced dir");
    fs.mkdirSync(spacedDir, { recursive: true });
    fs.writeFileSync(path.join(spacedDir, "ok file.js"), "export const v = 1;\n", "utf8");
    const stdinCli = writeFakeCli(tmpRoot, "aislop-stdin-eof", {
      nodeScript: [
        "const chunks = [];",
        "process.stdin.on('data', (c) => chunks.push(c));",
        "process.stdin.on('end', () => {",
        "  const args = process.argv.slice(2);",
        "  const incIdx = args.indexOf('--include');",
        "  const incVal = incIdx !== -1 ? args[incIdx + 1] : '';",
        "  if (incVal !== 'spaced dir/ok file.js') {",
        "    console.log(JSON.stringify({ score: 0, findings: [{ rule: 'bad-arg', severity: 'error', message: incVal }] }));",
        "    process.exit(1);",
        "  }",
        "  console.log(JSON.stringify({ score: 100, findings: [] }));",
        "});",
        "process.stdin.resume();"
      ].join("\n")
    });
    const stdinRes = await executeAislopScanAsync(scopedProj, {
      customCmd: stdinCli,
      targetFiles: [path.join(spacedDir, "ok file.js")],
      timeoutMs: 5000
    });
    assert.strictEqual(stdinRes.ok, true, `CLI fallback must close stdin and preserve spaces: ${JSON.stringify(stdinRes)}`);

    // Timed-out async scanner must kill child tree and settle promptly without hanging.
    const slowCli = writeFakeCli(tmpRoot, "aislop-slow", {
      nodeScript: "setTimeout(() => { console.log('{}'); }, 30000);"
    });
    const t0 = Date.now();
    const timeoutRes = await executeAislopScanAsync(scopedProj, {
      customCmd: slowCli,
      targetFiles: [path.join(scopedProj, "src", "clean.js")],
      timeoutMs: 250
    });
    const elapsed = Date.now() - t0;
    assert.strictEqual(timeoutRes.ok, false, "timed-out scan must fail closed");
    assert.ok(elapsed < 5000, `timed-out async scan must settle promptly; took ${elapsed}ms`);

    // Async output must be capped at 10 MB exactly like spawnSync's maxBuffer.
    const floodCli = writeFakeCli(tmpRoot, "aislop-flood", {
      nodeScript: "process.stdout.write('x'.repeat(11 * 1024 * 1024));"
    });
    const floodStart = Date.now();
    const floodRes = await executeAislopScanAsync(scopedProj, {
      customCmd: floodCli,
      targetFiles: [path.join(scopedProj, "src", "clean.js")],
      timeoutMs: 30000
    });
    const floodElapsed = Date.now() - floodStart;
    assert.strictEqual(floodRes.ok, false, "over-cap scanner output must fail closed");
    assert.match(
      String(floodRes.error || ""),
      /exceeded 10485760 bytes/,
      `over-cap scan must report the 10 MB limit: ${floodRes.error}`
    );
    assert.ok(floodElapsed < 15000, `output cap must kill the scanner early; took ${floodElapsed}ms`);
  } finally {
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
});

test("CLI fallback mirrors disabled knip and security audit settings into --ignore flags", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "konoha-aislop-cli-ignore-"));
  try {
    const proj = path.join(tmpRoot, "proj");
    fs.mkdirSync(path.join(proj, "src"), { recursive: true });
    fs.writeFileSync(path.join(proj, "src", "clean.js"), "'use strict';\nexport const ok = 1;\n", "utf8");
    const cfgPath = path.join(tmpRoot, "opencode-config.yml");
    fs.writeFileSync(
      cfgPath,
      [
        "version: 1",
        "quality:",
        "  knip: off",
        "security:",
        "  audit: false",
        "rules:",
        "  ai-slop/trivial-comment: off",
        ""
      ].join("\n"),
      "utf8"
    );

    const echoIgnoreCli = writeFakeCli(tmpRoot, "aislop-check-ignore", {
      nodeScript: [
        "const args = process.argv.slice(2);",
        "const ignored = [];",
        "for (let i = 0; i < args.length; i++) {",
        "  if (args[i] === '--ignore' && args[i + 1]) ignored.push(args[i + 1]);",
        "}",
        "const expected = ['knip/skipped', 'security/dependency-audit-skipped', 'security/vulnerable-dependency', 'ai-slop/trivial-comment'];",
        "const missing = expected.filter((r) => !ignored.includes(r));",
        "if (missing.length > 0) {",
        "  console.log(JSON.stringify({ score: 90, findings: [{ rule: 'missing-ignore', severity: 'error', message: JSON.stringify({ ignored, missing }) }] }));",
        "  process.exit(1);",
        "}",
        "console.log(JSON.stringify({ score: 100, findings: [] }));"
      ].join("\n")
    });

    const syncRes = executeAislopScan(proj, { customCmd: echoIgnoreCli, configPath: cfgPath, changes: false, timeoutMs: 5000 });
    assert.strictEqual(syncRes.pass, true, `sync CLI fallback must forward disabled check ignores: ${JSON.stringify(syncRes)}`);

    const asyncRes = await executeAislopScanAsync(proj, { customCmd: echoIgnoreCli, configPath: cfgPath, changes: false, timeoutMs: 5000 });
    assert.strictEqual(asyncRes.pass, true, `async CLI fallback must forward disabled check ignores: ${JSON.stringify(asyncRes)}`);
  } finally {
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
});

test('info-severity advisories (e.g. knip/skipped) with score 100 do not fail the aislop gate', () => {
  const infoOnly = executeAislopScan(process.cwd(), {
    mockOutput: {
      score: 100,
      findings: [{ rule: 'knip/skipped', severity: 'info', message: 'knip skipped (no entry points)' }]
    }
  });
  assert.strictEqual(infoOnly.pass, true, `info-only finding with score 100 must pass: ${JSON.stringify(infoOnly)}`);
  assert.strictEqual(infoOnly.ok, true);
  assert.strictEqual(infoOnly.total_issues, 0);

  const realWarning = executeAislopScan(process.cwd(), {
    mockOutput: {
      score: 100,
      findings: [{ rule: 'ai-slop/unused', severity: 'warning', message: 'unused export' }]
    }
  });
  assert.strictEqual(realWarning.pass, false, 'Real warning findings must still fail the strict gate');
  assert.strictEqual(realWarning.warnings, 1);
});
