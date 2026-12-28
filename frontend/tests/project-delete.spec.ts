import { expect, test, type Page } from '@playwright/test';

async function setup(page: Page, fail = false) {
  let projects = [{ id: 1, name: 'Original', description: '', repo_url: null, default_branch: null, last_synced_at: null, sync_status: 'not_configured', sync_error: null }];
  const deletes: string[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'DELETE') {
      deletes.push(path);
      if (fail) return route.fulfill({ status: 409, json: { detail: 'Sincronización en curso; inténtalo cuando termine' } });
      projects = [];
      return route.fulfill({ status: 204 });
    }
    const json = path === '/api/session' ? { authenticated: true, auth_required: false }
      : path === '/api/projects' ? projects
        : path.endsWith('/goal-order') ? { mode: 'created_desc', revision: 0, goal_ids: [] } : [];
    return route.fulfill({ json });
  });
  return deletes;
}

test('deletes a project only after confirmation and returns to the catalog', async ({ page }) => {
  const deletes = await setup(page);
  await page.goto('/projects/Original?tab=goals');
  const button = page.getByRole('button', { name: 'Eliminar proyecto', exact: true });
  page.once('dialog', dialog => void dialog.dismiss());
  await button.click();
  expect(deletes).toEqual([]);
  page.once('dialog', dialog => { expect(dialog.message()).toContain('«Original»'); void dialog.accept(); });
  await button.click();
  await expect(page.getByRole('heading', { name: 'Todavía no hay proyectos' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(deletes).toEqual(['/api/projects/1']);
});

test('keeps the project and shows the reason when deletion fails', async ({ page }) => {
  await setup(page, true);
  await page.goto('/projects/Original?tab=goals');
  page.once('dialog', dialog => void dialog.accept());
  await page.getByRole('button', { name: 'Eliminar proyecto', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Sincronización en curso');
  await expect(page.getByRole('heading', { name: 'Original', exact: true })).toBeVisible();
});
