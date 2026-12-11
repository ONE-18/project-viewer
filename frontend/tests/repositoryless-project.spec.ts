import { expect, test } from '@playwright/test';

for (const width of [320, 1440]) {
  test(`crear idea y usar planificación sin Git a ${width}px`, async ({ page }, info) => {
    const projects: object[] = [];
    let submitted: unknown;
    const gitCalls: string[] = [];
    await page.setViewportSize({ width, height: 900 });
    await page.route('**/api/**', async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === '/api/session') return route.fulfill({ json: { authenticated: true, auth_required: false } });
      if (path === '/api/projects') {
        if (request.method() === 'POST') {
          submitted = request.postDataJSON();
          const body = request.postDataJSON();
          const project = { id: 1, name: body.name.trim(), description: body.description, repo_url: null, sync_status: 'not_configured', sync_error: null, default_branch: null, last_synced_at: null };
          projects.push(project);
          return route.fulfill({ status: 201, json: project });
        }
        return route.fulfill({ json: projects });
      }
      if (/\/(graph|tags|sync|commits)(\/|$)/.test(path)) gitCalls.push(path);
      if (path.endsWith('/goal-order')) return route.fulfill({ json: { mode: 'created_desc', revision: 0, goal_ids: [] } });
      if (/\/(goals|milestones|notes)$/.test(path)) return route.fulfill({ json: [] });
      return route.fulfill({ status: 404, json: { detail: 'Unexpected request' } });
    });
    await page.goto('/');
    await page.getByRole('banner').getByRole('button', { name: 'Añadir proyectos', exact: true }).click();
    await page.getByLabel('Nombre del proyecto').fill('Idea / alcance');
    await page.getByLabel('Idea y alcance').fill('Planificar antes de crear Git');
    await page.getByRole('button', { name: 'Crear sin repositorio', exact: true }).click();
    await expect(page).toHaveURL(/\/projects\/Idea%20%2F%20alcance$/);
    await expect(page.getByRole('tab', { name: 'Objetivos', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'Nuevo objetivo', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Historial', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Sincronizar', exact: true })).toHaveCount(0);
    await expect(page.getByText('Planificar antes de crear Git', { exact: true })).toBeVisible();
    expect(submitted).toEqual({ name: 'Idea / alcance', description: 'Planificar antes de crear Git' });
    await page.getByRole('tab', { name: 'Hitos', exact: true }).click();
    await page.getByRole('button', { name: 'Nuevo hito', exact: true }).click();
    await expect(page.getByLabel('Tag existente')).toHaveCount(0);
    await page.getByRole('tab', { name: 'Notas', exact: true }).click();
    await page.getByRole('button', { name: 'Nueva nota', exact: true }).click();
    await expect(page.getByLabel('Tipo de enlace').locator('option')).toHaveText(['Sin enlace', 'Hito', 'Objetivo']);
    await page.getByRole('tab', { name: 'Resumen', exact: true }).click();
    await expect(page.getByRole('article', { name: 'Resumen del proyecto' })).toContainText('Planificar antes de crear Git');
    await page.reload();
    await expect(page.getByRole('button', { name: 'Nuevo objetivo', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Abrir proyecto Idea / alcance' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sincronizar todos', exact: true })).toBeDisabled();
    await page.getByLabel('Estado de sincronización').selectOption('not_configured');
    await expect(page.getByRole('link', { name: 'Abrir proyecto Idea / alcance' })).toBeVisible();
    expect(gitCalls).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('idea-catalog.png'), fullPage: true });
  });
}
