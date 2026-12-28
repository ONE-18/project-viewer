import { expect, test, type Page } from '@playwright/test';

const goal = (id: number, title: string, milestone_id: number | null) => ({ id, project_id: 1, title, description: '', status: 'pending', target_date: null, milestone_id });

async function setup(page: Page) {
  const writes: unknown[] = [];
  const goals = [goal(1, 'Alfa uno', 5), goal(2, 'Suelta', null), goal(3, 'Alfa dos', 5)];
  let order = { mode: 'manual', revision: 1, goal_ids: [1, 2, 3] };
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PUT') {
      const body = request.postDataJSON();
      writes.push(body);
      order = { ...body, revision: 2 };
      return route.fulfill({ json: order });
    }
    const project = { id: 1, name: 'Original', description: '', repo_url: null, default_branch: null, last_synced_at: null, sync_status: 'not_configured', sync_error: null };
    const json = path === '/api/session' ? { authenticated: true, auth_required: false }
      : path === '/api/projects' ? [project]
        : path.endsWith('/goal-order') ? order
          : path.endsWith('/goals') ? goals
            : path.endsWith('/milestones') ? [{ id: 5, project_id: 1, version: 'v1', description: '', target_date: null, tag_name: null, total_goals: 2, completed_goals: 0, progress: 0 }] : [];
    return route.fulfill({ json });
  });
  return writes;
}

const titles = (page: Page) => page.locator('.goal-card h4');

test('filters by milestone in both views and keeps it in the URL', async ({ page }) => {
  await setup(page);
  await page.goto('/projects/Original?tab=goals&keep=1');
  const filter = page.getByRole('combobox', { name: 'Filtrar por hito' });
  await expect(titles(page)).toHaveText(['Alfa uno', 'Suelta', 'Alfa dos']);
  const orderBox = (await page.getByRole('combobox', { name: 'Orden de tareas' }).boundingBox())!;
  expect((await filter.boundingBox())!.y).toBe(orderBox.y);
  await filter.selectOption('5');
  await expect(titles(page)).toHaveText(['Alfa uno', 'Alfa dos']);
  await expect(page).toHaveURL(/keep=1&milestone=5/);
  await page.reload();
  await expect(filter).toHaveValue('5');
  await page.getByRole('button', { name: 'Kanban' }).click();
  await expect(titles(page)).toHaveText(['Alfa uno', 'Alfa dos']);
  await filter.selectOption('none');
  await expect(titles(page)).toHaveText(['Suelta']);
  await page.goBack();
  await expect(filter).toHaveValue('5');
  await filter.selectOption('');
  await expect(titles(page)).toHaveCount(3);
  expect(new URL(page.url()).searchParams.has('milestone')).toBe(false);
});

test('unknown milestone shows every task', async ({ page }) => {
  await setup(page);
  await page.goto('/projects/Original?tab=goals&milestone=99');
  await expect(titles(page)).toHaveCount(3);
  await expect(page.getByRole('combobox', { name: 'Filtrar por hito' })).toHaveValue('');
});

test('manual moves skip hidden tasks', async ({ page }) => {
  const writes = await setup(page);
  await page.goto('/projects/Original?tab=goals&milestone=5');
  await expect(page.getByRole('button', { name: 'Subir tarea #1' })).toBeDisabled();
  await page.getByRole('button', { name: 'Subir tarea #3' }).click();
  await expect(titles(page)).toHaveText(['Alfa dos', 'Alfa uno']);
  expect(writes).toEqual([{ mode: 'manual', revision: 1, goal_ids: [3, 2, 1] }]);
});

test('milestone card opens its filtered tasks and new tasks inherit the milestone', async ({ page }) => {
  await setup(page);
  await page.goto('/projects/Original?tab=milestones');
  await page.getByRole('button', { name: 'Ver tareas' }).click();
  await expect(titles(page)).toHaveText(['Alfa uno', 'Alfa dos']);
  await expect(page).toHaveURL(/tab=goals&milestone=5/);
  await page.getByRole('button', { name: 'Nueva tarea' }).click();
  await expect(page.getByRole('combobox', { name: 'Hito', exact: true })).toHaveValue('5');
});
