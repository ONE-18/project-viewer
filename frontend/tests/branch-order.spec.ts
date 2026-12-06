import { expect, test } from '@playwright/test';

for (const primary of ['main', 'master']) {
  test(`sitúa ${primary} inmediatamente después de Todas las ramas`, async ({ page }) => {
    await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
    await page.route('**/api/projects', r => r.fulfill({ json: [{ id: 1, name: 'repo', repo_url: 'https://github.com/a/b', default_branch: primary, sync_status: 'ready' }] }));
    await page.route('**/api/projects/1/graph?*', r => r.fulfill({ json: { commits: [], branches: ['develop', 'feature/test', primary], tags: [], truncated: false } }));
    await page.goto('/');
    await page.getByRole('button', { name: 'Abrir proyecto repo', exact: true }).click();
    const selector = page.getByRole('button', { name: 'Rama', exact: true });
    await selector.click();
    const options = page.getByRole('group', { name: 'Seleccionar ramas' }).locator('label');
    await expect(options.first()).toHaveText('Todas las ramas');
    await expect(options.nth(1)).toHaveText(primary);
    await page.getByRole('checkbox', { name: primary, exact: true }).check();
    await expect(selector).toContainText(primary);
    await page.getByRole('checkbox', { name: 'Todas las ramas', exact: true }).check();
    await expect(selector).toContainText('Todas las ramas');
  });
}
