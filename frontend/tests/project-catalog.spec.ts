import { expect, test, type Page } from '@playwright/test';

const projects = [
  { id: 1, name: 'beta', repo_url: 'https://github.com/Equipo/beta', default_branch: 'main', sync_status: 'ready', sync_error: null, created_at: '2026-01-02T10:00:00Z', last_synced_at: '2026-02-01T10:00:00Z' },
  { id: 2, name: 'alfa', repo_url: 'https://github.com/equipo/alfa', default_branch: 'main', sync_status: 'error', sync_error: 'Fallo de prueba', created_at: '2026-01-03T10:00:00Z', last_synced_at: null },
  { id: 3, name: 'gamma', repo_url: 'https://github.com/Otra/gamma', default_branch: 'main', sync_status: 'ready', sync_error: null, last_synced_at: '2026-02-02T10:00:00Z' },
];
const catalog = (page: Page) => page.getByRole('region', { name: 'Catálogo de proyectos' });
const items = (page: Page) => catalog(page).getByRole('link', { name: /^Abrir proyecto / });
async function setup(page: Page) {
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', route => route.fulfill({ json: projects }));
  await page.route('**/api/projects/*/graph?*', route => route.fulfill({ json: { commits: [], branches: ['main'], tags: [], truncated: false } }));
}
test.beforeEach(async ({ page }) => setup(page));

test('mantiene el aspecto de tarjeta sin subrayado al usar enlaces', async ({ page }) => {
  await page.goto('/');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
    for (const view of ['Lista', 'Cuadrícula']) {
      await page.getByRole('button', { name: view, exact: true }).click();
      const link = items(page).first();
      await expect(link).toHaveAttribute('href', '/projects/alfa');
      const color = await catalog(page).evaluate(element => getComputedStyle(element).color);
      await expect(link).toHaveCSS('color', color);
      await expect(link).toHaveCSS('text-decoration-line', 'none');
      await link.hover();
      await expect(link).toHaveCSS('text-decoration-line', 'none');
      await link.focus();
      await expect(link).toBeFocused();
      await expect(link).toHaveCSS('text-decoration-line', 'none');
    }
  }
});

