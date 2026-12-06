import { expect, test, type Page } from '@playwright/test';

const repo = { id: 1, full_name: 'cuenta/privado', description: 'Repositorio privado', private: true, archived: false, default_branch: 'main', url: 'https://github.com/cuenta/privado', added: false };
async function setup(page: Page) {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [] }));
}

test('descubre sin importar, pagina y filtra alcance, privacidad y nombre solo en esta página', async ({ page }) => {
  await setup(page);
  const queries: URLSearchParams[] = [];
  const posts: string[] = [];
  page.on('request', r => { if (r.method() === 'POST') posts.push(r.url()); });
  await page.route('**/api/github/repos?*', r => {
    const query = new URL(r.request().url()).searchParams;
    queries.push(query);
    const current = Number(query.get('page'));
    return r.fulfill({ json: { repositories: [{ ...repo, full_name: current === 1 ? repo.full_name : 'cuenta/segundo' }], page: current, has_more: current === 1 } });
  });
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  expect(queries).toHaveLength(0);
  await page.getByRole('button', { name: 'Explorar mi GitHub' }).click();
  const panel = page.getByRole('region', { name: 'Repositorios de GitHub' });
  await expect(panel.getByText('cuenta/privado', { exact: true })).toBeVisible();
  expect(Object.fromEntries(queries[0])).toEqual({ page: '1', private_only: 'true', affiliation: 'owner' });
  await expect(panel.getByLabel('Solo privados')).toBeChecked();
  await expect(panel.getByRole('button', { name: 'Anterior', exact: true })).toBeDisabled();
  await panel.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await expect(panel.getByText('cuenta/segundo', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Siguiente', exact: true })).toBeDisabled();
  await panel.getByRole('button', { name: 'Anterior', exact: true }).click();
  await expect(panel.getByText('cuenta/privado', { exact: true })).toBeVisible();
  await panel.getByLabel('Alcance').selectOption('owner,collaborator,organization_member');
  await expect.poll(() => queries.at(-1)?.get('affiliation')).toBe('owner,collaborator,organization_member');
  await panel.getByLabel('Solo privados').uncheck();
  await expect.poll(() => queries.at(-1)?.get('private_only')).toBe('false');
  const count = queries.length;
  await panel.getByLabel('Filtrar nombre en esta página').fill('ausente');
  await expect(panel.getByText('Ningún nombre coincide en esta página.')).toBeVisible();
  expect(queries).toHaveLength(count);
  expect(posts).toEqual([]);
});

test('token no configurado 409 y error de red permiten reintentar sin datos ficticios', async ({ page }) => {
  await setup(page);
  let attempts = 0;
  await page.route('**/api/github/repos?*', r => {
    attempts++;
    if (attempts === 1) return r.fulfill({ status: 409, json: { detail: 'Token de GitHub no configurado en el servidor.' } });
    if (attempts === 2) return r.abort('failed');
    return r.fulfill({ json: { repositories: [], page: 1, has_more: false } });
  });
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await page.getByRole('button', { name: 'Explorar mi GitHub' }).click();
  const panel = page.getByRole('region', { name: 'Repositorios de GitHub' });
  await expect(panel.getByRole('alert')).toContainText('Token de GitHub no configurado');
  await expect(panel.locator('input[type="password"]')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Reintentar' }).click();
  await expect(panel.getByRole('alert')).toContainText(/conectar|fetch/i);
  await panel.getByRole('button', { name: 'Reintentar' }).click();
  await expect(panel.getByText('No hay repositorios para estos filtros.')).toBeVisible();
  await expect(panel.getByRole('listitem')).toHaveCount(0);
});

test('añade solo el seleccionado, selecciona el proyecto y activa el sondeo; added queda deshabilitado', async ({ page }) => {
  await setup(page);
  const posts: unknown[] = [];
  let reads = 0;
  const project = { id: 5, name: repo.full_name, repo_url: repo.url, default_branch: 'main', last_synced_at: null, sync_status: 'pending', sync_error: null };
  await page.route('**/api/github/repos?*', r => r.fulfill({ json: { repositories: [repo, { ...repo, id: 2, full_name: 'cuenta/existente', added: true }, { ...repo, id: 3, full_name: 'cuenta/no-elegido' }], page: 1, has_more: false } }));
  await page.route('**/api/projects', r => {
    if (r.request().method() === 'POST') { posts.push(r.request().postDataJSON()); return r.fulfill({ status: 201, json: project }); }
    return r.fulfill({ json: [] });
  });
  await page.route('**/api/projects/5', r => { reads++; return r.fulfill({ json: { ...project, sync_status: 'ready' } }); });
  await page.route('**/api/projects/5/graph?*', r => r.fulfill({ json: { commits: [], branches: ['main'], tags: [], truncated: false } }));
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await page.getByRole('button', { name: 'Explorar mi GitHub' }).click();
  const panel = page.getByRole('region', { name: 'Repositorios de GitHub' });
  await expect(panel.getByRole('listitem').filter({ hasText: 'cuenta/existente' }).getByRole('button', { name: 'Ya añadido' })).toBeDisabled();
  expect(posts).toEqual([]);
  const selected = panel.getByRole('listitem').filter({ hasText: repo.full_name });
  await selected.getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(selected.getByRole('button', { name: 'Ya añadido' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Volver a proyectos', exact: true })).toBeVisible();
  await expect(page.getByText('Esta rama no tiene commits disponibles.')).toBeVisible({ timeout: 8000 });
  expect(reads).toBeGreaterThan(0);
  expect(posts).toEqual([{ url: repo.url }]);
});

test('un duplicado 409 muestra ya añadido sin reintentar importar', async ({ page }) => {
  await setup(page);
  await page.route('**/api/github/repos?*', r => r.fulfill({ json: { repositories: [repo], page: 1, has_more: false } }));
  await page.route('**/api/projects', r => r.fulfill(r.request().method() === 'POST' ? { status: 409, json: { detail: 'El repositorio ya está añadido.' } } : { json: [] }));
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await page.getByRole('button', { name: 'Explorar mi GitHub' }).click();
  const panel = page.getByRole('region', { name: 'Repositorios de GitHub' });
  await panel.getByRole('button', { name: 'Añadir', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('ya está añadido');
  await expect(panel.getByRole('button', { name: 'Ya añadido' })).toBeDisabled();
});

test('panel móvil no desborda con nombres largos y conserva controles accesibles', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await setup(page);
  await page.route('**/api/github/repos?*', r => r.fulfill({ json: { repositories: [{ ...repo, full_name: `cuenta/${'repositorio'.repeat(20)}`, archived: true }], page: 1, has_more: false } }));
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await page.getByRole('button', { name: 'Explorar mi GitHub' }).click();
  const panel = page.getByRole('region', { name: 'Repositorios de GitHub' });
  await expect(panel.getByText(/Archivado/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(panel.getByRole('button', { name: 'Añadir', exact: true })).toBeVisible();
  await panel.getByLabel('Alcance').selectOption('owner,collaborator,organization_member');
  await expect(panel.getByLabel('Alcance')).toHaveValue('owner,collaborator,organization_member');
});
