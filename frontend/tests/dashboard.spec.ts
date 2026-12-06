import { expect, test } from '@playwright/test';

// Solo para el ciclo frontend aislado; por defecto se verifica la API real.
test.beforeEach(async ({ page }) => {
  if (process.env.PLAYWRIGHT_MOCK_API === '1') {
    await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, auth_required: false } }));
    await page.route('**/api/projects', route => route.fulfill({ json: [] }));
  }
});

test('muestra el dashboard vacío real, sin proyectos de ejemplo', async ({ page }) => {
  const projects = page.waitForResponse(response =>
    response.url().endsWith('/api/projects') && response.request().method() === 'GET',
  );
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Project Viewer', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tus proyectos' })).toBeVisible();
  await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
  await expect(page.getByLabel('URL de GitHub')).toBeHidden();
  expect(await (await projects).json()).toEqual([]);
  await expect(page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true })).toBeVisible();
});

test('permite alternar el tema y lo conserva tras recargar', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Activar tema oscuro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Activar tema claro' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

for (const width of [320, 375, 768, 1440]) {
  test(`no tiene desbordamiento horizontal a ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/');
    await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByRole('button', { name: /Activar tema/ })).toBeVisible();
  });
}

test('ofrece reintentar tras un error real de la API', async ({ page }) => {
  await page.route('**/api/projects', route => route.fulfill({ status: 503, json: { detail: 'Unavailable' } }));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('No se ha podido cargar');
  await expect(page.getByText('Todavía no hay proyectos')).toHaveCount(0);
  await page.unroute('**/api/projects');
  if (process.env.PLAYWRIGHT_MOCK_API === '1') {
    await page.route('**/api/projects', route => route.fulfill({ json: [] }));
  }
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
});

test('no presenta el estado vacío si la API devuelve proyectos malformados', async ({ page }) => {
  await page.route('**/api/projects', route => route.fulfill({ json: [{ id: 'test-only' }] }));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('No se ha podido cargar');
  await expect(page.getByText('Todavía no hay proyectos')).toHaveCount(0);
});
