'use strict';

/**
 * Merged Cluster 7 suite: CLI canonical subcommand errors, `konoha config`
 * get/set/list/unset lifecycle, `--help`/README implied flags, and `konoha test`
 * plus web build preflight checks.
 */

const assert = require('assert');
const { execFileSync, spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { KONOHA_STAR_CTA_TEXT } = require('@konoha/primitives');
const { isolateHome } = require('./helpers/isolate_home.ts');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { ensureWebBuildPresent } = require('./helpers/web_build_preflight.ts');
const { printTestDetails, resolveSelfTestPaths } = require('../dist/bin/commands/test');

const ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'dist', 'bin', 'cli.js');

function testCanonicalSubcommands(): void {
  console.log('\n=== 1. Canonical Subcommand Synonyms ===');
  const cases: Array<[string[], string]> = [
    [['task', 'rm'], "canonical subcommand 'konoha task delete'"],
    [['project', 'show'], "canonical subcommand 'konoha project context'"],
    [['telegram', 'edit'], "canonical subcommand 'konoha telegram config'"],
    [['data', 'rm'], "canonical subcommand 'konoha data delete'"]
  ];
  for (const [args, expected] of cases) {
    const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
      encoding: 'utf8',
      timeout: 120000
    });
    assert.notStrictEqual(res.status, 0, `${args.join(' ')} must exit non-zero`);
    const out = (res.stdout || '') + (res.stderr || '');
    assert.ok(out.includes(expected), `${args.join(' ')} must name '${expected}', got: ${out}`);
  }
  console.log('  ✓ Removed subcommand synonyms exit non-zero and name canonical forms');
}

function testConfigCli(): void {
  console.log('\n=== 2. konoha config CLI ===');
  const home = isolateHome();
  try {
    fs.mkdirSync(home.konohaDir, { recursive: true });
    const runCli = (args: string[] = []) =>
      spawnSync(process.execPath, [CLI_PATH, 'config', ...args], {
        encoding: 'utf8',
        env: { ...home.env(), KONOHA_HOME: home.konohaDir, NODE_ENV: 'test' }
      });

    const helpRes = runCli(['--help']);
    assert.strictEqual(helpRes.status, 0);
    assert.ok(helpRes.stdout.includes('konoha config'));

    const setRes = runCli(['set', 'turn_budget', '16384', '--json']);
    assert.strictEqual(setRes.status, 0);
    const setJson = JSON.parse(setRes.stdout.trim());
    assert.strictEqual(setJson.status, 'ok');
    assert.strictEqual(setJson.key, 'turn_budget');
    assert.strictEqual(setJson.value, 16384);

    const getRes = runCli(['get', 'turn_budget', '--json']);
    assert.strictEqual(getRes.status, 0);
    const getJson = JSON.parse(getRes.stdout.trim());
    assert.strictEqual(getJson.key, 'turn_budget');
    assert.strictEqual(getJson.value, 16384);

    const listRes = runCli(['list', '--json']);
    assert.strictEqual(listRes.status, 0);
    assert.strictEqual(JSON.parse(listRes.stdout.trim()).config.turn_budget, 16384);

    const badKeyRes = runCli(['set', 'non_existent_key_123', 'foo']);
    assert.strictEqual(badKeyRes.status, 1);

    const unsetRes = runCli(['unset', 'turn_budget', '--json']);
    assert.strictEqual(unsetRes.status, 0);
    const unsetJson = JSON.parse(unsetRes.stdout.trim());
    assert.strictEqual(unsetJson.status, 'ok');
    assert.strictEqual(unsetJson.unset, 'turn_budget');

    const checkUnsetRes = runCli(['get', 'turn_budget', '--json']);
    assert.strictEqual(JSON.parse(checkUnsetRes.stdout.trim()).value, null);
    console.log('  ✓ konoha config help/set/get/list/reject/unset verified');
  } finally {
    home.cleanup();
  }
}

