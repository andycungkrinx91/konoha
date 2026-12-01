import { defineConfig, devices } from '@playwright/test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const testCredsPath = path.resolve(repoRoot, 'tests/helpers/test_auth_seed.json');

function assertInsideTemp(label: string, target: string): void {
  const tmpRoot = fs.realpathSync(os.tmpdir());
  const resolved = path.resolve(target);
  const rel = path.relative(tmpRoot, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`${label} must stay inside ${tmpRoot}, refusing ${resolved}`);
  }
}

const isPlaywrightWorker = process.env.TEST_WORKER_INDEX !== undefined;
const inheritedRoot = isPlaywrightWorker ? process.env.KONOHA_E2E_ISOLATED_ROOT : undefined;
if (isPlaywrightWorker && !inheritedRoot) throw new Error('Playwright worker is missing the runner-owned E2E data root');
if (inheritedRoot) assertInsideTemp('KONOHA_E2E_ISOLATED_ROOT', inheritedRoot);
const ownsE2eRoot = !isPlaywrightWorker;
const E2E_ROOT = inheritedRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-e2e-web-'));
process.env.KONOHA_E2E_ISOLATED_ROOT = E2E_ROOT;
const E2E_DB_PATH = path.join(E2E_ROOT, 'konoha.db');
const E2E_LIVE_AGENTS_DIR = path.join(E2E_ROOT, 'live-agents');
const E2E_AUTH_FILE = path.join(E2E_ROOT, 'auth.json');

if (ownsE2eRoot) process.once('exit', () => fs.rmSync(E2E_ROOT, { recursive: true, force: true }));

// Export isolated DB/live-agent paths so both Playwright workers and webServer never touch host ~/.konoha/.
// Any inherited KONOHA_DB_PATH, KONOHA_LIVE_AGENTS_DIR or KONOHA_AUTH_FILE is
// overwritten here, never reused, and the replacements must stay in temp.
assertInsideTemp('E2E database path', E2E_DB_PATH);
assertInsideTemp('E2E live-agents path', E2E_LIVE_AGENTS_DIR);
assertInsideTemp('E2E auth path', E2E_AUTH_FILE);
process.env.KONOHA_DB_PATH = E2E_DB_PATH;
process.env.KONOHA_LIVE_AGENTS_DIR = E2E_LIVE_AGENTS_DIR;
process.env.KONOHA_AUTH_FILE = E2E_AUTH_FILE;

function ensureIsolatedE2eDbInitialized(dbPath: string): void {
  if (process.env.KONOHA_E2E_DB_BOOTSTRAPPED === '1') return;
  process.env.KONOHA_E2E_DB_BOOTSTRAPPED = '1';
  const dbEntry = path.join(repoRoot, 'dist/src/db.js');
  const migrateEntry = path.join(repoRoot, 'dist/src/migrate.js');
  if (!fs.existsSync(dbEntry) || !fs.existsSync(migrateEntry)) return;

  const req = createRequire(import.meta.url);
  const db = req(dbEntry) as {
    getConnection: (p: string, loadVec?: boolean) => { prepare: (sql: string) => { get: () => { c: number } }; close: () => void };
    setupSchema: (conn: unknown) => void;
  };
  const conn = db.getConnection(dbPath, false);
  try {
    db.setupSchema(conn);
    const countRow = conn.prepare('SELECT COUNT(*) as c FROM skills').get();
    if (!countRow || countRow.c === 0) {
      const { migrate_skills } = req(migrateEntry) as {
        migrate_skills: (args: { skills_dir: string }) => void;
      };
      migrate_skills({ skills_dir: path.join(repoRoot, 'src/templates/skills') });
    }
  } finally {
    conn.close();
  }
}

ensureIsolatedE2eDbInitialized(E2E_DB_PATH);

interface TestAuthSeed {
  test_bootstrap_password?: unknown;
}

let TEST_BOOTSTRAP_PASSWORD = '';
if (fs.existsSync(testCredsPath)) {
  const creds = JSON.parse(fs.readFileSync(testCredsPath, 'utf8')) as TestAuthSeed;
  if (typeof creds.test_bootstrap_password === 'string' && creds.test_bootstrap_password) {
    TEST_BOOTSTRAP_PASSWORD = creds.test_bootstrap_password;
  }
}

export default defineConfig({
  testDir: path.resolve(__dirname, '../../tests/e2e'),
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    headless: process.env.KONOHA_PW_HEADED === '1' && !process.env.CI ? false : undefined,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
      },
    },
  ],
  webServer: {
    command: 'node ../../dist/src/web_server.js',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    env: {
      PORT: '4173',
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      KONOHA_DISABLE_RATE_LIMIT: '1',
      KONOHA_DB_PATH: E2E_DB_PATH,
      KONOHA_LIVE_AGENTS_DIR: E2E_LIVE_AGENTS_DIR,
      KONOHA_AUTH_FILE: E2E_AUTH_FILE,
      KONOHA_DISABLE_TELEGRAM_POLLER: '1',
      KONOHA_CYCLES_SAMPLES: '4',
      KONOHA_BOOTSTRAP_PASSWORD: process.env.KONOHA_BOOTSTRAP_PASSWORD || TEST_BOOTSTRAP_PASSWORD || 'konohagakure'
    },
    timeout: 30000,
  },
});
