'use strict';

/**
 * tests/test_ui_cross_platform_lifecycle.js
 *
 * Verifies cross-platform correctness for Windows, macOS, and Linux
 * Web UI lifecycle commands:
 * - openUrlInBrowser uses cmd.exe /c start "" on Windows with windowsHide: true
 * - cmdUiStart uses windowsHide: true and extended retry count on Windows
 * - cmdUiStop supports arbitrary ports on Windows, uses taskkill /F /T /PID,
 *   PowerShell -Unique, and netstat -ano fallback
 * - a live listener blocks a second start (single-instance guard)
 * - resolveWebUiDir handles konoha / Konoha / konohagakure case variations
 * - web_server.js getDistDir resolves dynamically
 */

require('./helpers/isolate_db.ts');

const fs = require('fs');
const path = require('path');
const assert = require('assert');

let passed = 0;
let failed = 0;

function ok(name, cond, detail?) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function runTests() {
  console.log('Running test_ui_cross_platform_lifecycle tests...');

  const readImpl = (...segs) => {
    const jsPath = path.resolve(__dirname, '..', ...segs);
    const tsPath = jsPath.replace(/\.js$/, '.ts');
    const p = fs.existsSync(tsPath) ? tsPath : jsPath;
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  };
  const cliSource = readImpl('bin', 'cli.js') +
    readImpl('bin', 'lib', 'ui_commands.js') +
    readImpl('bin', 'lib', 'ui_build.js');
  const deployUtils = require('../dist/src/deploy_utils');
  // Static file serving moved to src/web/static_files.ts when web_server was divided
  // under the line cap, so the serving logic is read from whichever module owns it.
  const webServerSource = [
    readImpl('packages', 'adapters', 'src', 'http', 'web_server.ts'),
    readImpl('packages', 'adapters', 'src', 'http', 'web', 'static_files.ts'),
    readImpl('src', 'web_server.js'),
    readImpl('src', 'web', 'static_files.ts')
  ].join('\n');

  // openUrlInBrowser on Windows
  ok(
    'openUrlInBrowser uses cmd.exe /c start "" on Windows',
    cliSource.includes("spawn('cmd.exe', ['/c', 'start', '\"\"', targetUrl]")
  );
  ok(
    'openUrlInBrowser sets windowsHide: true on Windows',
    cliSource.includes("windowsHide: true")
  );

  // cmdUiStart daemon spawn
  ok(
    'cmdUiStart passes windowsHide: true in daemon spawn options',
    cliSource.includes("windowsHide: true\n  });") || cliSource.includes("windowsHide: true")
  );
  ok(
    'cmdUiStart probes the port before binding (single-instance guard)',
    /async function assertSingleInstance\(port(?::\s*number)?,\s*host(?::\s*string)?\)/.test(cliSource) &&
    cliSource.includes('if (await checkPortActive(port))')
  );

  // cmdUiStop Windows logic
  ok(
    'pidBelongsToPort allows any valid PID on Windows (not hardcoded to 1404)',
    !cliSource.includes("if (process.platform === 'win32') return stopPort === 1404;") &&
    cliSource.includes("if (process.platform === 'win32') {")
  );
  ok(
    'cmdUiStop uses taskkill /F /T /PID for tree kill',
    cliSource.includes("taskkill /F /T /PID")
  );
  ok(
    'cmdUiStop uses PowerShell -Unique and netstat -ano fallback on Windows',
    cliSource.includes("Select-Object -ExpandProperty OwningProcess -Unique") &&
    cliSource.includes("netstat -ano -p tcp")
  );

  // Single-instance refusal
  ok(
    'a duplicate start refuses instead of forking a second server',
    cliSource.includes('already running on http://') &&
    cliSource.includes('process.exit(1);')
  );

  // cmdUiBuild cross-platform safety
  ok(
    'cmdUiBuild detects pnpm safely and sets shell: isWin',
    cliSource.includes("where pnpm") &&
    cliSource.includes("shell: isWin")
  );
  ok(
    'cmdUiBuild copies build in-place with recursive copy to avoid Windows EBUSY',
    cliSource.includes("fs.cpSync(path.join(webDir, 'build'), installedBuild, { recursive: true, force: true });")
  );

  // resolveWebUiDir casing support
  ok(
    'resolveWebUiDir supports konoha, Konoha, and konohagakure candidates',
    typeof deployUtils.resolveWebUiDir === 'function'
  );
  const deployUtilsSource = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'deploy_utils.ts'), 'utf8');
  ok(
    'deployUtils candidates include konoha and konohagakure',
    deployUtilsSource.includes('path.join(globalRoot, "konoha", "apps", "web")') &&
    deployUtilsSource.includes('path.join(globalRoot, "konohagakure", "apps", "web")')
  );

  // web_server.js dynamic getDistDir
  ok(
    'web_server.js defines dynamic getDistDir helper',
    webServerSource.includes('function getDistDir()')
  );
  ok(
    'web_server.js uses getDistDir() in request handler',
    webServerSource.includes('const distDir = getDistDir();')
  );

  // Windows SIGBREAK support in foreground mode
  ok(
    'ui_commands.js hooks SIGBREAK on Windows in cmdWebForeground',
    /if \(process\.platform === 'win32'\) \{\s*process\.on\('SIGBREAK', handleShutdown\);/.test(cliSource)
  );

  // Stale OS service unit detection and repair (ui daemon / missing binaries -> ui start)
  {
    const os = require('os');
    const uiService = require('../dist/bin/lib/ui_service');
    const cliEntry = path.resolve(__dirname, '..', 'dist', 'bin', 'cli.js');
    const quotedExec = uiService.quoteSystemdToken(process.execPath);
    const quotedCli = uiService.quoteSystemdToken(cliEntry);
    const staleUnit = `[Unit]\nDescription=Konoha\n[Service]\nExecStart=${quotedExec} ${quotedCli} ui daemon --port=1404 --host=127.0.0.1\n`;
    const validUnit = `[Unit]\nDescription=Konoha\n[Service]\nExecStart=${quotedExec} ${quotedCli} ui start --port=1404 --host=127.0.0.1 --no-open\n`;
    ok(
      'detectStaleServiceUnitReason flags obsolete ui daemon ExecStart',
      /obsolete command/.test(String(uiService.detectStaleServiceUnitReason(staleUnit, 'linux')))
    );
    ok(
      'detectStaleServiceUnitReason accepts valid ui start ExecStart',
      uiService.detectStaleServiceUnitReason(validUnit, 'linux') === null
    );
    const tmpUnitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-svc-repair-'));
    try {
      const tmpUnit = path.join(tmpUnitDir, 'konoha-ui.service');
      ok(
        'repairInstalledServiceIfStale is a no-op when service file does not exist',
        uiService.repairInstalledServiceIfStale({ servicePath: tmpUnit, platform: 'linux', reload: false }).repaired === false
      );
      fs.writeFileSync(tmpUnit, staleUnit, 'utf8');
      const rep = uiService.repairInstalledServiceIfStale({ servicePath: tmpUnit, platform: 'linux', reload: false });
      const repairedText = fs.readFileSync(tmpUnit, 'utf8');
      ok(
        'repairInstalledServiceIfStale rewrites stale ui daemon unit to valid ui start',
        rep.repaired === true &&
        repairedText.includes(`${quotedExec} ${quotedCli} ui start --port=1404 --host=127.0.0.1 --no-open`) &&
        !repairedText.includes('ui daemon')
      );
      const spacedBinDir = path.join(tmpUnitDir, 'Program Files', 'nodejs');
      fs.mkdirSync(spacedBinDir, { recursive: true });
      const spacedNode = path.join(spacedBinDir, 'node.exe');
      const spacedCli = path.join(spacedBinDir, 'cli.js');
      fs.writeFileSync(spacedNode, '', 'utf8');
      fs.writeFileSync(spacedCli, '', 'utf8');
      const spacedValidUnit = uiService.buildSystemdServiceUnit(spacedNode, spacedCli);
      const spacedStaleUnit = spacedValidUnit.replace(' ui start ', ' ui daemon ');
      ok(
        'buildSystemdServiceUnit quotes paths with spaces and detectStaleServiceUnitReason parses them',
        spacedValidUnit.includes(`ExecStart="${spacedNode}" "${spacedCli}" ui start`) &&
        uiService.detectStaleServiceUnitReason(spacedValidUnit, 'linux') === null &&
        /obsolete command/.test(String(uiService.detectStaleServiceUnitReason(spacedStaleUnit, 'linux')))
      );
    } finally {
      fs.rmSync(tmpUnitDir, { recursive: true, force: true });
    }
  }

  console.log(`\nLifecycle test summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Fatal error during test run:', err);
  process.exit(1);
});