function testImpliedFlagsDocs(): void {
  console.log('\n=== 3. CLI Help & README Implied Flags ===');
  const helpOut = execFileSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
  const migrateHelpOut = execFileSync(process.execPath, [CLI_PATH, 'migrate', '--help'], { encoding: 'utf8' });
  const initHelpOut = execFileSync(process.execPath, [CLI_PATH, 'init', '--help'], { encoding: 'utf8' });
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

  assert.match(helpOut + migrateHelpOut, /embed.*implies.*--rebuild-embeddings/i,
    'help must document that embed implies --rebuild-embeddings');
  assert.match(helpOut + initHelpOut, /reinstall.*implies.*--force/i,
    'help must document that reinstall implies --force');
  assert.match(readme, /embed.*implies.*--rebuild-embeddings/i,
    'README must document that embed implies --rebuild-embeddings');
  assert.match(readme, /reinstall.*implies.*--force/i,
    'README must document that reinstall implies --force');
  console.log('  ✓ CLI help & README implied flags verified');
}

function testCliTestAndWebPreflight(): void {
  console.log('\n=== 4. konoha test & Web Build Preflight ===');
  const captured: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    captured.push(String(chunk));
    return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  try {
    printTestDetails('List Skills', {
      result: { content: [{ text: JSON.stringify({ count: 42, skills: [] }) }] }
    });
  } finally {
    process.stdout.write = origWrite;
  }
  const plain = captured.join('').replace(/\x1b\[[0-9;]*m/g, '');
  assert.ok(plain.includes('Total indexed: 42 entries'), `Expected "Total indexed: 42 entries", got: ${plain}`);
  assert.ok(!plain.includes('undefined'), `Output must not contain undefined: ${plain}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-web-preflight-'));
  try {
    const targetIndex = path.join(tmpDir, 'apps', 'web', 'build', 'index.js');
    let buildCalls = 0;
    const okResult = ensureWebBuildPresent({
      webBuildIndex: targetIndex,
      repoRoot: tmpDir,
      runBuild: () => {
        buildCalls += 1;
        fs.mkdirSync(path.dirname(targetIndex), { recursive: true });
        fs.writeFileSync(targetIndex, 'export default {};\n', 'utf8');
        return { status: 0 } as ReturnType<typeof spawnSync>;
      }
    });
    assert.strictEqual(okResult, true);
    assert.strictEqual(buildCalls, 1, 'must invoke web build once when index.js is missing');
    assert.strictEqual(
      ensureWebBuildPresent({
        webBuildIndex: targetIndex,
        repoRoot: tmpDir,
        runBuild: () => { throw new Error('must not rebuild when index.js already exists'); }
      }),
      true
    );

    const missingIndex = path.join(tmpDir, 'missing', 'index.js');
    assert.throws(
      () => ensureWebBuildPresent({
        webBuildIndex: missingIndex,
        repoRoot: tmpDir,
        runBuild: () => ({ status: 2 } as ReturnType<typeof spawnSync>)
      }),
      /exited with 2/i,
      'must surface build failure loudly instead of masking it'
    );

    const repoMock = path.join(tmpDir, 'repo-mock');
    fs.mkdirSync(path.join(repoMock, 'src', 'file_tools'), { recursive: true });
    fs.writeFileSync(path.join(repoMock, 'src', 'server.ts'), '// repo server\n', 'utf8');
    fs.writeFileSync(path.join(repoMock, 'src', 'file_tools_router.ts'), '// router\n', 'utf8');
    fs.mkdirSync(path.join(repoMock, 'packages', 'primitives', 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoMock, 'packages', 'primitives', 'src', 'search_policy.ts'), '// policy\n', 'utf8');
    const repoPaths = resolveSelfTestPaths(repoMock, path.join(tmpDir, 'unused'));
    assert.strictEqual(repoPaths.buildSourceDir, 'src');
    assert.strictEqual(repoPaths.routerPath, 'src/file_tools_router.ts');
    assert.strictEqual(repoPaths.toolsPattern, '*.ts');

    const mirrorMock = path.join(tmpDir, 'mirror-mock');
    fs.mkdirSync(path.join(mirrorMock, 'dist', 'src', 'file_tools'), { recursive: true });
    fs.mkdirSync(path.join(mirrorMock, 'packages', 'primitives', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(mirrorMock, 'packages', 'primitives', 'dist', 'search_policy.js'), '// js\n', 'utf8');
    const mirrorPaths = resolveSelfTestPaths(mirrorMock, path.join(mirrorMock, 'dist', 'src'));
    assert.strictEqual(mirrorPaths.buildSourceDir, 'dist/src');
    assert.strictEqual(mirrorPaths.sampleFile, 'packages/primitives/dist/search_policy.js');
    assert.strictEqual(mirrorPaths.routerPath, 'dist/src/file_tools_router.js');
    assert.strictEqual(mirrorPaths.toolsDir, 'dist/src/file_tools');
    assert.strictEqual(mirrorPaths.toolsPattern, '*.js');

    const fakeHome = path.join(tmpDir, 'installed-home');
    const fakeKonoha = path.join(fakeHome, '.konoha');
    fs.mkdirSync(fakeKonoha, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(fakeKonoha, 'package.json'));
    fs.cpSync(path.join(ROOT, 'dist'), path.join(fakeKonoha, 'dist'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'src', 'mcp_tool_manifest.json'), path.join(fakeKonoha, 'dist', 'src', 'mcp_tool_manifest.json'));
    for (const pkgName of fs.readdirSync(path.join(ROOT, 'packages'))) {
      const pkgSrc = path.join(ROOT, 'packages', pkgName);
      if (!fs.existsSync(path.join(pkgSrc, 'dist'))) continue;
      fs.mkdirSync(path.join(fakeKonoha, 'packages', pkgName), { recursive: true });
      fs.copyFileSync(path.join(pkgSrc, 'package.json'), path.join(fakeKonoha, 'packages', pkgName, 'package.json'));
      fs.cpSync(path.join(pkgSrc, 'dist'), path.join(fakeKonoha, 'packages', pkgName, 'dist'), { recursive: true });
    }
    for (const appName of ['cli', 'mcp-server']) {
      const appSrc = path.join(ROOT, 'apps', appName);
      fs.mkdirSync(path.join(fakeKonoha, 'apps', appName), { recursive: true });
      fs.copyFileSync(path.join(appSrc, 'package.json'), path.join(fakeKonoha, 'apps', appName, 'package.json'));
      fs.cpSync(path.join(appSrc, 'dist'), path.join(fakeKonoha, 'apps', appName, 'dist'), { recursive: true });
    }
    const fakeNm = path.join(fakeKonoha, 'node_modules');
    const fakeScope = path.join(fakeNm, '@konoha');
    fs.mkdirSync(fakeScope, { recursive: true });
    for (const entry of fs.readdirSync(path.join(ROOT, 'node_modules'))) {
      if (entry === '@konoha' || entry === '.pnpm') continue;
      fs.symlinkSync(path.join(ROOT, 'node_modules', entry), path.join(fakeNm, entry), process.platform === 'win32' ? 'junction' : 'dir');
    }
    if (fs.existsSync(path.join(ROOT, 'node_modules', '.pnpm'))) {
      fs.symlinkSync(path.join(ROOT, 'node_modules', '.pnpm'), path.join(fakeNm, '.pnpm'), process.platform === 'win32' ? 'junction' : 'dir');
    }
    for (const pkgName of fs.readdirSync(path.join(fakeKonoha, 'packages'))) {
      fs.symlinkSync(path.join(fakeKonoha, 'packages', pkgName), path.join(fakeScope, pkgName), process.platform === 'win32' ? 'junction' : 'dir');
    }
    for (const appName of fs.readdirSync(path.join(fakeKonoha, 'apps'))) {
      fs.symlinkSync(path.join(fakeKonoha, 'apps', appName), path.join(fakeScope, appName === 'mcp-server' ? 'mcp-server' : appName), process.platform === 'win32' ? 'junction' : 'dir');
    }

    const fakeDbPath = path.join(fakeKonoha, 'konoha.db');
    const { CORE_SCHEMA_DDL } = require('@konoha/kernel');
    const { getDb } = require('../dist/src/db');
    const fakeConn = getDb(fakeDbPath);
    try {
      fakeConn.exec(CORE_SCHEMA_DDL);
      const insSkill = fakeConn.prepare(
        "INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path) VALUES (?, ?, 'skill', ?, ?, 80, 2, ?)"
      );
      for (const s of ['jonin-skill', 'konoha', 'genin-skill', 'kage-skill']) {
        insSkill.run(s, s, s === 'kage-skill' ? 'security' : s, `# ${s}\nsecurity skill helper`, `/tmp/mock/${s}/SKILL.md`);
      }
    } finally {
      fakeConn.close();
    }

    assert.strictEqual(fs.existsSync(path.join(fakeKonoha, 'src')), false, 'Mirror fixture must omit top-level src/');
    assert.strictEqual(fs.existsSync(path.join(fakeKonoha, 'tests', 'run_all.ts')), false, 'Mirror fixture must omit tests/run_all.ts');
    const mirrorEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      KONOHA_HOME: fakeKonoha,
      KONOHA_DB_PATH: fakeDbPath
    };
    delete mirrorEnv.WORKSPACE_ROOT;
    delete mirrorEnv.KONOHA_WORKSPACE;
    delete mirrorEnv.PROJECT_DIR;
    const cliBin = path.join(fakeKonoha, 'dist', 'bin', 'cli.js');
    const okRun = spawnSync(process.execPath, [cliBin, 'test'], { cwd: fakeHome, env: mirrorEnv, encoding: 'utf8', timeout: 60000 });
    assert.strictEqual(okRun.status, 0, `konoha test must exit 0 on installed mirror without tests/run_all.ts or src/:\n${okRun.stdout}\n${okRun.stderr}`);
    assert.ok(okRun.stdout.includes('Build from Source: OK'), `Must verify Build from Source on mirror:\n${okRun.stdout}`);
    assert.ok(/skipped/i.test(okRun.stdout), `Must log skipped full suite on installed mirror:\n${okRun.stdout}`);

    const strictRun = spawnSync(process.execPath, [cliBin, 'test', '--suite'], { cwd: fakeHome, env: mirrorEnv, encoding: 'utf8', timeout: 60000 });
    assert.notStrictEqual(strictRun.status, 0, 'konoha test --suite must still fail closed when tests/run_all.ts is missing');
    console.log('  ✓ Issue #55: konoha test resolves dist/src & passes on installed mirror without tests/run_all.ts or src/');
  } finally {
    rmSyncWithRetry(tmpDir, { maxRetries: 10, retryDelayMs: 100 });
  }
}

