import { test, expect, type Page } from '@playwright/test';

const project = { id: 1, name: 'intro-test', repo_url: 'https://github.com/test/offline', sync_status: 'ready', sync_error: null, default_branch: 'main', last_synced_at: null };
async function setup(page: Page, empty = false) {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: empty ? [] : [project] }));
  await page.route('**/api/projects/1/graph?*', r => r.fulfill({ json: { commits: [], branches: ['main'], tags: [], truncated: false } }));
}
async function expectCatalogIntro(page: Page) {
  await expect(page.getByRole('heading', { name: 'Tus proyectos', exact: true })).toBeVisible();
  await expect(page.getByText('TU ESPACIO DE TRABAJO', { exact: true })).toBeVisible();
  await expect(page.getByText('Una mirada clara a lo que estás construyendo.', { exact: true })).toBeVisible();
}
async function expectProjectWithoutIntro(page: Page) {
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
  await expect(page.locator('.page-intro')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Tus proyectos', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Historial', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Project Viewer', exact: true })).toBeVisible();
}

test('la introducción pertenece al catálogo y desaparece en proyecto, recarga e historial', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await expectCatalogIntro(page);
  await page.getByRole('link', { name: `Abrir proyecto ${project.name}`, exact: true }).click();
  await expectProjectWithoutIntro(page);
  await page.reload();
  await expectProjectWithoutIntro(page);
  await page.goBack();
  await expectCatalogIntro(page);
  await page.goForward();
  await expectProjectWithoutIntro(page);
  await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
  await expectCatalogIntro(page);
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/projects/intro-test');
  await expectProjectWithoutIntro(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: '../.git/goal-40-project-intro/project-320.png', fullPage: true });
});

test('el catálogo vacío conserva la introducción y su estado vacío', async ({ page }) => {
  await setup(page, true);
  await page.goto('/');
  await expectCatalogIntro(page);
  await expect(page.getByRole('heading', { name: 'Todavía no hay proyectos', exact: true })).toBeVisible();
});
