import { test, expect, type Page } from '@playwright/test';

const project = { id: 1, name: 'brand-home-test', description: '', repo_url: 'https://github.com/test/offline', sync_status: 'error', sync_error: 'Fixture sin Git', default_branch: null, last_synced_at: null };
async function setup(page: Page) {
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project] }));
  await page.route('**/api/projects/1', r => r.fulfill({ json: project }));
}
async function openProject(page: Page) {
  await page.goto('/projects/brand-home-test');
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
}
async function expectHome(page: Page) {
  await expect(page).toHaveURL(new URL('/', page.url()).href);
  await expect(page.getByRole('region', { name: 'Catálogo de proyectos', exact: true })).toBeVisible();
}

test('icono y nombre de la marca son enlace real al inicio, también con teclado y en móvil', async ({ page }) => {
  await setup(page);
  await openProject(page);
  const brand = page.getByRole('banner').getByRole('link', { name: 'Project Viewer', exact: true });
  await expect(brand).toHaveAttribute('href', '/');
  await brand.locator('.brand-mark').click();
  await expectHome(page);
  await openProject(page);
  await brand.getByRole('heading', { name: 'Project Viewer', exact: true }).click();
  await expectHome(page);
  await openProject(page);
  await brand.focus();
  await expect(brand).toBeFocused();
  await expect(brand).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expectHome(page);
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole('button', { name: 'Activar tema oscuro', exact: true }).click();
  await openProject(page);
  await brand.locator('.brand-mark').click();
  await expectHome(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(brand).toHaveCSS('text-decoration-line', 'none');
  await page.screenshot({ path: '../.git/goal-49-brand-home/home-dark-320.png', fullPage: true });
});

test('la marca también vuelve a la raíz desde login sin acceder a proyectos privados', async ({ page }) => {
  let privateReads = 0;
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: false, auth_required: true } }));
  await page.route('**/api/projects', r => { privateReads++; return r.fulfill({ json: [project] }); });
  await page.goto('/projects/brand-home-test');
  await expect(page.getByRole('heading', { name: 'Accede a tu espacio', exact: true })).toBeVisible();
  await page.getByRole('banner').getByRole('link', { name: 'Project Viewer', exact: true }).click();
  await expect(page).toHaveURL(new URL('/', page.url()).href);
  await expect(page.getByRole('heading', { name: 'Accede a tu espacio', exact: true })).toBeVisible();
  expect(privateReads).toBe(0);
});
