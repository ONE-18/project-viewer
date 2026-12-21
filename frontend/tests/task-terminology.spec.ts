import { expect, test } from '@playwright/test';

test('Tareas changes labels without rewriting human content, goal routes or target dates', async ({ page }) => {
  const goal = { id: 61, project_id: 1, title: 'Objetivo histórico del usuario', description: 'Los objetivos originales se conservan.', status: 'pending', target_date: '2027-01-01', milestone_id: null, completion_commit_sha: null };
  const writes: string[] = [];
  await page.route('**/api/**', route => {
    const request = route.request();
    if (request.method() !== 'GET') { writes.push(request.method()); return route.abort(); }
    const path = new URL(request.url()).pathname;
    const json = path === '/api/session' ? { authenticated: true, auth_required: false }
      : path === '/api/projects' ? [{ id: 1, name: 'terminology', description: '', repo_url: null, default_branch: null, last_synced_at: null, sync_status: 'not_configured', sync_error: null }]
        : path.endsWith('/goal-order') ? { mode: 'manual', revision: 0, goal_ids: [61] }
          : path.endsWith('/goals') ? [goal] : [];
    return route.fulfill({ json });
  });
  await page.goto('/projects/terminology?tab=goals');
  await expect(page.getByRole('tab', { name: 'Tareas', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Tareas', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nueva tarea', exact: true })).toBeVisible();
  await expect(page.getByLabel('Orden de tareas')).toHaveValue('manual');
  await expect(page.getByText('Tarea #61', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: goal.title, exact: true })).toBeVisible();
  await page.getByText('Descripción', { exact: true }).click();
  await expect(page.getByText(goal.description, { exact: true })).toBeVisible();
  await expect(page.getByText('Fecha objetivo:', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await expect(page.getByText('Tarea #61', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Editar tarea', exact: true }).click();
  await expect(page.getByRole('form', { name: 'Formulario de tarea' })).toBeVisible();
  await expect(page.getByLabel('Título', { exact: true })).toHaveValue(goal.title);
  await expect(page.getByLabel('Fecha objetivo', { exact: true })).toHaveValue(goal.target_date);
  expect(new URL(page.url()).searchParams.get('tab')).toBe('goals');
  expect(writes).toEqual([]);
});
