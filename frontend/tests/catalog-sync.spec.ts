import { expect, test } from '@playwright/test';

const projects = [1, 2].map(id => ({ id, name: `repo-${id}`, repo_url: `https://github.com/test/repo-${id}`, default_branch: 'main', sync_status: 'ready', sync_error: null, last_synced_at: '2020-01-01T00:00:00Z' }));
test.beforeEach(async ({ page }) => {
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', route => route.fulfill({ json: projects }));
});

test('sincroniza todos desde el catálogo incluso con filtro y actualiza las fechas por sondeo', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/projects/sync', async route => {
    calls++;
    expect(route.request().method()).toBe('POST');
    await route.fulfill({ status: 202, json: projects.map(project => ({ ...project, sync_status: 'pending' })) });
  });
  await page.route(/\/api\/projects\/[12]$/, route => route.fulfill({ json: { ...projects[Number(route.request().url().split('/').pop()) - 1], last_synced_at: '2026-12-06T18:00:00Z' } }));
  await page.goto('/');
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByLabel('Buscar proyectos').fill('repo-1');
  const button = page.getByRole('button', { name: 'Sincronizar todos', exact: true });
  await button.click();
  await expect(button).toBeDisabled();
  const progress = page.getByRole('progressbar', { name: 'Progreso de sincronización' });
  await expect(progress).toHaveAttribute('max', '2');
  await expect(progress).toHaveAttribute('value', '0');
  await expect(page.getByRole('status', { name: 'Sincronización global' })).toContainText('2');
  expect(calls).toBe(1);
  await expect(button).toBeEnabled({ timeout: 10000 });
  await expect(progress).toHaveAttribute('value', '2');
  await expect(page.getByRole('status', { name: 'Sincronización global' })).toContainText('100%');
  await expect(page.getByLabel('Buscar proyectos')).toHaveValue('repo-1');
  await expect(page.locator('time[datetime="2026-12-06T18:00:00Z"]')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('progreso intermedio global con errores y reinicio al sincronizar de nuevo', async ({ page }) => {
  let finish = false;
  await page.route('**/api/projects/sync', route => route.fulfill({ status: 202, json: projects.map(project => ({ ...project, sync_status: 'pending' })) }));
  await page.route(/\/api\/projects\/[12]$/, route => {
    const id = Number(route.request().url().split('/').pop());
    return route.fulfill({ json: { ...projects[id - 1], sync_status: id === 1 ? 'ready' : finish ? 'error' : 'syncing', sync_error: id === 2 && finish ? 'Fallo de prueba' : null } });
  });
  await page.goto('/');
  await page.getByLabel('Buscar proyectos').fill('repo-1');
  const button = page.getByRole('button', { name: 'Sincronizar todos', exact: true });
  const progress = page.getByRole('progressbar', { name: 'Progreso de sincronización' });
  const status = page.getByRole('status', { name: 'Sincronización global' });
  await button.click();
  await expect(progress).toHaveAttribute('value', '1', { timeout: 10000 });
  await expect(status).toContainText('50%');
  await expect(page.getByText('En curso: repo-2', { exact: true })).toBeVisible();
  finish = true;
  await expect(button).toBeEnabled({ timeout: 10000 });
  await expect(progress).toHaveAttribute('value', '2');
  await expect(status).toContainText('Finalizada con errores');
  await expect(status).toContainText('Correctos: 1 · Errores: 1');
  await expect(status).toContainText('100%');
  await button.click();
  await expect(progress).toHaveAttribute('value', '0');
  await expect(status).toContainText('0%');
});

test('un error al solicitar sincronización permite reintentar sin abandonar el catálogo', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/projects/sync', route => {
    calls++;
    return route.fulfill(calls === 1 ? { status: 503, json: { detail: 'Servicio temporalmente no disponible' } } : { status: 202, json: projects });
  });
  await page.goto('/');
  const button = page.getByRole('button', { name: 'Sincronizar todos', exact: true });
  await button.click();
  await expect(page.getByRole('alert')).toContainText('Servicio temporalmente no disponible');
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(calls).toBe(2);
});