function testBrokenDependencyNotMaskedAsUninitialized(): void {
  console.log('\n=== 5. Issue #58: Broken node_modules Dependency Error Not Masked ===');
  const home = isolateHome();
  try {
    const fakeKonoha = home.konohaDir;
    fs.mkdirSync(fakeKonoha, { recursive: true });
    for (const rel of ['dist', 'packages', 'apps', 'package.json']) {
      fs.cpSync(path.join(ROOT, rel), path.join(fakeKonoha, rel), { recursive: true, dereference: true });
    }
    const nm = path.join(fakeKonoha, 'node_modules');
    const scope = path.join(nm, '@konoha');
    fs.mkdirSync(scope, { recursive: true });
    for (const entry of fs.readdirSync(path.join(ROOT, 'node_modules'))) {
      if (entry === '@konoha' || entry === '.pnpm' || entry === 'langsmith') continue;
      if (entry === '@langchain') continue;
      fs.symlinkSync(path.join(ROOT, 'node_modules', entry), path.join(nm, entry), process.platform === 'win32' ? 'junction' : 'dir');
    }
    if (fs.existsSync(path.join(ROOT, 'node_modules', '.pnpm'))) {
      fs.symlinkSync(path.join(ROOT, 'node_modules', '.pnpm'), path.join(nm, '.pnpm'), process.platform === 'win32' ? 'junction' : 'dir');
    }
    fs.mkdirSync(path.join(nm, '@langchain'), { recursive: true });
    const coreReal = fs.realpathSync(path.join(ROOT, 'node_modules', '@langchain', 'core'));
    fs.cpSync(coreReal, path.join(nm, '@langchain', 'core'), { recursive: true, dereference: true });
    fs.mkdirSync(path.join(nm, '@langchain', 'core', 'node_modules'), { recursive: true });
    for (const pkgName of fs.readdirSync(path.join(fakeKonoha, 'packages'))) {
      fs.symlinkSync(path.join(fakeKonoha, 'packages', pkgName), path.join(scope, pkgName), process.platform === 'win32' ? 'junction' : 'dir');
    }
    for (const appName of fs.readdirSync(path.join(fakeKonoha, 'apps'))) {
      fs.symlinkSync(path.join(fakeKonoha, 'apps', appName), path.join(scope, appName), process.platform === 'win32' ? 'junction' : 'dir');
    }
    const lcDir = path.join(nm, '@langchain');
    for (const lcPkg of fs.readdirSync(path.join(ROOT, 'node_modules', '@langchain'))) {
      if (lcPkg === 'core') continue;
      fs.symlinkSync(path.join(ROOT, 'node_modules', '@langchain', lcPkg), path.join(lcDir, lcPkg), process.platform === 'win32' ? 'junction' : 'dir');
    }

    const cliEnv = { ...home.env(), KONOHA_HOME: fakeKonoha, KONOHA_TEST_SANDBOX: '1' };
    delete cliEnv.NODE_PATH;
    const statusCmdPath = path.join(fakeKonoha, 'dist', 'bin', 'commands', 'status.js');
    const runStatusCase = (requireTarget: string) => {
      fs.writeFileSync(statusCmdPath, `exports.cmdStatus = () => { require(${JSON.stringify(requireTarget)}); };\n`, 'utf8');
      return spawnSync(process.execPath, [path.join(fakeKonoha, 'dist', 'bin', 'cli.js'), 'status'], {
        cwd: home.home,
        env: cliEnv,
        encoding: 'utf8',
        timeout: 15000
      });
    };

    const langsmithRes = runStatusCase(path.join(nm, '@langchain', 'core', 'context.cjs'));
    const langsmithOut = (langsmithRes.stdout || '') + (langsmithRes.stderr || '');
    assert.notStrictEqual(langsmithRes.status, 0, 'broken langsmith dependency must fail CLI command');
    assert.ok(!langsmithOut.includes('Runtime not initialized'), `Must NOT mask missing node_modules dep as uninitialized runtime:\n${langsmithOut}`);
    assert.ok(langsmithOut.includes('langsmith') && langsmithOut.includes('incomplete'), `Must surface langsmith error & remediation:\n${langsmithOut}`);

    rmSyncWithRetry(path.join(nm, '@langchain'), { recursive: true, force: true });
    const coreRes = runStatusCase(path.join(fakeKonoha, 'dist', 'src', 'mcp', 'langgraph', 'index.js'));
    const coreOut = (coreRes.stdout || '') + (coreRes.stderr || '');
    assert.notStrictEqual(coreRes.status, 0, 'missing @langchain/langgraph must fail CLI command');
    assert.ok(!coreOut.includes('Runtime not initialized'), `Must NOT mask missing @langchain/langgraph as uninitialized runtime:\n${coreOut}`);
    assert.ok(coreOut.includes('@langchain/langgraph') && coreOut.includes('incomplete'), `Must surface @langchain/langgraph error & remediation:\n${coreOut}`);

    const uninitRes = runStatusCase(path.join(fakeKonoha, 'dist', 'src', 'missing_runtime_entry.js'));
    const uninitOut = (uninitRes.stdout || '') + (uninitRes.stderr || '');
    assert.notStrictEqual(uninitRes.status, 0, 'missing runtime module must fail CLI command');
    assert.ok(uninitOut.includes('Runtime not initialized'), `Missing internal runtime module must still report Runtime not initialized:\n${uninitOut}`);
    console.log('  ✓ Broken @langchain/core -> langsmith/run_trees error surfaces cleanly instead of "Runtime not initialized"');
  } finally {
    home.cleanup();
  }
}