test('abre en catálogo con lista y último commit por defecto y sin selector Proyecto', async ({ page }) => {
  await page.route('**/api/projects', route => route.fulfill({ json: [
    { ...projects[0], last_commit_at: '2026-04-01T10:00:00Z' },
    { ...projects[1], last_commit_at: '2026-03-01T10:00:00Z' },
    { ...projects[2], last_commit_at: null },
  ] }));
  let graphRequests = 0;
  page.on('request', request => { if (request.url().includes('/graph?')) graphRequests++; });
  await page.goto('/');
  await expect(catalog(page)).toBeVisible();
  await expect(page.getByLabel('Ordenar por')).toHaveValue('commit_desc');
  await expect(page.getByRole('button', { name: 'Lista', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(items(page).first()).toHaveAttribute('href', '/projects/beta');
  await expect(items(page)).toHaveCount(3);
  expect(await items(page).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(['Abrir proyecto beta', 'Abrir proyecto alfa', 'Abrir proyecto gamma']);
  await expect(catalog(page).getByRole('status', { name: 'Resultados del catálogo' })).toContainText('3 de 3');
  await expect(page.getByRole('combobox', { name: 'Proyecto', exact: true })).toHaveCount(0);
  expect(graphRequests).toBe(0);
});

test('filtra cuentas sin distinguir mayúsculas, estado y búsqueda, con vacío recuperable', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Cuenta', { exact: true }).locator('option')).toHaveCount(3);
  await page.getByLabel('Cuenta', { exact: true }).selectOption('equipo');
  await expect(items(page)).toHaveCount(2);
  await page.getByLabel('Estado de sincronización').selectOption('ready');
  await expect(items(page)).toHaveCount(1);
  await expect(items(page).first()).toHaveAttribute('aria-label', 'Abrir proyecto beta');
  await page.getByLabel('Buscar proyectos').fill('NO EXISTE');
  await expect(page.getByText('No hay coincidencias', { exact: true })).toBeVisible();
  await expect(catalog(page).getByRole('status', { name: 'Resultados del catálogo' })).toContainText('0 de 3');
  await page.getByRole('button', { name: 'Limpiar filtros' }).click();
  await expect(items(page)).toHaveCount(3);
  await page.getByLabel('Buscar proyectos').fill('BETA');
  await expect(items(page)).toHaveCount(1);
});

test('ordena por nombre y fechas reales dejando las desconocidas al final', async ({ page }) => {
  await page.goto('/');
  for (const [sort, expected] of [
    ['name_desc', ['gamma', 'beta', 'alfa']],
    ['created_desc', ['alfa', 'beta', 'gamma']],
    ['synced_desc', ['gamma', 'beta', 'alfa']],
  ] as const) {
    await page.getByLabel('Ordenar por').selectOption(sort);
    expect(await items(page).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(expected.map(name => `Abrir proyecto ${name}`));
  }
  await expect(catalog(page).locator('time[datetime="2026-01-03T10:00:00Z"]')).toBeVisible();
  await expect(items(page).filter({ hasText: 'gamma' })).toContainText('Fecha no disponible');
  await expect(items(page).filter({ hasText: 'alfa' })).toContainText('Sin fecha de sincronización');
});

test('conserva búsqueda, filtros, orden y cuadrícula tras recargar y volver de un proyecto', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Buscar proyectos').fill('bet');
  await page.getByLabel('Cuenta', { exact: true }).selectOption('equipo');
  await page.getByLabel('Estado de sincronización').selectOption('ready');
  await page.getByLabel('Ordenar por').selectOption('synced_desc');
  await page.getByRole('button', { name: 'Cuadrícula', exact: true }).click();
  await page.reload();
  await expect(page.getByLabel('Buscar proyectos')).toHaveValue('bet');
  await expect(page.getByLabel('Cuenta', { exact: true })).toHaveValue('equipo');
  await expect(page.getByLabel('Estado de sincronización')).toHaveValue('ready');
  await expect(page.getByLabel('Ordenar por')).toHaveValue('synced_desc');
  await expect(page.getByRole('button', { name: 'Cuadrícula', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: 'Abrir proyecto beta', exact: true }).click();
  await expect(catalog(page)).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Proyecto', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
  await expect(page.getByLabel('Buscar proyectos')).toHaveValue('bet');
  await expect(items(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Cuadrícula', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Lista', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Lista', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('ordena por creación en GitHub y último commit sin confundir incorporación ni sincronización', async ({ page }) => {
  await page.route('**/api/projects', route => route.fulfill({ json: [
    { ...projects[0], repo_created_at: '2020-01-01T10:00:00Z', last_commit_at: '2026-03-01T10:00:00Z' },
    { ...projects[1], repo_created_at: '2010-01-01T10:00:00Z', last_commit_at: '2026-04-01T10:00:00Z' },
    { ...projects[2], repo_created_at: null, last_commit_at: null },
  ] }));
  await page.goto('/');
  for (const [label, expected] of [
    ['Creación en GitHub más reciente', ['beta', 'alfa', 'gamma']],
    ['Último commit más reciente', ['alfa', 'beta', 'gamma']],
  ] as const) {
    await page.getByLabel('Ordenar por').selectOption({ label });
    expect(await items(page).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(expected.map(name => `Abrir proyecto ${name}`));
    await page.reload();
    await expect(items(page)).toHaveCount(expected.length);
    expect(await items(page).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(expected.map(name => `Abrir proyecto ${name}`));
  }
  await expect(items(page).filter({ hasText: 'beta' }).locator('time[datetime="2020-01-01T10:00:00Z"]')).toBeVisible();
  await expect(items(page).filter({ hasText: 'alfa' }).locator('time[datetime="2026-04-01T10:00:00Z"]')).toBeVisible();
  await expect(items(page).filter({ hasText: 'gamma' })).toContainText('Fecha de creación no disponible');
  await expect(items(page).filter({ hasText: 'gamma' })).toContainText('Sin commits o pendiente de sincronizar');
});

for (const saved of ['{broken', JSON.stringify({ view: 'table', query: 42, account: null, status: 'invalid', sort: 'invalid' }), JSON.stringify({ view: 'list' })]) {
  test(`recupera preferencias corruptas ${saved}`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('project-viewer-catalog', value), saved);
    await page.goto('/');
    await expect(items(page)).toHaveCount(3);
    await expect(page.getByLabel('Buscar proyectos')).toHaveValue('');
    await expect(page.getByLabel('Ordenar por')).toHaveValue('commit_desc');
    await expect(page.getByRole('button', { name: 'Lista', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });
}

test('funciona cuando localStorage está bloqueado', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } });
  });
  await page.goto('/');
  await expect(items(page)).toHaveCount(3);
  await page.getByLabel('Buscar proyectos').fill('beta');
  await expect(items(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Cuadrícula', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cuadrícula', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

for (const width of [320, 1440]) {
  test(`catálogo sin desbordamiento en ambas vistas y temas a ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      for (const view of ['Lista', 'Cuadrícula']) {
        await page.getByRole('button', { name: view, exact: true }).click();
        await expect(items(page)).toHaveCount(3);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await items(page).first().focus();
        await expect(items(page).first()).toBeFocused();
      }
    }
  });
}

test('respeta el orden por nombre guardado explícitamente', async ({ page }) => {
  await page.route('**/api/projects', route => route.fulfill({ json: [
    { ...projects[0], last_commit_at: '2026-04-01T10:00:00Z' },
    { ...projects[1], last_commit_at: '2026-03-01T10:00:00Z' },
  ] }));
  await page.addInitScript(() => localStorage.setItem('project-viewer-catalog', JSON.stringify({ sort: 'name_asc' })));
  await page.goto('/');
  await expect(page.getByLabel('Ordenar por')).toHaveValue('name_asc');
  await expect(items(page).first()).toHaveAttribute('href', '/projects/alfa');
});
