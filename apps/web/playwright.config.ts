import { defineConfig, devices } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testCredsPath = path.resolve(__dirname, '../../tests/helpers/test_auth_seed.json');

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
    reuseExistingServer: !process.env.CI,
    env: {
      PORT: '4173',
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      KONOHA_DISABLE_RATE_LIMIT: '1',
      KONOHA_AUTH_FILE: '/tmp/konoha_test_web_auth.json',
      KONOHA_DISABLE_TELEGRAM_POLLER: '1',
      KONOHA_CYCLES_SAMPLES: '4',
      KONOHA_BOOTSTRAP_PASSWORD: process.env.KONOHA_BOOTSTRAP_PASSWORD || TEST_BOOTSTRAP_PASSWORD || 'konohagakure'
    },
    timeout: 30000,
  },
});
