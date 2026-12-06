import { expect, test } from '@playwright/test';

// Explicitly disposable instance only: creates all visible repos of a small public account.
test('importa cuenta real solo tras confirmar y omite duplicados', async ({ page, request, baseURL }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNT_IMPORT_WRITE !== '1', 'Requiere instancia desechable explícita');
  test.setTimeout(180_000);
  expect(process.env.PLAYWRIGHT_BASE_URL).toBeTruthy();
  expect(new URL(baseURL!).port).not.toBe('8080');
  const account = process.env.PLAYWRIGHT_ACCOUNT_URL || 'https://github.com/octocat';
  const before = await (await request.get('/api/projects')).json();
  expect(before).toEqual([]);
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await page.getByLabel('URL de GitHub', { exact: true }).fill(account);
  await page.getByRole('button', { name: 'Añadir proyecto', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Confirmar importación de cuenta' });
  await expect(panel).toBeVisible({ timeout: 150_000 });
  const total = await panel.getByRole('listitem').count();
  expect(total).toBeGreaterThan(0);
  expect(await (await request.get('/api/projects')).json()).toEqual([]);
  await panel.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(await (await request.get('/api/projects')).json()).toEqual([]);
  await page.getByRole('button', { name: 'Añadir proyecto', exact: true }).click();
  await expect(panel).toBeVisible({ timeout: 150_000 });
  await panel.getByRole('button', { name: 'Confirmar importación', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: `Creados: ${total}` })).toBeVisible();
  expect((await (await request.get('/api/projects')).json()).length).toBe(total);
  await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Abrir proyecto / })).toHaveCount(total);
});
