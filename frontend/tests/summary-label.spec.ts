import { expect, test } from '@playwright/test';

test('la pestaña de lectura se llama Resumen', async ({ page }) => {
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', route => route.fulfill({ json: [{ id: 1, name: 'Prueba', repo_url: 'https://github.com/test/repo', sync_status: 'error', sync_error: 'Sin conexión', default_branch: null, last_synced_at: null }] }));
  for (const path of ['goals', 'milestones', 'notes']) await page.route(`**/api/projects/1/${path}`, route => route.fulfill({ json: [] }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Abrir proyecto Prueba' }).click();
  await page.getByRole('tab', { name: 'Resumen', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Resumen del proyecto' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Actualizar resumen' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Documento', exact: true })).toHaveCount(0);
});
