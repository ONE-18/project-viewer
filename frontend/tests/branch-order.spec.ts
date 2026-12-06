import { expect, test } from '@playwright/test';

for (const primary of ['main', 'master']) {
  test(`sitúa ${primary} inmediatamente después de Todas las ramas`, async ({ page }) => {
    await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
    await page.route('**/api/projects', r => r.fulfill({ json: [{ id: 1, name: 'repo', repo_url: 'https://github.com/a/b', default_branch: primary, sync_status: 'ready' }] }));
    await page.route('**/api/projects/1/graph?*', r => r.fulfill({ json: { commits: [], branches: ['develop', 'feature/test', primary], tags: [], truncated: false } }));
    await page.goto('/');
    await page.getByRole('button', { name: 'Abrir proyecto repo', exact: true }).click();
    const selector = page.getByLabel('Rama', { exact: true });
    await expect(selector.locator('option').first()).toHaveText('Todas las ramas');
    await expect(selector.locator('option').nth(1)).toHaveText(primary);
    await selector.selectOption(primary);
    await expect(selector).toHaveValue(primary);
    await selector.selectOption('');
    await expect(selector).toHaveValue('');
  });
}
