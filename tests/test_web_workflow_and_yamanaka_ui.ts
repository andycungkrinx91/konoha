#!/usr/bin/env node
/**
 * End-to-end Web UI & HTTP regression test for:
 *  1) Post-Gate-1 Workflow Plan, Brief, and Todo progress visibility on /tasks & GateReviewModal
 *  2) Preset-first Yamanaka Studio on /yamanaka (5 visual presets, single prompt + Auto/High Quality,
 *     collapsed Advanced Settings drawer, and preset forwarding on POST generate)
 */
'use strict';

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { chromium } = require('playwright');
const { ensureChromiumOrSkip, handleChromiumLaunchFailure } = require('./helpers/playwright_preflight.ts');

const REPO_ROOT = path.resolve(__dirname, '..');

interface StartedServer {
  url: string;
  token: string;
  stop: () => Promise<void>;
}

async function launchBrowser() {
  return chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
}

async function run(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.homedir(), '.konoha_ui_wf_reg_'));
  const taskDir = path.join(tempDir, 'task_wf_e2e_1');
  fs.mkdirSync(taskDir, { recursive: true });

  const prevCwd = process.cwd();
  const prevAuth = process.env.KONOHA_AUTH_FILE;
  const prevRate = process.env.KONOHA_DISABLE_RATE_LIMIT;
  const prevPoller = process.env.KONOHA_DISABLE_TELEGRAM_POLLER;
  const prevBootstrap = process.env.KONOHA_BOOTSTRAP_PASSWORD;

  process.env.KONOHA_AUTH_FILE = path.join(tempDir, 'web_auth.json');
  process.env.KONOHA_DISABLE_RATE_LIMIT = '1';
  process.env.KONOHA_DISABLE_TELEGRAM_POLLER = '1';
  process.env.KONOHA_BOOTSTRAP_PASSWORD = 'konohagakure';

  const { startWebServer } = require(path.join(REPO_ROOT, 'dist', 'src', 'web_server.js')) as {
    startWebServer: (options?: { port?: number; host?: string }) => Promise<StartedServer>;
  };
  const sdlcManager = require(path.join(REPO_ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'sdlc_manager.js'));

  const approvedPlan = [
    '# Context',
    'Verified post-Gate-1 workflow state visibility across /tasks and modal inspection.',
    '',
    '## Approach',
    '1. Fetch `workflow.brief`, `workflow.tasks`, and `workflow.plan` when `gate === null`.',
    '2. Render status progress badges without losing the approved plan.'
  ].join('\n');

  fs.writeFileSync(
    path.join(taskDir, 'status.json'),
    JSON.stringify({
      schema_version: 2,
      task_id: 'task_wf_e2e_1',
      phase: 'in_progress',
      hitl_gate: null,
      plan: approvedPlan,
      plan_approved: true,
      brief: {
        objective: 'Show workflow brief, plan, and todo list after Gate 1 approval',
        plan_reference: path.join(taskDir, 'contract.jsonl'),
        validation_criteria: 'svelte-check passes with 0 errors and all todo badges appear',
        architecture_boundaries: {
          zero_slop: true,
          circuit_breaker_active: true,
          token_budget: 24000,
          max_remediations: 3
        }
      },
      tasks: [
        { id: 'todo_1', agent: 'jonin', task: 'Add BriefPane and TodoPane components', status: 'completed' },
        { id: 'todo_2', agent: 'anbu', task: 'Expose workflow snapshot via HTTP', status: 'in_progress' },
        { id: 'todo_3', agent: 'akatsuki', task: 'Verify CSP edge case', status: 'blocked' }
      ]
    }, null, 2),
    'utf8'
  );
  fs.writeFileSync(path.join(taskDir, 'contract.jsonl'), approvedPlan, 'utf8');

  sdlcManager.createTask({
    id: 'task_wf_e2e_1',
    description: 'Post-Gate-1 workflow visibility task',
    status: 'in_progress',
    client: 'antigravity',
    project_path: taskDir
  });

  let srv: StartedServer | null = null;
  let browser: import('playwright').Browser | null = null;

  try {
    process.chdir(tempDir);
    srv = await startWebServer({ port: 0, host: '127.0.0.1' });

    const authHeaders = { 'X-Konoha-Web-Token': srv.token, 'Content-Type': 'application/json' };
    const taskApiRes = await fetch(`${srv.url}/api/v1/sdlc/tasks/task_wf_e2e_1`, { headers: authHeaders });
    assert.equal(taskApiRes.status, 200, 'GET /api/v1/sdlc/tasks/:id must return 200');
    const taskApiJson = (await taskApiRes.json()) as {
      gate: unknown;
      workflow?: { phase?: string; plan?: string; brief?: { objective?: string }; tasks?: unknown[] };
    };
    assert.equal(taskApiJson.gate, null, 'Approved task in_progress has no pending gate');
    assert.equal(taskApiJson.workflow?.phase, 'in_progress');
    assert.ok(taskApiJson.workflow?.plan?.includes('Verified post-Gate-1 workflow state'));
    assert.equal(taskApiJson.workflow?.tasks?.length, 3);

    const presetsApiRes = await fetch(`${srv.url}/api/v1/yamanaka/presets`, { headers: authHeaders });
    assert.equal(presetsApiRes.status, 200, 'GET /api/v1/yamanaka/presets must return 200');
    const presetsJson = (await presetsApiRes.json()) as { success: boolean; presets: Array<{ id: string }> };
    assert.equal(presetsJson.success, true);
    assert.equal(presetsJson.presets.length, 5);

    if (!(await ensureChromiumOrSkip(__filename))) {
      return;
    }

    try {
      browser = await launchBrowser();
    } catch (err) {
      handleChromiumLaunchFailure(__filename, err);
      return;
    }

    if (!browser) {
      throw new Error('Playwright browser instance was not initialized');
    }
    const ctx = await browser.newContext();
    const csrfRes = await ctx.request.get(`${srv.url}/api/v1/csrf`);
    const csrfData = (await csrfRes.json()) as { token: string };
    const setupRes = await ctx.request.post(`${srv.url}/api/v1/auth/setup-password`, {
      headers: { 'x-konoha-web-token': csrfData.token },
      data: { new_password: 'secure-shinobi-2026!', confirm_password: 'secure-shinobi-2026!' }
    });
    assert.equal(setupRes.ok(), true, 'Auth password setup must succeed');
    const loginRes = await ctx.request.post(`${srv.url}/api/v1/auth/login`, {
      data: { password: 'secure-shinobi-2026!' }
    });
    assert.equal(loginRes.ok(), true, 'Auth login must succeed');

    const page = await ctx.newPage();
    // Fulfill external Google Fonts requests offline so sandbox TLS/proxy blocks never emit ERR_CERT_AUTHORITY_INVALID.
    await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    });
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const apiFailures: string[] = [];
    page.on('pageerror', (err: Error) => {
      pageErrors.push(err.message);
    });
    page.on('console', (msg: import('playwright').ConsoleMessage) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('response', (res: import('playwright').Response) => {
      if (res.url().includes('/api/') && res.status() >= 400) {
        apiFailures.push(`${res.status()} ${res.request().method()} ${res.url()}`);
      }
    });

    // Verify /tasks shows Brief, Todo progress, and preserved Plan after Gate 1 approval
    await page.goto(`${srv.url}/tasks`, { waitUntil: 'domcontentloaded' });
    const taskCard = page.getByText('Post-Gate-1 workflow visibility task').first();
    await taskCard.waitFor({ state: 'visible', timeout: 15000 });
    await taskCard.click();

    await page.getByTestId('task-workflow-inline-panel').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('workflow-brief-pane').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('workflow-todo-pane').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('workflow-plan-preview').waitFor({ state: 'visible', timeout: 5000 });

    const progressText = await page.getByTestId('workflow-todo-progress-count').innerText();
    assert.ok(progressText.includes('1/3 Done'), `Expected 1/3 Done badge, got: ${progressText}`);
    await page.getByText('Add BriefPane and TodoPane components').first().waitFor({ state: 'visible' });
    await page.getByText('Show workflow brief, plan, and todo list after Gate 1 approval').first().waitFor({ state: 'visible' });

    await page.getByTestId('inspect-workflow-btn').click();
    await page.getByTestId('gate-review-modal').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('workflow-readonly-footer').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('gate-workflow-summary-grid').waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('gate-close-btn').click();

    // Verify /yamanaka preset-first UX + collapsed Advanced Settings drawer
    let capturedGenerateBody: Record<string, unknown> | null = null;
    await page.route('**/api/v1/yamanaka/storyboard/generate', async (route) => {
      const postText = route.request().postData() || '{}';
      try {
        const parsed = JSON.parse(postText) as Record<string, unknown>;
        capturedGenerateBody = parsed;
        // Prevent tests from calling live local routers/cloud LLMs while still hitting the real HTTP controller.
        await route.continue({ postData: JSON.stringify({ ...parsed, use_llm: false }) });
        return;
      } catch (err) {
        console.warn('Could not parse storyboard POST payload in test route:', err);
      }
      await route.continue();
    });

    await page.goto(`${srv.url}/yamanaka`, { waitUntil: 'domcontentloaded' });
    const presetGrid = page.getByTestId('yamanaka-preset-grid');
    await presetGrid.waitFor({ state: 'visible', timeout: 15000 });

    for (const presetId of ['product_shot', 'character', 'room', 'logo_3d', 'cinematic']) {
      await presetGrid.getByTestId(`yamanaka-preset-${presetId}`).waitFor({ state: 'visible', timeout: 15000 });
    }

    const advToggle = page.getByTestId('yamanaka-advanced-toggle');
    assert.equal(await advToggle.getAttribute('aria-expanded'), 'false', 'Advanced Settings must start collapsed');
    assert.equal(await page.getByTestId('yamanaka-advanced-drawer').count(), 0, 'Advanced controls must stay hidden until opened');

    await page.getByTestId('yamanaka-preset-cinematic').click();
    await page.getByTestId('yamanaka-quality-high').click();
    await page.getByTestId('yamanaka-quick-prompt').fill('Warm lanterns glowing over misty rooftops');
    await page.getByTestId('yamanaka-quick-generate-btn').click();

    await page.getByTestId('yamanaka-quick-result').waitFor({ state: 'visible', timeout: 15000 });
    const generateBody = capturedGenerateBody as Record<string, unknown> | null;
    assert.equal(generateBody?.preset, 'cinematic', 'Quick generate POST must forward selected preset');

    await advToggle.click();
    assert.equal(await advToggle.getAttribute('aria-expanded'), 'true', 'Advanced Settings must expand on click');
    await page.getByTestId('yamanaka-advanced-drawer').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId('yamanaka-compute-igpu').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId('yamanaka-compute-cpu').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId('yamanaka-tab-storyboard').waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId('yamanaka-tab-anime').waitFor({ state: 'visible', timeout: 15000 });

    assert.deepEqual(apiFailures, [], `Unexpected HTTP API error(s): ${apiFailures.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console error(s): ${consoleErrors.join(' | ')}`);
    assert.deepEqual(pageErrors, [], `Unexpected pageerror(s): ${pageErrors.join(' | ')}`);
    console.log('✅ test_web_workflow_and_yamanaka_ui: post-Gate-1 workflow Brief/Plan/Todo visibility and preset-first /yamanaka UX verified');
  } finally {
    if (browser) {
      await browser.close().catch((err: unknown) => {
        console.warn('Browser close error during cleanup:', err);
      });
    }
    if (srv) {
      await srv.stop().catch((err: unknown) => {
        console.warn('Server stop error during cleanup:', err);
      });
    }
    if (prevAuth === undefined) delete process.env.KONOHA_AUTH_FILE;
    else process.env.KONOHA_AUTH_FILE = prevAuth;
    if (prevRate === undefined) delete process.env.KONOHA_DISABLE_RATE_LIMIT;
    else process.env.KONOHA_DISABLE_RATE_LIMIT = prevRate;
    if (prevPoller === undefined) delete process.env.KONOHA_DISABLE_TELEGRAM_POLLER;
    else process.env.KONOHA_DISABLE_TELEGRAM_POLLER = prevPoller;
    if (prevBootstrap === undefined) delete process.env.KONOHA_BOOTSTRAP_PASSWORD;
    else process.env.KONOHA_BOOTSTRAP_PASSWORD = prevBootstrap;
    process.chdir(prevCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
