import { expect, test } from '@playwright/test';

const NAV_LABELS = [
  'Overview',
  'All 50 Clients',
  'Client Portfolio',
  'Investment Mandates',
  'Instruments',
  'Portfolio Analytics',
  'Risk Monitoring',
  'Liquidity Monitoring',
  'Compliance',
  'Order Management',
  'Simulation Centre',
  'Agent Activity',
  'Audit & Ledger',
];

test.describe('Yubi Sentinel End-to-End Dashboard', () => {
  test('navigates all 13 dashboard pages including Agent Activity Centre cleanly with zero console or HTTP 500 errors', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto('/', { waitUntil: 'networkidle' });

    // Confirm Overview loaded real data for 50 accounts
    await expect(page.getByText('Yubi Sentinel')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Total Assets Under Management')).toBeVisible({ timeout: 15_000 });
   await expect(page.locator('div').filter({ hasText: /^50$/ }).first()).toBeVisible();

    for (const label of NAV_LABELS) {
      await page.locator('aside').getByRole('button', { name: label, exact: true }).click();
      await expect(page.locator('header')).toContainText(label);
    }

    // Verify Audit & Ledger page shows balanced ledger and verified hash chain
    await expect(page.getByText('BALANCED', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('VERIFIED', { exact: true })).toBeVisible();

    // Verify Agent Activity Centre shows Groq provider status and 5 restricted agent roles
    await page.locator('aside').getByRole('button', { name: 'Agent Activity', exact: true }).click();
    await expect(page.getByText('Multi-Agent Governance & Groq AI Activity')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText('Agent Role & Permission Boundaries (5 Agents)')).toBeVisible();
    await page.getByRole('button', { name: /Run 5-Agent Review/i }).click();
    await expect(page.getByText(/Completed 5-agent review/i)).toBeVisible({ timeout: 15_000 });

    // Verify Compliance page confirms zero executed compliance breaches
    await page.locator('aside').getByRole('button', { name: 'Compliance', exact: true }).click();
    await expect(page.getByText('Executed Compliance Breaches')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Zero-breach execution invariant')).toBeVisible();

    // Verify Risk Monitoring stress test triggers live backend calculation
    await page.locator('aside').getByRole('button', { name: 'Risk Monitoring', exact: true }).click();
    await page.getByRole('button', { name: /Run Stress Scenario/i }).click({ timeout: 10_000 });
    await expect(page.getByText(/Scenario Impact/i)).toBeVisible({ timeout: 15_000 });

    // Verify Order Management renders live order ticket and history
    await page.locator('aside').getByRole('button', { name: 'Order Management', exact: true }).click();
    await expect(page.getByText(/Order Management & Transactional Execution/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Submit Order/i })).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
