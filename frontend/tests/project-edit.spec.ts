import { expect, test, type Page } from '@playwright/test';

async function setup(page: Page, repository: string | null, fail = false) {
  let project = { id: 1, name: 'Original', description: 'Descripción inicial', repo_url: repository, default_branch: null, last_synced_at: null, sync_status: repository ? 'error' : 'not_configured', sync_error: repository ? 'Sin Git en fixture' : null };
  const patches: Record<string, string>[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/projects/1' && request.method() === 'PATCH') {
      const body = request.postDataJSON();
      patches.push(body);
      if (fail) return route.fulfill({ status: 409, json: { detail: 'Ya existe un proyecto con ese nombre' } });
      project = { ...project, ...body };
      return route.fulfill({ json: project });
    }
    expect(request.method()).toBe('GET');
    const json = path === '/api/session' ? { authenticated: true, auth_required: false }
      : path === '/api/projects' ? [project]
        : path === '/api/projects/1' ? project
          : path.endsWith('/goal-order') ? { mode: 'created_desc', revision: 0, goal_ids: [60] }
            : path.endsWith('/goals') ? [{ id: 60, project_id: 1, title: 'Tarea conservada', description: '', status: 'pending', target_date: null, milestone_id: null }] : [];
    return route.fulfill({ json });
  });
  return { patches, allowSave: () => { fail = false; } };
}

for (const repository of [null, 'https://github.com/test/offline.git']) {
  test(`edits project metadata and preserves route state and linked tasks ${repository ? 'with repository' : 'without repository'}`, async ({ page }) => {
    const state = await setup(page, repository);
    await page.goto('/projects/Original?tab=goals&view=kanban&keep=1#anchor');
    await page.getByRole('button', { name: 'Editar proyecto', exact: true }).click();
    const form = page.getByRole('form', { name: 'Editar proyecto', exact: true });
    await expect(form.getByLabel('Nombre del proyecto')).toHaveValue('Original');
    await expect(form.getByLabel('Descripción del proyecto')).toHaveValue('Descripción inicial');
    await form.getByLabel('Nombre del proyecto').fill('Nombre nuevo ñ');
    await form.getByLabel('Descripción del proyecto').fill('Descripción editada');
    await form.getByRole('button', { name: 'Guardar proyecto', exact: true }).click();
    await expect(form).toHaveCount(0);
    expect(state.patches).toEqual([{ name: 'Nombre nuevo ñ', description: 'Descripción editada' }]);
    await expect(page.getByRole('heading', { name: 'Nombre nuevo ñ', exact: true })).toBeVisible();
    await expect(page.getByText('Descripción editada', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Tarea conservada', exact: true })).toBeVisible();
    await expect(page).toHaveTitle('Nombre nuevo ñ - PV');
    expect(decodeURIComponent(new URL(page.url()).pathname)).toBe('/projects/1/nombre-nuevo-n');
    expect(new URL(page.url()).search).toBe('?tab=goals&view=kanban&keep=1');
    expect(new URL(page.url()).hash).toBe('#anchor');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Nombre nuevo ñ', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Volver a proyectos', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Abrir proyecto Nombre nuevo ñ', exact: true })).toHaveAttribute('href', '/projects/1/nombre-nuevo-n');
  });
}

test('retains failed drafts, cancels without writes and sends only changed description', async ({ page }) => {
  const state = await setup(page, null, true);
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/projects/Original?tab=goals');
  await page.getByRole('button', { name: 'Editar proyecto', exact: true }).click();
  const form = page.getByRole('form', { name: 'Editar proyecto', exact: true });
  await form.getByLabel('Nombre del proyecto').fill('Ocupado');
  await form.getByLabel('Descripción del proyecto').fill('Borrador');
  await form.getByRole('button', { name: 'Guardar proyecto', exact: true }).click();
  await expect(form.getByRole('alert')).toContainText('Ya existe un proyecto con ese nombre');
  await expect(form.getByLabel('Nombre del proyecto')).toHaveValue('Ocupado');
  await expect(form.getByLabel('Descripción del proyecto')).toHaveValue('Borrador');
  await form.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(state.patches).toHaveLength(1);
  await page.getByRole('button', { name: 'Editar proyecto', exact: true }).click();
  await expect(form.getByLabel('Nombre del proyecto')).toHaveValue('Original');
  await form.getByLabel('Descripción del proyecto').fill('');
  state.allowSave();
  await form.getByRole('button', { name: 'Guardar proyecto', exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(state.patches[1]).toEqual({ description: '' });
  expect(new URL(page.url()).pathname).toBe('/projects/Original');
  await page.getByRole('button', { name: 'Editar proyecto', exact: true }).click();
  await form.getByRole('button', { name: 'Guardar proyecto', exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(state.patches).toHaveLength(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const repository of [null, 'https://github.com/test/offline.git']) {
  test(`${repository ? 'changes' : 'adds'} the GitHub URL`, async ({ page }) => {
    const state = await setup(page, repository);
    await page.goto('/projects/Original?tab=goals');
    await page.getByRole('button', { name: 'Editar proyecto', exact: true }).click();
    const form = page.getByRole('form', { name: 'Editar proyecto', exact: true });
    await expect(form.getByLabel('URL de GitHub')).toHaveValue(repository ?? '');
    await form.getByLabel('URL de GitHub').fill('https://github.com/test/nuevo');
    await form.getByRole('button', { name: 'Guardar proyecto', exact: true }).click();
    await expect(form).toHaveCount(0);
    expect(state.patches).toEqual([{ repo_url: 'https://github.com/test/nuevo' }]);
    await expect(page.getByRole('link', { name: 'https://github.com/test/nuevo', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Historial', exact: true })).toBeVisible();
  });
}
