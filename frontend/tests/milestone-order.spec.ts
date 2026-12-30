import { expect, test } from '@playwright/test';

test('orders milestones by mode and moves them in manual', async ({ page }) => {
  const writes: unknown[] = [];
  const milestone = (id: number, version: string) => ({ id, project_id: 1, version, description: '', target_date: null, tag_name: null, total_goals: 0, completed_goals: 0, progress: 0 });
  let order = { mode: 'created_asc', revision: 0, milestone_ids: [1, 2] };
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'PUT') {
      const body = request.postDataJSON();
      writes.push(body);
      order = { mode: body.mode, revision: body.revision + 1, milestone_ids: body.milestone_ids ?? [2, 1] };
      return route.fulfill({ json: order });
    }
    const project = { id: 1, name: 'Original', description: '', repo_url: null, default_branch: null, last_synced_at: null, sync_status: 'not_configured', sync_error: null };
    const json = path === '/api/session' ? { authenticated: true, auth_required: false }
      : path === '/api/projects' ? [project]
        : path.endsWith('/milestone-order') ? order
          : path.endsWith('/goal-order') ? { mode: 'created_desc', revision: 0, goal_ids: [] }
            : path.endsWith('/milestones') ? [milestone(1, 'v1'), milestone(2, 'v2')] : [];
    return route.fulfill({ json });
  });
  await page.goto('/projects/Original?tab=milestones');
  const titles = page.locator('.planning-card h4');
  await expect(titles).toHaveText(['v1', 'v2']);
  await page.getByRole('combobox', { name: 'Orden de hitos' }).selectOption('version_desc');
  await expect(titles).toHaveText(['v2', 'v1']);
  await expect(page.getByRole('button', { name: 'Subir hito v1' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Orden de hitos' }).selectOption('manual');
  await page.getByRole('button', { name: 'Subir hito v1' }).click();
  await expect(titles).toHaveText(['v1', 'v2']);
  expect(writes.at(-1)).toEqual({ mode: 'manual', revision: 2, milestone_ids: [1, 2] });
});
