import { test, expect } from '@playwright/test';
import { loginAndUnlock } from './auth_helper.ts';

const BASE_URL = 'http://127.0.0.1:4173';
const API_CRED_NAME = 'e2e-api-cred';
const SSH_CRED_NAME = 'e2e-ssh-cred';
const API_SECRET = 'SUPER_SECRET_E2E_TOKEN_987654';
const SSH_SECRET_LINE = 'c3VwZXItc2VjcmV0LWUyZS1zc2gta2V5LWxpbmUtOTg3NjU0';
const SSH_PEM = [
  '-----BEGIN OPENSSH PRIVATE KEY-----',
  SSH_SECRET_LINE,
  '-----END OPENSSH PRIVATE KEY-----'
].join('\n');

async function ensureCredentialDeleted(page: import('@playwright/test').Page, alias: string): Promise<void> {
  const deleteBtn = page.getByTestId(`vault-delete-${alias}`);
  if ((await deleteBtn.count()) === 0) return;
  await deleteBtn.click();
  const dialog = page.locator('dialog[role="alertdialog"]');
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByTestId(`vault-delete-${alias}`)).toHaveCount(0, { timeout: 10000 });
}

test('Vault Web UI: create, filter, inspect/update drawer, audit log, guarded delete, and zero-secret GET invariant', async ({ page }) => {
  const leakedGetResponses: string[] = [];

  page.on('response', async (response) => {
    const req = response.request();
    if (req.method() !== 'GET') return;
    if (!response.url().includes('/api/v1/vault/')) return;
    try {
      const body = await response.text();
      if (body.includes(API_SECRET) || body.includes(SSH_SECRET_LINE)) {
        leakedGetResponses.push(`${response.url()} leaked secret material`);
      }
    } catch {
      // Ignore aborted responses during reload.
    }
  });

  await loginAndUnlock(page);

  const vaultNavLink = page.locator('a[href="/vault"]').first();
  await expect(vaultNavLink).toBeVisible({ timeout: 15000 });
  await vaultNavLink.click();
  await expect(page).toHaveURL(/\/vault/, { timeout: 15000 });
  await expect(page.getByTestId('vault-page')).toBeVisible({ timeout: 15000 });

  // Clean up any leftovers from interrupted runs
  await ensureCredentialDeleted(page, API_CRED_NAME);
  await ensureCredentialDeleted(page, SSH_CRED_NAME);

  // Create api_key credential via Add Credential modal
  await page.getByTestId('vault-add-btn').click();
  const modal = page.getByTestId('vault-credential-modal');
  await expect(modal).toBeVisible();
  await modal.locator('#vault-cred-alias').fill(API_CRED_NAME);
  await modal.locator('#vault-cred-kind').selectOption('api_key');
  await modal.locator('#vault-create-apikey').fill(API_SECRET);
  await modal.locator('#vault-allowed-hosts').fill('api.example.com');
  await modal.getByTestId('vault-form-submit').click();
  await expect(modal).toBeHidden({ timeout: 10000 });

  const table = page.getByTestId('vault-credentials-table');
  await expect(table).toBeVisible({ timeout: 10000 });
  const apiRow = table.locator('tbody tr', { hasText: API_CRED_NAME });
  await expect(apiRow).toBeVisible();
  await expect(apiRow).toContainText('api.example.com');
  await expect(page.locator('body')).not.toContainText(API_SECRET);

  // Create ssh_key credential via Add Credential modal
  await page.getByTestId('vault-add-btn').click();
  await expect(modal).toBeVisible();
  await modal.locator('#vault-cred-alias').fill(SSH_CRED_NAME);
  await modal.locator('#vault-cred-kind').selectOption('ssh_key');
  await modal.locator('#vault-create-ssh-user').fill('deploy');
  await modal.locator('#vault-create-pem').fill(SSH_PEM);
  await modal.locator('#vault-allowed-hosts').fill('10.20.30.40');
  await modal.getByTestId('vault-form-submit').click();
  await expect(modal).toBeHidden({ timeout: 10000 });

  await expect(table.locator('tbody tr', { hasText: SSH_CRED_NAME })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SSH_SECRET_LINE);

  // Kind filter pills: SSH Key vs All
  const sshFilterBtn = page.getByTestId('vault-page').getByRole('button', { name: 'SSH Key', exact: true });
  await sshFilterBtn.click();
  await expect(table.locator('tbody tr', { hasText: SSH_CRED_NAME })).toBeVisible();
  await expect(table.locator('tbody tr', { hasText: API_CRED_NAME })).toHaveCount(0);

  const allFilterBtn = page.getByTestId('vault-page').getByRole('button', { name: 'All', exact: true });
  await allFilterBtn.click();
  await expect(table.locator('tbody tr', { hasText: API_CRED_NAME })).toBeVisible();
  await expect(table.locator('tbody tr', { hasText: SSH_CRED_NAME })).toBeVisible();

  // Open detail drawer for e2e-api-cred, update description & approvalMode -> save -> reload
  await page.getByTestId(`vault-manage-${API_CRED_NAME}`).click();
  const drawer = page.getByTestId('vault-detail-drawer');
  await expect(drawer).toBeVisible({ timeout: 10000 });
  const updatedDesc = 'Updated E2E API credential description';
  await drawer.locator('#drawer-desc').fill(updatedDesc);
  await drawer.locator('#drawer-approval').selectOption('always_ask');
  await drawer.getByRole('button', { name: 'Save Changes' }).click();
  await expect(drawer).toContainText('Always Ask (HITL)', { timeout: 10000 });
  await drawer.getByRole('button', { name: 'Close detail drawer' }).click();
  await expect(drawer).toBeHidden();

  await page.goto(`${BASE_URL}/vault`);
  await expect(page.getByTestId('vault-credentials-table')).toBeVisible({ timeout: 15000 });
  const reloadedRow = page.getByTestId('vault-credentials-table').locator('tbody tr', { hasText: API_CRED_NAME });
  await expect(reloadedRow).toContainText(updatedDesc);
  await expect(reloadedRow).toContainText('Always Ask (HITL)');

  // Switch to Audit Log tab and verify clean render with zero secret leakage
  await page.getByTestId('vault-tab-audit').click();
  await expect(page.locator('#vault-audit-search')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('body')).not.toContainText(API_SECRET);
  await expect(page.locator('body')).not.toContainText(SSH_SECRET_LINE);

  // Switch back to Credentials tab and delete both credentials cleanly via guarded confirmation
  await page.getByTestId('vault-tab-credentials').click();
  await expect(page.getByTestId('vault-credentials-table')).toBeVisible({ timeout: 10000 });
  await ensureCredentialDeleted(page, API_CRED_NAME);
  await ensureCredentialDeleted(page, SSH_CRED_NAME);

  expect(leakedGetResponses).toEqual([]);
});
