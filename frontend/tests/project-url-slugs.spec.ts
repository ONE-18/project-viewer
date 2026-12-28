import { expect, test, type Page } from '@playwright/test';

const base = { description: '', repo_url: null, default_branch: null, last_synced_at: null, sync_status: 'not_configured', sync_error: null };
const projects = [
  { ...base, id: 1, name: 'Hola Mundo' },
  { ...base, id: 2, name: 'Hola-Mundo' },
  { ...base, id: 3, name: 'Hola  Mundo' },
  { ...base, id: 4, name: '中文 空间' },
  { ...base, id: 5, name: 'project-viewer' },
];
async function setup(page: Page) {
  const rows = [...projects];
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/projects' && request.method() === 'POST') {
      const created = { ...base, ...request.postDataJSON(), id: 6 };
      rows.push(created);
      return route.fulfill({ status: 201, json: created });
    }
    expect(request.method()).toBe('GET');
    const json = path === '/api/session' ? { authenticated: true, auth_required: false }
      : path === '/api/projects' ? rows
        : path.endsWith('/goal-order') ? { mode: 'created_desc', revision: 0, goal_ids: [] } : [];
    return route.fulfill({ json });
  });
}

test('catalog links have no spaces, preserve clean URLs and disambiguate equal slugs', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Abrir proyecto Hola-Mundo', exact: true })).toHaveAttribute('href', '/projects/Hola-Mundo');
  await expect(page.getByRole('link', { name: 'Abrir proyecto 中文 空间', exact: true })).toHaveAttribute('href', '/projects/4/proyecto');
  await expect(page.getByRole('link', { name: 'Abrir proyecto project-viewer', exact: true })).toHaveAttribute('href', '/projects/project-viewer');
  const first = page.locator('a[href="/projects/1/hola-mundo"]');
  const second = page.locator('a[href="/projects/3/hola-mundo"]');
  await expect(first).toHaveCount(1);
  await expect(second).toHaveCount(1);
  expect(await page.locator('.catalog-project').evaluateAll(links => links.every(link => !/\s|%20/i.test(link.getAttribute('href')!)))).toBe(true);
  await second.click();
  await expect(page).toHaveURL(/\/projects\/3\/hola-mundo$/);
  expect(await page.title()).toBe('Hola Mundo - PV'); // HTML title collapses whitespace.
  expect(await page.locator('.project-toolbar h3').textContent()).toBe('Hola  Mundo');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Nueva tarea', exact: true })).toBeVisible();
});

test('legacy links normalize once with route controls, query and fragment preserved', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await page.goto('/projects/Hola%20Mundo?tab=bad&tab=goals&view=bad&view=kanban&keep=1#anchor');
  await expect(page).toHaveURL(/\/projects\/1\/hola-mundo\?tab=goals&view=list&keep=1#anchor$/);
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await expect(page).toHaveURL(/view=kanban&keep=1#anchor$/);
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Lista', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(page.getByRole('region', { name: 'Catálogo de proyectos', exact: true })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\/projects\/1\/hola-mundo\?tab=goals&view=list&keep=1#anchor$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Hola Mundo', exact: true })).toBeVisible();
});

test('stale slugs resolve by exact ID and invalid IDs never select another project', async ({ page }) => {
  await setup(page);
  await page.goto('/projects/1/anterior?tab=notes&keep=2#note');
  await expect(page).toHaveURL(/\/projects\/1\/hola-mundo\?tab=notes&keep=2#note$/);
  await expect(page.getByRole('tab', { name: 'Notas', exact: true })).toHaveAttribute('aria-selected', 'true');
  for (const path of ['/projects/999/hola-mundo', '/projects/01/hola-mundo', '/projects/1/too/many']) {
    await page.goto(path);
    await expect(page.getByRole('alert')).toContainText(/no válido|No se ha encontrado/);
    await expect(page.getByRole('region', { name: 'Historial del proyecto' })).toHaveCount(0);
  }
});

test('creating a project with spaces uses its clean URL without changing the name', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  const form = page.getByRole('form', { name: 'Proyecto sin repositorio', exact: true });
  await form.getByLabel('Nombre del proyecto').fill('Idea / alcance');
  await form.getByRole('button', { name: 'Crear sin repositorio', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/6\/idea-alcance$/);
  await expect(page.getByRole('heading', { name: 'Idea / alcance', exact: true })).toBeVisible();
});
