import { expect, test } from '@playwright/test';

// Only enable against an isolated disposable container: this creates projects.
test('alta y sincronización GitHub reales desde el navegador', async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_LIVE_CREATE !== '1', 'Requiere contenedor desechable explícito');
  test.setTimeout(180_000);
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await page.getByLabel('URL de GitHub', { exact: true }).fill('https://github.com/pallets/markupsafe');
  await page.getByRole('button', { name: 'Añadir proyecto', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible({ timeout: 150_000 });
  await expect(page.locator('.ref.tag').first()).toBeVisible();
  const branches = await page.getByLabel('Rama', { exact: true }).locator('option').allTextContents();
  expect(branches.length).toBeGreaterThan(1);
  await page.getByRole('button', { name: 'Sincronizar', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible({ timeout: 150_000 });
  const commitButton = page.locator('.commit-button').first();
  await commitButton.click();
  await expect(page.getByRole('region', { name: 'Detalle del commit' }).locator('.full-sha')).toHaveText(/[0-9a-f]{40}/);
  await page.screenshot({ path: 'test-results/live-repository.png', fullPage: true });
});
