import { test, expect } from '@playwright/test';

test('dev sirve el formulario sin escribir datos reales', async ({ page }, info) => {
  test.skip(process.env.PLAYWRIGHT_DEV_READ !== '1', 'Smoke de lectura dev explícito');
  const writes: string[] = [];
  page.on('request', r => { if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method())) writes.push(r.url()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Tus proyectos', exact: true })).toBeVisible();
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await expect(page.getByLabel('Nombre del proyecto')).toBeVisible();
  await expect(page.getByLabel('Idea y alcance')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Crear sin repositorio', exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('dev-form.png'), fullPage: true });
  expect(writes).toEqual([]);
});
