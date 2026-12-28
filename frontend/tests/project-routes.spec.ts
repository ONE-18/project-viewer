import { expect, test } from '@playwright/test';

const project = { id: 7, name: 'Mi proyecto ñ #?%/uno', repo_url: 'https://github.com/team/repo', default_branch: 'main', sync_status: 'ready', sync_error: null, last_synced_at: null };
const legacyPath = `/projects/${encodeURIComponent(project.name)}`;
const path = "/projects/7/mi-proyecto-n-uno";
test.beforeEach(async ({ page }) => {
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', route => route.fulfill({ json: [project] }));
  await page.route('**/api/projects/7/graph?*', route => route.fulfill({ json: { commits: [], branches: ['main'], tags: [], truncated: false } }));
});
test('real project link opens clean canonical URL and survives reload and history', async ({ page }) => {
  await page.goto('/');
  const link = page.getByRole('link', { name: `Abrir proyecto ${project.name}`, exact: true });
  await expect(link).toHaveAttribute('href', path);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Tareas', exact: true }).click();
  await page.goBack();
  await expect(page.getByRole('tab', { name: 'Historial', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect(page.getByRole('region', { name: 'Catálogo de proyectos' })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('tab', { name: 'Historial', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.goForward();
  await expect(page.getByRole('tab', { name: 'Tareas', exact: true })).toHaveAttribute('aria-selected', 'true');
});

for (const invalid of ['/projects', '/projects/', '/projects/a/b', '/projects/%ZZ', '/projects/%E0%A4%A', '/projects/missing']) {
  test(`invalid or missing route ${invalid} never selects another project`, async ({ page }) => {
    // Vite rejects malformed escapes before SPA fallback; the production shell
    // is served by FastAPI (covered in test_static.py).
    if (invalid.includes('%')) await page.route('**/projects/**', async route => {
      if (route.request().isNavigationRequest()) {
        const response = await page.request.get('/');
        await route.fulfill({ response });
      } else await route.continue();
    });
    await page.goto(invalid);
    await expect(page.getByRole('alert')).toContainText(/no válido|No se ha encontrado/);
    await expect(page.getByRole('region', { name: 'Historial del proyecto' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
    expect(new URL(page.url()).pathname).toBe('/');
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}
test('duplicate exact names are ambiguous, never resolved by ID', async ({ page }) => {
  await page.route('**/api/projects', route => route.fulfill({ json: [project, { ...project, id: 8 }] }));
  await page.goto(legacyPath);
  await expect(page.getByRole('alert')).toContainText('ambiguo');
  await expect(page.getByRole('region', { name: 'Historial del proyecto' })).toHaveCount(0);
});
test('password login retains destination without loading private projects before login', async ({ page }) => {
  let loggedIn = false;
  let privateReads = 0;
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated: loggedIn, auth_required: true } }));
  await page.route('**/api/login', route => { loggedIn = true; return route.fulfill({ json: { ok: true } }); });
  await page.route('**/api/projects', route => { privateReads++; return route.fulfill({ json: [project] }); });
  await page.route('**/api/projects/7/notes', route => route.fulfill({ json: [] }));
  await page.goto(path + '?tab=notes');
  await expect(page.getByRole('heading', { name: 'Accede a tu espacio' })).toBeVisible();
  expect(privateReads).toBe(0);
  await page.getByLabel('Contraseña', { exact: true }).fill('test-only');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(path);
  expect(new URL(page.url()).searchParams.get('tab')).toBe('notes');
  await expect(page.getByRole('tab', { name: 'Notas', exact: true })).toHaveAttribute('aria-selected', 'true');
});

