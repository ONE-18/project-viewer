import { expect, test } from '@playwright/test';

test('contraseña y cookie reales en el contenedor', async ({ page }) => {
  test.skip(!process.env.PLAYWRIGHT_AUTH_URL, 'Requiere contenedor aislado con contraseña de prueba');
  await page.goto(process.env.PLAYWRIGHT_AUTH_URL!);
  await expect(page.getByRole('heading', { name: 'Accede a tu espacio' })).toBeVisible();
  await page.getByLabel('Contraseña', { exact: true }).fill('wrong');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Contraseña incorrecta');
  await page.getByLabel('Contraseña', { exact: true }).fill('integration-test-only');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page.getByRole('heading', { name: 'Accede a tu espacio' })).toBeVisible();
  const response = await page.request.get(new URL('/api/projects', process.env.PLAYWRIGHT_AUTH_URL!).href);
  expect(response.status()).toBe(401);
});
