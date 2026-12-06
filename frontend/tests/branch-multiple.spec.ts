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
  await page.setViewportSize({ width: 320, height: 850 });
  await page.getByRole('button', { name: 'Abrir proyecto repo', exact: true }).click();
  const selector = page.getByRole('button', { name: 'Rama', exact: true });
  await expect(selector).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('checkbox', { name: 'main', exact: true })).toBeHidden();
  await selector.click();
  await page.getByRole('checkbox', { name: 'main', exact: true }).check();
  await page.getByRole('checkbox', { name: 'feature', exact: true }).check();
  await expect.poll(() => selected).toEqual(['main', 'feature']);
  await expect(selector).toContainText('2 ramas');
  await page.getByRole('checkbox', { name: 'Todas las ramas', exact: true }).check();
  await expect.poll(() => selected).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(selector).toBeFocused();
  await expect(selector).toHaveAttribute('aria-expanded', 'false');
  await selector.click();
  await page.getByRole('checkbox', { name: 'main', exact: true }).waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('heading', { name: 'Tus proyectos', exact: true }).click();
  await expect(selector).toHaveAttribute('aria-expanded', 'false');
});
