import { expect, test } from '@playwright/test';

const project = { id: 7, name: 'Mi proyecto ñ #?%/uno', repo_url: 'https://github.com/team/repo', default_branch: 'main', sync_status: 'ready', sync_error: null, last_synced_at: null };
const second = { ...project, id: 8, name: 'Otro <proyecto> & "equipo"' };
const path = `/projects/${encodeURIComponent(project.name)}`;

test.beforeEach(async ({ page }) => {
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', route => route.fulfill({ json: [project, second] }));
  await page.route('**/api/projects/*/graph?*', route => route.fulfill({ json: { commits: [], branches: ['main'], tags: [], truncated: false } }));
});

test('title follows the selected project, reload, catalog and browser history', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Project Viewer');
  await page.getByRole('link', { name: `Abrir proyecto ${project.name}`, exact: true }).click();
  await expect(page).toHaveTitle(`${project.name} — Project Viewer`);
  await page.reload();
  await expect(page).toHaveTitle(`${project.name} — Project Viewer`);
  await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
  await expect(page).toHaveTitle('Project Viewer');
  await page.getByRole('link', { name: `Abrir proyecto ${second.name}`, exact: true }).click();
  await expect(page).toHaveTitle(`${second.name} — Project Viewer`);
  await page.goBack();
  await expect(page).toHaveTitle('Project Viewer');
  await page.goBack();
  await expect(page).toHaveTitle(`${project.name} — Project Viewer`);
  await page.goForward();
  await expect(page).toHaveTitle('Project Viewer');
  await page.goForward();
  await expect(page).toHaveTitle(`${second.name} — Project Viewer`);
});

test('direct project title waits for login and resets after logout', async ({ page }) => {
  let authenticated = false;
  let privateReads = 0;
  await page.route('**/api/session', route => route.fulfill({ json: { authenticated, auth_required: true } }));
  await page.route('**/api/projects', route => { privateReads++; return route.fulfill({ json: [project] }); });
  await page.route('**/api/login', route => { authenticated = true; return route.fulfill({ json: { ok: true } }); });
  await page.route('**/api/logout', route => { authenticated = false; return route.fulfill({ status: 204 }); });
  await page.goto(path);
  await expect(page.getByRole('heading', { name: 'Accede a tu espacio' })).toBeVisible();
  await expect(page).toHaveTitle('Project Viewer');
  expect(privateReads).toBe(0);
  await page.getByLabel('Contraseña', { exact: true }).fill('test-only');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveTitle(`${project.name} — Project Viewer`);
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Accede a tu espacio' })).toBeVisible();
  await expect(page).toHaveTitle('Project Viewer');
  expect(new URL(page.url()).pathname).toBe(path);
});

test('missing and ambiguous project names retain the application title', async ({ page }) => {
  await page.goto(path);
  await expect(page).toHaveTitle(`${project.name} — Project Viewer`);
  await page.evaluate(() => { window.history.pushState(null, '', '/projects/missing'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByRole('alert')).toContainText('No se ha encontrado');
  await expect(page).toHaveTitle('Project Viewer');
  await page.route('**/api/projects', route => route.fulfill({ json: [project, { ...project, id: 9 }] }));
  await page.goto(path);
  await expect(page.getByRole('alert')).toContainText('ambiguo');
  await expect(page).toHaveTitle('Project Viewer');
});
