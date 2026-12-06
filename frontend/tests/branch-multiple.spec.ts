import { expect, test } from '@playwright/test';

test('selecciona varias ramas y vuelve al historial completo', async ({ page }) => {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [{ id: 1, name: 'repo', repo_url: 'https://github.com/a/b', sync_status: 'ready', default_branch: 'main' }] }));
  let selected: string[] = [];
  await page.route('**/api/projects/1/graph?*', r => {
    selected = new URL(r.request().url()).searchParams.getAll('branch');
    return r.fulfill({ json: { commits: [], branches: ['feature', 'main', 'develop'], tags: [], truncated: false } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Abrir proyecto repo', exact: true }).click();
  const selector = page.getByLabel('Rama', { exact: true });
  await expect(selector).toHaveAttribute('multiple', '');
  await selector.selectOption(['main', 'feature']);
  await expect.poll(() => selected).toEqual(['main', 'feature']);
  await expect(selector).toHaveValues(['main', 'feature']);
  await selector.selectOption('');
  await expect.poll(() => selected).toEqual([]);
});
