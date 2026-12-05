import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

interface StartedWebServer {
  server: {
    address: () => { port: number } | string | null;
  };
  stop: () => Promise<void>;
}

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

function isoSecondsAgo(secondsAgo: number): string {
  return new Date(Date.now() - secondsAgo * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

test.describe('Realtime Agent Activity Combat Mode & SSE End-to-End', () => {
  test('activates @chunin combat mode via real /api/v1/events SSE, preserves inspector selection, and decays to standby', async ({ page }) => {
    test.setTimeout(60000);

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-pw-rt-'));
    const tempDbPath = path.join(tempRoot, 'konoha.db');
    const tempLiveDir = path.join(tempRoot, 'live_agents');
    const tempAuthFile = path.join(tempRoot, 'web_auth.json');

    const prevEnv = {
      KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
      KONOHA_LIVE_AGENTS_DIR: process.env.KONOHA_LIVE_AGENTS_DIR,
      KONOHA_AUTH_FILE: process.env.KONOHA_AUTH_FILE,
      KONOHA_BOOTSTRAP_PASSWORD: process.env.KONOHA_BOOTSTRAP_PASSWORD,
      KONOHA_DISABLE_RATE_LIMIT: process.env.KONOHA_DISABLE_RATE_LIMIT,
      KONOHA_DISABLE_TELEGRAM_POLLER: process.env.KONOHA_DISABLE_TELEGRAM_POLLER
    };

    process.env.KONOHA_DB_PATH = tempDbPath;
    process.env.KONOHA_LIVE_AGENTS_DIR = tempLiveDir;
    process.env.KONOHA_AUTH_FILE = tempAuthFile;
    process.env.KONOHA_BOOTSTRAP_PASSWORD = 'konohagakure';
    process.env.KONOHA_DISABLE_RATE_LIMIT = '1';
    process.env.KONOHA_DISABLE_TELEGRAM_POLLER = '1';

    // Load the exact compiled @konoha/kernel and @konoha/adapters singletons used by web_server/controllers
    // so Playwright's tsconfig paths hook cannot split dist/src/* into a second kernel/src/* instance.
    const kernelDist = require(path.join(REPO_ROOT, 'packages/kernel/dist/index.js')) as {
      dbFacade: {
        DB_PATH: string;
        getConnection: (p?: string | null, loadVec?: boolean) => {
          prepare: (sql: string) => { run: (...args: unknown[]) => unknown };
          close: () => void;
        };
        setupSchema: (conn: unknown) => void;
      };
      liveActivityState: {
        resetLiveActivityMemory: () => void;
        clearSessionAgentOverride: () => void;
        clearLiveAgentPid: (pid: number) => void;
        beginLiveToolExecution: (opts: Record<string, unknown>) => unknown;
        endLiveToolExecution: (tok: unknown, failed?: boolean) => void;
      };
    };
    const db = kernelDist.dbFacade;
    const liveActivity = kernelDist.liveActivityState;
    const distDbShim = require(path.join(REPO_ROOT, 'dist/src/db.js')) as { DB_PATH: string };
    const { startWebServer } = require(path.join(REPO_ROOT, 'packages/adapters/dist/http/web_server.js')) as {
      startWebServer: (options?: { port?: number; host?: string }) => Promise<StartedWebServer>;
    };

    const prevDbPath: string = db.DB_PATH;
    const prevShimDbPath: string = distDbShim.DB_PATH;
    db.DB_PATH = tempDbPath;
    distDbShim.DB_PATH = tempDbPath;

    let srv: StartedWebServer | null = null;
    let activeTok: unknown = null;

    try {
      fs.mkdirSync(tempLiveDir, { recursive: true });
      liveActivity.resetLiveActivityMemory();
      liveActivity.clearSessionAgentOverride();
      liveActivity.clearLiveAgentPid(process.pid);

      const conn = db.getConnection(tempDbPath);
      db.setupSchema(conn);
      const staleTs = isoSecondsAgo(1800);
      const oldTaskTs = isoSecondsAgo(3600);
      for (let i = 0; i < 6; i++) {
        conn.prepare(`
          INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client, timestamp)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run('web_search', 'historical query', 40, 200, 160, 40, 'chunin', 'antigravity', staleTs);
      }
      conn.prepare(`
        INSERT OR REPLACE INTO sdlc_tasks (id, description, status, project_path, evidence, client, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run('task-stale-g1', 'Pending approval', 'pending_plan_approval', tempRoot, JSON.stringify({ agent: 'sannin', phase: 'plan' }), 'antigravity', staleTs, staleTs);
      conn.prepare(`
        INSERT OR REPLACE INTO sdlc_tasks (id, description, status, project_path, evidence, client, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run('task-stale-jonin', 'Stale in-progress task', 'in_progress', tempRoot, JSON.stringify({ agent: 'jonin', phase: 'impl' }), 'antigravity', oldTaskTs, oldTaskTs);
      conn.close();

      srv = await startWebServer({ port: 0, host: '127.0.0.1' });
      const addr = srv.server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected TCP server address with numeric port');
      }
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // Authenticate cleanly through the isolated server
      const csrfRes = await page.request.get(`${baseUrl}/api/v1/csrf`);
      const { token: csrfToken } = await csrfRes.json();
      const setupRes = await page.request.post(`${baseUrl}/api/v1/auth/setup-password`, {
        headers: { 'X-Konoha-Web-Token': csrfToken },
        data: { new_password: 'secure-shinobi-2026!', confirm_password: 'secure-shinobi-2026!' }
      });
      expect(setupRes.ok()).toBeTruthy();
      const loginRes = await page.request.post(`${baseUrl}/api/v1/auth/login`, {
        data: { password: 'secure-shinobi-2026!' }
      });
      expect(loginRes.ok()).toBeTruthy();

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${baseUrl}/activity`);
      await expect(page.getByTestId('floating-village-stage')).toBeVisible({ timeout: 15000 });

      // Real SSE stream must connect and HUD Operations must reflect standby state in default 3D Village view
      await expect(page.getByTestId('activity-stream-status')).toHaveAttribute('data-stream-status', 'connected', { timeout: 10000 });
      await expect(page.getByTestId('hud-ops-working')).toHaveText('0');

      // Switch to 2D Village to verify 2D ninja sprite poses, VFX & inspector selection preservation
      await page.getByTestId('view-mode-spider').click();
      await expect(page.getByTestId('agent-activity-spider-svg')).toBeVisible({ timeout: 15000 });

      // Stale history + pending approval + old in_progress task must NOT light any ninja in combat mode
      await expect(page.getByTestId('activity-runtime-state')).toHaveText('standby');
      await expect(page.getByTestId('activity-working-count')).toHaveText('0');
      for (const slug of ['sannin', 'jonin', 'genin', 'chunin', 'kage']) {
        const node = page.getByTestId(`activity-node-agent:${slug}`);
        await expect(node).toHaveAttribute('data-ninja-working', 'false');
        await expect(node).toHaveAttribute('data-ninja-pose', 'idle');
      }

      // User selects @kage in the inspector and picks manual Jump mode preview
      await page.getByTestId('activity-node-agent:kage').click({ force: true });
      await expect(page.getByTestId('inspector-node-label')).toContainText('@kage');
      const stage = page.getByTestId('threlte-ninja-2d-stage').first();
      await page.getByTestId('threlte-mode-jump').first().click();
      await expect(stage).toHaveAttribute('data-threlte-mode', 'jump');

      // Trigger real live OpenBot heartbeat for @chunin -> real SSE push must flip @chunin into combat mode immediately
      activeTok = liveActivity.beginLiveToolExecution({
        agent: 'chunin',
        client: 'antigravity',
        sessionId: 'sess-pw-chunin',
        tool: 'web_search',
        source: 'openbot_mcp'
      });

      const chuninNode = page.getByTestId('activity-node-agent:chunin');
      await expect(chuninNode).toHaveAttribute('data-ninja-working', 'true', { timeout: 2500 });
      await expect(chuninNode).toHaveAttribute('data-ninja-pose', 'work');
      await expect(chuninNode).toHaveAttribute('data-ninja-motion', 'combat');
      await expect(page.getByTestId('ninja-vfx-chunin')).toBeVisible();
      await expect(page.getByTestId('activity-runtime-state')).toHaveText('executing');
      await expect(page.getByTestId('activity-working-count')).toHaveText('1');

      // Idle peers must remain standby while @chunin fights
      for (const slug of ['sannin', 'jonin', 'genin', 'kage']) {
        await expect(page.getByTestId(`activity-node-agent:${slug}`)).toHaveAttribute('data-ninja-working', 'false');
      }

      // Inspector user selection (@kage) and manual Threlte mode (jump) must NOT be clobbered by SSE updates
      await expect(page.getByTestId('inspector-node-label')).toContainText('@kage');
      await expect(stage).toHaveAttribute('data-threlte-mode', 'jump');

      // Select @chunin -> Inspector must reflect live executing telemetry and auto-switch stage to combat
      await chuninNode.click({ force: true });
      await expect(page.getByTestId('inspector-node-label')).toContainText('@chunin');
      await expect(page.getByTestId('inspector-node-status')).toContainText(/executing|active/i);
      await expect(page.getByTestId('inspector-live-telemetry')).toContainText('openbot_mcp');
      await expect(stage).toHaveAttribute('data-threlte-mode', 'combat');

      // End live execution -> real SSE push must decay @chunin back to standby without reload
      liveActivity.endLiveToolExecution(activeTok, false);
      activeTok = null;

      await expect(chuninNode).toHaveAttribute('data-ninja-working', 'false', { timeout: 2500 });
      await expect(chuninNode).toHaveAttribute('data-ninja-pose', 'idle');
      await expect(page.getByTestId('ninja-vfx-chunin')).toHaveCount(0);
      await expect(page.getByTestId('activity-runtime-state')).toHaveText('standby');
      await expect(page.getByTestId('activity-working-count')).toHaveText('0');
      await expect(page.getByTestId('inspector-node-status')).toContainText('standby');
      await expect(stage).toHaveAttribute('data-threlte-mode', 'idle');

      // Error / reconnect branch: temporarily abort /api/v1/events and verify clean recovery
      let failOnce = true;
      await page.route('**/api/v1/events**', async (route) => {
        if (failOnce) {
          failOnce = false;
          await route.abort('failed');
          return;
        }
        await route.continue();
      });
      await page.goto(`${baseUrl}/activity`);
      await expect(page.getByTestId('floating-village-stage')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('activity-stream-status')).toHaveAttribute('data-stream-status', 'connected', { timeout: 10000 });
    } finally {
      if (activeTok) {
        try { liveActivity.endLiveToolExecution(activeTok, false); } catch (cleanupErr) {
          console.warn('[realtime_agent_activity] cleanup endLiveToolExecution:', cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr));
        }
      }
      liveActivity.clearLiveAgentPid(process.pid);
      liveActivity.resetLiveActivityMemory();
      if (srv) await srv.stop();
      db.DB_PATH = prevDbPath;
      distDbShim.DB_PATH = prevShimDbPath;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
