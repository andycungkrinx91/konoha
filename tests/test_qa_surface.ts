'use strict';

/**
 * Merged Cluster 7 suite: qa_e2e_run capping/ANSI stripping, headed/headless
 * Chromium smoke checks, Playwright-only contract, qa-automation skill parity,
 * and qa_codify/qa_e2e_run subagent tool permissions.
 */

require('./helpers/isolate_db.ts');

const assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const qaTools = require('../dist/src/workflow/qa-automation/qa_tools');
const { PLAYWRIGHT_ARTIFACT_ARGS } = require('../dist/src/workflow/qa-automation/qa_runner');
const { buildSubagentMcpBlock } = require('../dist/src/mcp/memory_subagent_runner');
const { writeFakeCli } = require('./helpers/fake_cli.ts');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { createLocalQaFixture } = require('./helpers/local_qa_fixture.ts');
const { ensureChromiumOrSkip, handleChromiumLaunchFailure } = require('./helpers/playwright_preflight.ts');

const ROOT = path.resolve(__dirname, '..');

function testQaE2eRun(): void {
  console.log('\n=== 1. QA E2E Run Capping & Error Reporting ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-qa-e2e-run-test-'));
  try {
    const fakeReport = {
      config: { testDir: 'tests/e2e' },
      suites: [
        {
          title: 'suite-1',
          file: 'tests/e2e/massive_test.spec.js',
          specs: [] as Array<Record<string, unknown>>
        }
      ]
    };

    for (let i = 1; i <= 10; i += 1) {
      fakeReport.suites[0].specs.push({
        title: `Critical defect scenario ${i} with long description`,
        file: 'tests/e2e/massive_test.spec.js',
        line: 40 + i,
        tests: [
          {
            status: 'unexpected',
            results: [
              {
                duration: 150,
                status: 'failed',
                error: {
                  message: `\u001b[31mAssertionError: Expected true to be false on element #${i}\u001b[39m\n` +
                           `    at Object.test (/project/tests/massive.spec.js:${40 + i}:12)\n` +
                           `    very long stack trace line 1 ${'x'.repeat(200)}\n` +
                           `    very long stack trace line 2 ${'y'.repeat(200)}\n` +
                           `    very long stack trace line 3 ${'z'.repeat(200)}\n`
                },
                attachments: [
                  { name: 'trace', path: `/tmp/trace-${i}.zip` },
                  { name: 'screenshot', path: `/tmp/screenshot-${i}.png` }
                ]
              }
            ]
          }
        ]
      });
    }

    const binDir = path.join(tmpDir, 'node_modules', '.bin');
    writeFakeCli(binDir, 'playwright', {
      nodeScript: `
        const fs = require('fs');
        const outName = process.env.PLAYWRIGHT_JSON_OUTPUT_NAME;
        const report = ${JSON.stringify(fakeReport)};
        if (outName) fs.writeFileSync(outName, JSON.stringify(report), 'utf8');
        console.log(JSON.stringify(report));
        process.exit(1);
      `
    });

    const result = qaTools.qaE2eRun({ project_path: tmpDir, mock_report: fakeReport });
    assert.strictEqual(result.status, 'failed');
    assert.ok(result.run_id && result.run_id.startsWith('qa-'));
    assert.strictEqual(result.totals.failed, 10);
    assert.strictEqual(result.failures.length, 5);
    assert.strictEqual(result.truncated_failures, 5);
    for (const f of result.failures) {
      assert.ok(!f.error.includes('\u001b['), 'ANSI escape codes must be stripped from errors');
    }
    const jsonOutput = JSON.stringify(result);
    assert.ok(jsonOutput.length <= 2000, `Output must stay under 2,000 characters (actual: ${jsonOutput.length})`);

    const aborted = qaTools.qaE2eRun({
      project_path: tmpDir,
      mock_report: {
        config: { testDir: 'tests/e2e' },
        suites: [],
        errors: [{ message: 'Error: http://127.0.0.1:4173 is already used' }]
      }
    });
    assert.strictEqual(aborted.status, 'error');
    assert.ok(aborted.run_id && aborted.run_id.startsWith('qa-'));
    console.log('  ✓ qa_e2e_run capping, ANSI stripping, and top-level error gating passed');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

async function testQaHeadedSmoke(): Promise<void> {
  console.log('\n=== 2. QA Headed & CI Headless Chromium Smoke ===');
  const HEADED_CFG = "module.exports = {\n  testDir: './e2e',\n  reporter: 'json',\n  use: { launchOptions: { args: ['--window-position=-2400,-2400'] } }\n};\n";
  const buildSpec = (headed: boolean) => `const { test, expect } = require('@playwright/test');
test('headed smoke', async ({ page }) => {
  await page.setContent('<button id="inc">+</button><p id="count">0</p><script>document.getElementById("inc").onclick = () => { document.getElementById("count").textContent = String(Number(document.getElementById("count").textContent) + 1); }</script>');
  const cdp = await page.context().newCDPSession(page);
  const { product } = await cdp.send('Browser.getVersion');
  ${headed
    ? "expect(process.env.KONOHA_PW_HEADED).toBe('1');\n  expect(product.startsWith('Chrome/')).toBe(true);"
    : "expect(process.env.KONOHA_PW_HEADED).toBeUndefined();\n  expect(product.startsWith('HeadlessChrome/')).toBe(true);"}
  await page.click('#inc');
  await expect(page.locator('#count')).toHaveText('1');
});
`;

  if (!(await ensureChromiumOrSkip(__filename))) return;
  if (process.platform !== 'linux') {
    console.log(`  SKIP: headed Chromium needs a display; Linux-only (platform=${process.platform})`);
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-headed-smoke-'));
  const prevCi = process.env.CI;
  const prevDisplay = process.env.DISPLAY;
  let xvfb: ReturnType<typeof spawn> | null = null;

  const runLeg = async (label: string, headed: boolean) => {
    const fixture = createLocalQaFixture({ tmpDir, name: label, configSource: HEADED_CFG, specSource: buildSpec(headed) });
    const prevPath = process.env.PATH;
    process.env.PATH = fixture.shimDir + path.delimiter + prevPath;
    try {
      const res = await qaTools.qaE2eRunAsync({ project_path: fixture.proj, headed: true });
      if (res.status !== 'passed') handleChromiumLaunchFailure(__filename, new Error(JSON.stringify(res)));
      assert.strictEqual(res.status, 'passed', `${label}: QA failed: ${JSON.stringify(res).slice(0, 800)}`);
      assert.strictEqual(res.totals.passed, 1, `${label}: expected one passing test`);
      assert.strictEqual(res.headed, headed, `${label}: report must echo what actually ran`);
      assert.strictEqual(fixture.dockerCalls(), '', `${label}: QA must never spawn docker`);
    } finally {
      process.env.PATH = prevPath;
    }
  };

  try {
    if (!(process.env.KONOHA_HEADED_DISPLAY === '1' && prevDisplay)) {
      if (spawnSync('Xvfb', ['-version'], { stdio: 'ignore' }).error) {
        if (prevCi) throw new Error('Xvfb is required for the headed smoke test in CI but is not on PATH');
        console.log('  SKIP: Xvfb not installed; set KONOHA_HEADED_DISPLAY=1 to reuse an existing DISPLAY');
        return;
      }
      let freeN: number | null = null;
      for (let n = 99; n < 130; n += 1) {
        if (!fs.existsSync(`/tmp/.X11-unix/X${n}`)) { freeN = n; break; }
      }
      if (freeN === null) throw new Error('no free X display between :99 and :129');
      const socketPath = `/tmp/.X11-unix/X${freeN}`;
      xvfb = spawn('Xvfb', [`:${freeN}`, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
      const deadline = Date.now() + 10000;
      while (!fs.existsSync(socketPath)) {
        if (xvfb.exitCode !== null) throw new Error(`Xvfb exited (${xvfb.exitCode}) before creating ${socketPath}`);
        if (Date.now() > deadline) throw new Error(`Xvfb did not create ${socketPath} within 10s`);
        await new Promise((r) => setTimeout(r, 100));
      }
      process.env.DISPLAY = `:${freeN}`;
    }

    delete process.env.CI;
    await runLeg('headed', true);
    process.env.CI = '1';
    await runLeg('headless', false);
    console.log('  ✓ headed local and headless CI Chromium smoke legs passed');
  } finally {
    if (xvfb) xvfb.kill('SIGTERM');
    if (prevCi === undefined) delete process.env.CI;
    else process.env.CI = prevCi;
    if (prevDisplay === undefined) delete process.env.DISPLAY;
    else process.env.DISPLAY = prevDisplay;
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

function testQaPlaywrightOnlyContract(): void {
  console.log('\n=== 3. Playwright-Only Contract ===');
  const retiredTool = ['agent', 'browser'].join('-');
  const retiredToolSnake = ['agent', 'browser'].join('_');
  const RETIREMENT_MARKERS = ['retired', 'superseded', 'historical', 'pre-2.2.23', 'deleted', 'history'];
  const LIVE_DIRS = ['src', 'bin', 'scripts', 'tests', 'docs', '.github', 'apps/web/src'];
  const SKIP_DIRS = new Set(['node_modules', '.git', '.konoha', 'canon', 'build', '.svelte-kit', 'archive', 'release', 'SecurityCompliance']);
  const SCAN_EXTS = new Set(['.js', '.json', '.md', '.svelte', '.yml', '.yaml', '.py', '.ps1', '.ts']);

  const walk = (dir: string, out: string[] = []): string[] => {
    let entries: import('fs').Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      void err;
      return out;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full, out);
      } else if (entry.isFile() && SCAN_EXTS.has(path.extname(entry.name))) {
        out.push(full);
      }
    }
    return out;
  };

  const files: string[] = [];
  for (const dir of LIVE_DIRS) files.push(...walk(path.join(ROOT, dir)));
  files.push(path.join(ROOT, 'package.json'));

  const UPSTREAM_FORENSIC_EXEMPTIONS = [
    // Documents Strix's upstream standalone browser CLI & artifact paths at 1435efc (not Konoha's retired QA tool).
    'akatsuki-skill/references/blue-team/strix-defense.md'
  ];
  const isUpstreamForensicRef = (filePath: string) => {
    const normalized = filePath.replace(/\\/g, '/');
    return UPSTREAM_FORENSIC_EXEMPTIONS.some((suffix) => normalized.endsWith(`/skills/${suffix}`));
  };

  const unannotated: string[] = [];
  let annotated = 0;
  for (const file of files) {
    if (!fs.existsSync(file) || path.basename(file) === 'CHANGELOG.md' || isUpstreamForensicRef(file)) continue;
    fs.readFileSync(file, 'utf8').split('\n').forEach((line: string, index: number) => {
      const lower = line.toLowerCase();
      if (!lower.includes(retiredTool) && !lower.includes(retiredToolSnake)) return;
      if (RETIREMENT_MARKERS.some((marker) => lower.includes(marker))) annotated += 1;
      else unannotated.push(`${path.relative(ROOT, file)}:${index + 1} ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepStrictEqual(unannotated, [], `Live references to retired browser CLI:\n${unannotated.join('\n')}`);

  let skillMentions = 0;
  for (const dir of [path.join(ROOT, 'src', 'templates', 'skills'), path.join(ROOT, '.agents', 'skills')]) {
    for (const file of walk(dir)) {
      if (isUpstreamForensicRef(file)) continue;
      const text = fs.readFileSync(file, 'utf8').toLowerCase();
      if (text.includes(retiredTool) || text.includes(retiredToolSnake)) skillMentions += 1;
    }
  }
  assert.strictEqual(skillMentions, 0, 'no shipped skill may mention the retired browser CLI');

  assert.deepStrictEqual(PLAYWRIGHT_ARTIFACT_ARGS, ['--trace', 'retain-on-failure']);
  const qaDomainDir = path.join(ROOT, 'packages', 'domain', 'src', 'workflow', 'qa-automation');
  const readQa = (base: string) => fs.readFileSync(path.join(qaDomainDir, fs.existsSync(path.join(qaDomainDir, `${base}.ts`)) ? `${base}.ts` : `${base}.js`), 'utf8');
  assert.ok(readQa('qa_runner').includes('...PLAYWRIGHT_ARTIFACT_ARGS'));
  const toolsSource = readQa('qa_tools');
  assert.strictEqual((toolsSource.match(/\.\.\.PLAYWRIGHT_ARTIFACT_ARGS/g) || []).length, 2);
  assert.ok(toolsSource.includes("require('./qa_runner')") || toolsSource.includes("from './qa_runner'"));
  const codifySource = readQa('qa_codify');
  assert.ok(!/agent[_-]browser/i.test(codifySource) && codifySource.includes('verifyPlaywrightSpec'));

  const flatDoc = fs.readFileSync(path.join(ROOT, 'docs', 'QA-AUTOMATION.md'), 'utf8').replace(/\s+/g, ' ');
  for (const claim of ['--trace retain-on-failure', 'use.screenshot', 'use.video', 'use.viewport', 'ariaSnapshot', 'Playwright accepts `--trace` only']) {
    assert.ok(flatDoc.includes(claim), `docs/QA-AUTOMATION.md must document ${claim}`);
  }
  console.log(`  ✓ playwright-only QA (${annotated} annotated historical references, 0 live, 0 in skills)`);
}

function testQaSkillAndToolPermissions(): void {
  console.log('\n=== 4. QA Skill Parity & Agent Tool Permissions ===');
  const canonicalSkillDir = path.join(ROOT, 'src', 'templates', 'skills', 'anbu-skill');
  const anbuSkillPath = path.join(canonicalSkillDir, 'SKILL.md');
  const qaRefPath = path.join(canonicalSkillDir, 'references', 'qa-automation.md');

  const skillContent = fs.readFileSync(anbuSkillPath, 'utf8');
  assert.ok(skillContent.includes('## SOP 8: QA Automation (Playwright)'));
  assert.ok(skillContent.includes('anbu-skill/qa-automation'));
  assert.ok(skillContent.includes('| QA, E2E, regression, UI bug reproduction, browser testing, flow file, Playwright test | `anbu-skill/qa-automation` |'));

  const refContent = fs.readFileSync(qaRefPath, 'utf8');
  assert.ok(refContent.split('\n').length <= 120, 'qa-automation.md must stay <= 120 lines');
  for (const req of ['Evidence Contract & No Fake Green', 'Strict Anti-Fake Green Rules', 'Playwright Overrides for Agent Runs', 'docs/QA-AUTOMATION.md']) {
    assert.ok(refContent.includes(req), `qa-automation.md missing ${req}`);
  }
  const assetsDir = path.join(canonicalSkillDir, 'references', 'qa-automation-assets', 'references');
  for (const f of ['explore-checklist.md', 'flow-format.md', 'failure-triage.md', 'report-template.md']) {
    assert.ok(fs.existsSync(path.join(assetsDir, f)), `${f} must exist`);
  }

  const globalMirror = path.join(os.homedir(), '.agents', 'skills', 'anbu-skill', 'references', 'qa-automation.md');
  if (fs.existsSync(globalMirror)) {
    assert.strictEqual(fs.readFileSync(globalMirror, 'utf8'), refContent, '~/.agents/skills mirror mismatch');
  }

  try {
    const skillsModule = require('../dist/src/mcp/skills');
    const getRes = JSON.parse(String(skillsModule.getSkill('anbu-skill/qa-automation')));
    assert.ok(getRes && !getRes.error && getRes.name === 'anbu-skill/qa-automation');
    const findRes = JSON.parse(String(skillsModule.findSkill('qa automation')));
    assert.ok(findRes?.results?.some((r: { id?: string; name?: string }) => r.id === 'anbu-skill/qa-automation' || r.name === 'anbu-skill/qa-automation'));
  } catch (err) {
    console.log('  notice (DB lookup unavailable):', err instanceof Error ? err.message : String(err));
  }

  for (const agent of ['genin', 'jonin', 'kage', 'chunin', 'anbu', 'tokubetsu_jonin', 'sannin', 'akatsuki']) {
    const tools = buildSubagentMcpBlock('antigravity', agent);
    assert.ok(tools.includes('mcp__konoha__qa_codify'), `${agent} missing qa_codify`);
    assert.ok(tools.includes('mcp__konoha__qa_e2e_run'), `${agent} missing qa_e2e_run`);
  }
  assert.ok(buildSubagentMcpBlock('antigravity', 'anbu').includes('anbu backend/QA'));
  console.log('  ✓ qa-automation skill parity and 8-agent QA tool permissions passed');
}

async function run(): Promise<void> {
  console.log('Running test_qa_surface merged suite...');
  testQaE2eRun();
  await testQaHeadedSmoke();
  testQaPlaywrightOnlyContract();
  testQaSkillAndToolPermissions();
  console.log('\nAll test_qa_surface assertions passed cleanly!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
