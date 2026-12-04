import { expect, test } from '@playwright/test';

// Contrato de autenticación aislado: nunca usa contraseñas reales.
test('acceso opcional: valida errores, permite entrar y cerrar sesión', async ({ page }) => {
  let authenticated = false;
  let attempts = 0;
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated, auth_required: true } }));
  await page.route('**/api/projects', route => route.fulfill({ json: [] }));
  await page.route('**/api/login', async route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ password: 'solo-prueba' });
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 401, json: { detail: 'Unauthorized' } });
    authenticated = true;
    return route.fulfill({ json: { authenticated: true, auth_required: true } });
  });
  await page.route('**/api/logout', route => {
    expect(route.request().method()).toBe('POST');
    authenticated = false;
    return route.fulfill({ status: 204 });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Accede a tu espacio' })).toBeVisible();
  await page.getByLabel('Contraseña', { exact: true }).fill('solo-prueba');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Contraseña incorrecta');
  await page.getByLabel('Contraseña', { exact: true }).fill('solo-prueba');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page.getByRole('heading', { name: 'Accede a tu espacio' })).toBeVisible();
  await expect(page.getByText('Todavía no hay proyectos')).toHaveCount(0);
});
