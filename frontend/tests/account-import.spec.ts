import { expect, test, type Page } from '@playwright/test';

const repositories = [
  { url: 'https://github.com/cuenta/uno', full_name: 'cuenta/uno', private: false, added: false },
  { url: 'https://github.com/cuenta/privado', full_name: 'cuenta/privado', private: true, added: false },
  { url: 'https://github.com/cuenta/existente', full_name: 'cuenta/existente', private: false, added: true },
];
const preview = { confirmation_id: 'confirmation-1', account: 'cuenta', total: 3, to_add: 2, already_added: 1, private_count: 1, repositories };
const panelName = 'Confirmar importación de cuenta';
async function setup(page: Page) {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [] }));
}
async function analyze(page: Page, url = 'https://github.com/cuenta/') {
  await page.getByLabel('URL de GitHub').fill(url);
  await page.getByRole('button', { name: 'Añadir proyecto', exact: true }).click();
}

test('solo la confirmación explícita incorpora todos, selecciona el primero y sondea cada pending', async ({ page }) => {
  await setup(page);
  const projects = repositories.slice(0, 2).map((repo, index) => ({ id: index + 1, name: repo.full_name, repo_url: repo.url, default_branch: null, last_synced_at: null, sync_status: 'pending', sync_error: null }));
  const reads = new Set<string>();
  let imports = 0;
  await page.route('**/api/github/account-preview', r => r.fulfill({ json: preview }));
  await page.route('**/api/github/account-import', async r => {
    imports++;
    expect(r.request().method()).toBe('POST');
    expect(r.request().postDataJSON()).toEqual({ confirmation_id: 'confirmation-1' });
    await new Promise(resolve => setTimeout(resolve, 150));
    return r.fulfill({ json: { created: 2, skipped: 1, projects } });
  });
  await page.route(/\/api\/projects\/[12]$/, r => {
    const id = r.request().url().split('/').at(-1)!;
    reads.add(id);
    return r.fulfill({ json: { ...projects[Number(id) - 1], sync_status: 'ready' } });
  });
  await page.route('**/api/projects/*/graph?*', r => r.fulfill({ json: { commits: [], branches: [], tags: [], truncated: false } }));
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await analyze(page, 'https://github.com/cuenta');
  const panel = page.getByRole('region', { name: panelName });
  await expect(panel).toBeVisible();
  expect(imports).toBe(0);
  await panel.getByRole('button', { name: 'Confirmar importación', exact: true }).evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect(page.getByRole('status').filter({ hasText: 'Creados: 2' })).toContainText('Omitidos: 1');
  await expect(page.getByLabel('Proyecto', { exact: true })).toHaveValue('1');
  await expect(page.getByLabel('Proyecto', { exact: true }).getByRole('option')).toHaveCount(2);
  await expect(panel).toHaveCount(0);
  await expect.poll(() => [...reads].sort()).toEqual(['1', '2']);
  expect(imports).toBe(1);
});

test('rechaza credenciales, puertos incluso 443, query y fragment sin solicitudes', async ({ page }) => {
  await setup(page);
  const posts: string[] = [];
  page.on('request', r => { if (r.method() === 'POST') posts.push(r.url()); });
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  for (const url of ['https://user:pass@github.com/cuenta', 'https://github.com:443/cuenta', 'https://github.com:8443/cuenta', 'https://github.com/cuenta?q=1', 'https://github.com/cuenta?', 'https://github.com/cuenta#repo', 'https://github.com/cuenta#', 'https://github.com.evil.test/cuenta']) {
    await analyze(page, url);
    await expect(page.getByRole('alert')).toContainText('Introduce una URL');
  }
  expect(posts).toEqual([]);
});

test('409 de confirmación caducada elimina preview y pide volver a analizar sin cambios', async ({ page }) => {
  await setup(page);
  await page.route('**/api/github/account-preview', r => r.fulfill({ json: preview }));
  await page.route('**/api/github/account-import', r => r.fulfill({ status: 409, json: { detail: 'Confirmation expired' } }));
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await analyze(page);
  await page.getByRole('button', { name: 'Confirmar importación', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText(/volver a analizar/i);
  await expect(page.getByRole('region', { name: panelName })).toHaveCount(0);
  await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
  await analyze(page);
  await expect(page.getByRole('region', { name: panelName })).toBeVisible();
});

test('editar la URL invalida la confirmación anterior', async ({ page }) => {
  await setup(page);
  const posts: string[] = [];
  page.on('request', r => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname); });
  await page.route('**/api/github/account-preview', r => r.fulfill({ json: preview }));
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await analyze(page);
  await expect(page.getByRole('region', { name: panelName })).toBeVisible();
  await page.getByLabel('URL de GitHub').fill('https://github.com/otra');
  await expect(page.getByRole('region', { name: panelName })).toHaveCount(0);
  expect(posts).toEqual(['/api/github/account-preview']);
});

test('bloquea doble envío del análisis y no permite confirmar si no hay nuevos', async ({ page }) => {
  await setup(page);
  let previews = 0;
  await page.route('**/api/github/account-preview', async r => {
    previews++;
    await new Promise(resolve => setTimeout(resolve, 100));
    return r.fulfill({ json: { ...preview, to_add: 0, already_added: 3 } });
  });
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await page.getByLabel('URL de GitHub').fill('https://github.com/cuenta');
  await page.getByRole('button', { name: 'Añadir proyecto', exact: true }).evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect(page.getByRole('button', { name: 'Confirmar importación', exact: true })).toBeDisabled();
  expect(previews).toBe(1);
});

test('error al volver a analizar no deja una confirmación antigua utilizable', async ({ page }) => {
  await setup(page);
  let previews = 0;
  await page.route('**/api/github/account-preview', r => r.fulfill(++previews === 1 ? { json: preview } : { status: 502, json: { detail: 'GitHub no disponible' } }));
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await analyze(page);
  await expect(page.getByRole('region', { name: panelName })).toBeVisible();
  await page.getByRole('button', { name: 'Añadir proyecto', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('GitHub no disponible');
  await expect(page.getByRole('region', { name: panelName })).toHaveCount(0);
  await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
});

test('analiza una cuenta con slash sin importar y cancelar no cambia proyectos', async ({ page }) => {
  await setup(page);
  const writes: string[] = [];
  page.on('request', r => { if (r.method() === 'POST') writes.push(new URL(r.url()).pathname); });
  await page.route('**/api/github/account-preview', r => {
    expect(r.request().method()).toBe('POST');
    expect(r.request().postDataJSON()).toEqual({ url: 'https://github.com/cuenta/' });
    return r.fulfill({ json: preview });
  });
  await page.goto('/');
  await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
  await analyze(page);
  const panel = page.getByRole('region', { name: panelName });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('cuenta');
  for (const text of ['Total: 3', 'Por añadir: 2', 'Ya añadidos: 1', 'Privados: 1']) await expect(panel).toContainText(text);
  await expect(panel).toContainText(/visibles.*token/i);
  await expect(panel).toContainText(/descargas.*cola/i);
  await expect(panel.getByRole('listitem')).toHaveCount(3);
  await expect(panel.getByText('cuenta/privado', { exact: true })).toBeVisible();
  await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
  expect(writes).toEqual(['/api/github/account-preview']);
  await panel.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByText('Todavía no hay proyectos')).toBeVisible();
  expect(writes).toEqual(['/api/github/account-preview']);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
});