async function run(): Promise<void> {
  console.log('Running test_cli_surface merged suite...');
  testCanonicalSubcommands();
  testConfigCli();
  testImpliedFlagsDocs();
  testCliTestAndWebPreflight();
  testBrokenDependencyNotMaskedAsUninitialized();
  await testStarCtaAndStatusVersionChecks();
  console.log('\nAll test_cli_surface assertions passed cleanly!');
}

async function testStarCtaAndStatusVersionChecks(): Promise<void> {
  console.log('\n=== 6. Star CTA & Non-Blocking konoha status Version Checks ===');
  const pkgPath = path.join(ROOT, 'package.json');
  const installedVer = String(JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version).replace(/^v+/, '');

  const baseEnv = { ...process.env, NO_COLOR: '1', KONOHA_NO_UPDATE_CHECK: '1' };
  const helpRes = spawnSync(process.execPath, [CLI_PATH, 'help'], { env: baseEnv, encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(helpRes.status, 0, helpRes.stderr);
  assert.ok(helpRes.stdout.includes(KONOHA_STAR_CTA_TEXT), 'konoha help must render Star CTA');

  const verRes = spawnSync(process.execPath, [CLI_PATH, '--version'], { env: baseEnv, encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(verRes.status, 0, verRes.stderr);
  assert.ok(verRes.stdout.includes(KONOHA_STAR_CTA_TEXT), 'konoha --version must render Star CTA');

  const home = isolateHome();
  let mockServer: ReturnType<typeof http.createServer> | null = null;
  let servedVersion = '9.9.9';
  let requestCount = 0;

  try {
    fs.mkdirSync(home.konohaDir, { recursive: true });
    const runWithHome = (args: string[], extraEnv: Record<string, string> = {}): Promise<{ status: number | null; stdout: string; stderr: string }> => {
      const childEnv: Record<string, string | undefined> = {
        ...home.env(),
        KONOHA_HOME: home.konohaDir,
        NO_COLOR: '1',
        KONOHA_TEST_SANDBOX: '1',
        ...extraEnv
      };
      delete childEnv.KONOHA_NO_UPDATE_CHECK;
      delete childEnv.KONOHA_DISABLE_UPDATE_CHECK;
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [CLI_PATH, ...args], {
          cwd: home.dir,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe']
        });
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`CLI timed out for: ${args.join(' ')}`));
        }, 30000);
        child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
        child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
        child.on('error', (err: Error) => { clearTimeout(timer); reject(err); });
        child.on('close', (status: number | null) => {
          clearTimeout(timer);
          resolve({ status, stdout, stderr });
        });
      });
    };

    // Machine-readable --json commands and KONOHA_NO_STAR_BANNER=1 must stay clean.
    for (const jsonArgs of [['config', 'list', '--json'], ['code', 'status', '--json']]) {
      const jsonRes = await runWithHome(jsonArgs);
      assert.strictEqual(jsonRes.status, 0, `${jsonArgs.join(' ')} failed: ${jsonRes.stderr}`);
      assert.ok(!jsonRes.stdout.includes(KONOHA_STAR_CTA_TEXT), `${jsonArgs.join(' ')} must not include Star CTA`);
      assert.doesNotThrow(() => JSON.parse(jsonRes.stdout.trim()), `${jsonArgs.join(' ')} must emit pure JSON`);
    }
    const mutedHelp = await runWithHome(['help'], { KONOHA_NO_STAR_BANNER: '1' });
    assert.strictEqual(mutedHelp.status, 0);
    assert.ok(!mutedHelp.stdout.includes(KONOHA_STAR_CTA_TEXT), 'KONOHA_NO_STAR_BANNER=1 must suppress Star CTA');

    mockServer = http.createServer((_req: unknown, res: { writeHead: (c: number, h: Record<string, string>) => void; end: (b: string) => void }) => {
      requestCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'konoha-mcp', version: servedVersion, 'dist-tags': { latest: servedVersion } }));
    });
    await new Promise<void>((resolve) => mockServer!.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address() as { port: number };
    const mockUrl = `http://127.0.0.1:${addr.port}`;

    // (a) Newer remote release triggers manual upgrade notice + caches without auto-upgrading.
    const newerRes = await runWithHome(['status'], { KONOHA_NPM_REGISTRY_URL: mockUrl });
    assert.strictEqual(newerRes.status, 0, newerRes.stderr);
    assert.ok(newerRes.stdout.includes('9.9.9'), `konoha status must surface newer registry version (hits=${requestCount}, stderr=${newerRes.stderr}):\n${newerRes.stdout.slice(-1200)}`);
    assert.ok(newerRes.stdout.includes('konoha upgrade'), `konoha status must show manual upgrade command:\n${newerRes.stdout.slice(-1200)}`);
    assert.ok(newerRes.stdout.includes(KONOHA_STAR_CTA_TEXT), `konoha status must render Star CTA:\n${newerRes.stdout.slice(-600)}`);
    assert.strictEqual(
      String(JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version).replace(/^v+/, ''),
      installedVer,
      'konoha status must never auto-upgrade package.json'
    );
    const cacheFile = path.join(home.konohaDir, '.version_cache.json');
    assert.ok(fs.existsSync(cacheFile), '.version_cache.json must be written after remote check');

    // (b) Subsequent call reads cache cleanly with zero registry hits.
    const hitsBeforeCache = requestCount;
    const cachedRes = await runWithHome(['status'], { KONOHA_NPM_REGISTRY_URL: mockUrl });
    assert.strictEqual(cachedRes.status, 0, cachedRes.stderr);
    assert.strictEqual(requestCount, hitsBeforeCache, 'Cached konoha status must not re-query registry');
    assert.ok(cachedRes.stdout.includes('source: cache'), 'Cached konoha status must note cache source');

    // (c) Older/equal version produces zero false upgrade alert.
    rmSyncWithRetry(cacheFile, { force: true });
    servedVersion = '2.2.32';
    const olderRes = await runWithHome(['status'], { KONOHA_NPM_REGISTRY_URL: mockUrl });
    assert.strictEqual(olderRes.status, 0, olderRes.stderr);
    assert.ok(!olderRes.stdout.includes('Update Available'), 'Older registry version must not show Update Available');
    assert.ok(olderRes.stdout.includes(KONOHA_STAR_CTA_TEXT));

    // (d) Unreachable registry exits 0 cleanly and quickly.
    rmSyncWithRetry(cacheFile, { force: true });
    const startMs = Date.now();
    const offlineRes = await runWithHome(['status'], { KONOHA_NPM_REGISTRY_URL: 'http://127.0.0.1:1' });
    const elapsedMs = Date.now() - startMs;
    assert.strictEqual(offlineRes.status, 0, `Offline konoha status must exit 0: ${offlineRes.stderr}`);
    assert.ok(elapsedMs < 5000, `Offline konoha status must not hang (${elapsedMs}ms)`);
    assert.ok(!offlineRes.stdout.includes('Update Available'));
    assert.ok(offlineRes.stdout.includes('update check: offline'));
    assert.ok(offlineRes.stdout.includes(KONOHA_STAR_CTA_TEXT));
    console.log('  ✓ Star CTA, --json purity, and mock-registry status update checks passed');
  } finally {
    if (mockServer) await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
    home.cleanup();
  }
}

run().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
