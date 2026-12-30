import { expect, test } from '@playwright/test';
import { openFirstProject } from './navigation';
const project = { id: 'p1', name: 'equipo/repo', repo_url: 'https://github.com/equipo/repo', default_branch: 'main', last_synced_at: null, sync_status: 'ready', sync_error: null };
const graph = { commits: [{ sha: 'abc1234', parents: [], author: 'Ana', email: 'ana@example.test', date: '2026-01-01', message: 'Inicio', refs: ['main'] }], branches: ['main'], tags: [], truncated: false };
test.beforeEach(async ({ page }) => {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project] }));
  await page.route('**/api/projects/p1/graph?*', r => r.fulfill({ json: graph }));
});
test('alta valida GitHub HTTPS y sondea pending/syncing antes de cargar el grafo', async ({ page }) => {
  let created = false;
  let reads = 0;
  await page.route('**/api/projects', route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ url: 'https://github.com/equipo/repo' });
      created = true;
      return route.fulfill({ status: 201, json: { ...project, sync_status: 'pending' } });
    }
    return route.fulfill({ json: created ? [{ ...project, sync_status: reads > 1 ? 'ready' : 'syncing' }] : [] });
  });
  await page.route('**/api/projects/p1', route => {
    reads++;
    return route.fulfill({ json: { ...project, sync_status: reads > 1 ? 'ready' : 'syncing' } });
  });
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await page.getByLabel('URL de GitHub').fill('https://github.com.evil.test/equipo/repo');
  await page.getByRole('button', { name: 'Añadir proyecto', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('https://github.com/');
  expect(created).toBe(false);
  await page.getByLabel('URL de GitHub').fill('https://github.com/equipo/repo');
  await page.getByRole('button', { name: 'Añadir proyecto', exact: true }).click();
  await expect(page.getByRole('status')).toContainText(/Pendiente|Sincronizando/);
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible({ timeout: 10000 });
  expect(reads).toBeGreaterThanOrEqual(2);
});
test('sincroniza manualmente, muestra error y permite reintentar', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/projects/p1/sync', route => {
    expect(route.request().method()).toBe('POST');
    attempts++;
    return route.fulfill({ status: 202, json: { ...project, sync_status: 'syncing' } });
  });
  await page.route('**/api/projects/p1', route => route.fulfill({ json: attempts === 1 ? { ...project, sync_status: 'error', sync_error: 'GitHub no disponible' } : project }));
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await openFirstProject(page);
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible();
  await page.getByRole('button', { name: 'Sincronizar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('GitHub no disponible');
  await page.getByRole('button', { name: 'Reintentar sincronización' }).click();
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible({ timeout: 10000 });
  expect(attempts).toBe(2);
});
test('un 409 del grafo espera al proyecto y vuelve a cargar sin estado vacío', async ({ page }) => {
  let graphs = 0;
  await page.route('**/api/projects/p1/graph?*', route => {
    graphs++;
    return route.fulfill(graphs === 1 ? { status: 409, json: { detail: 'Sincronización en curso' } } : { json: graph });
  });
  await page.route('**/api/projects/p1', route => route.fulfill({ json: project }));
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await openFirstProject(page);
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible({ timeout: 10000 });
  expect(graphs).toBe(2);
  await expect(page.getByText('Todavía no hay proyectos')).toHaveCount(0);
});

test('mantiene el historial visible mientras actualiza y si falla', async ({ page }) => {
  const synced = { ...project, last_synced_at: '2026-01-01T00:00:00Z' };
  let attempted = false;
  await page.route('**/api/projects', r => r.fulfill({ json: [synced] }));
  await page.route('**/api/projects/p1/sync', r => { attempted = true; return r.fulfill({ status: 202, json: { ...synced, sync_status: 'syncing' } }); });
  let finish = false;
  await page.route('**/api/projects/p1', r => r.fulfill({ json: !attempted ? synced : { ...synced, sync_status: finish ? 'error' : 'syncing', sync_error: finish ? 'GitHub no disponible' : null } }));
  await page.goto('/');
  await openFirstProject(page);
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible();
  await page.getByRole('button', { name: 'Sincronizar', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Se muestra el historial ya descargado' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible();
  finish = true;
  await expect(page.getByRole('alert')).toContainText('GitHub no disponible', { timeout: 10000 });
  await expect(page.getByRole('img', { name: 'Grafo de commits' })).toBeVisible();
});
