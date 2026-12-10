import { expect, test } from '@playwright/test';

for (const mode of ['created_desc', 'manual']) {
  test(`Kanban puts pending first without changing list or ${mode} card order`, async ({ page }) => {
    const project = { id: 1, name: 'kanban-order', repo_url: 'https://github.com/team/kanban', default_branch: null, last_synced_at: null, sync_status: 'error', sync_error: 'Offline fixture' };
    const base = { project_id: 1, description: '', target_date: null, milestone_id: null };
    const goals = [
      { ...base, id: 1, title: 'Pendiente antiguo', status: 'pending', created_at: '2026-01-01T00:00:00Z' },
      { ...base, id: 2, title: 'En curso', status: 'in_progress', created_at: '2026-01-01T00:00:00Z' },
      { ...base, id: 3, title: 'Pendiente reciente', status: 'pending', created_at: '2026-02-01T00:00:00Z' },
      { ...base, id: 4, title: 'Completado', status: 'done', created_at: '2026-01-01T00:00:00Z' },
    ];
    const pending = mode === 'manual' ? [1, 3] : [3, 1];
    const ids = [2, ...pending, 4];
    const writes: string[] = [];
    await page.route('**/api/**', route => {
      const request = route.request();
      if (request.method() !== 'GET') { writes.push(request.method()); return route.abort(); }
      const path = new URL(request.url()).pathname;
      const json = path.endsWith('/session') ? { authenticated: true, auth_required: false }
        : path === '/api/projects' ? [project]
          : path.endsWith('/goal-order') ? { mode, revision: 0, goal_ids: ids }
            : path.endsWith('/goals') ? goals : [];
      return route.fulfill({ json });
    });
    await page.goto('/projects/kanban-order');
    await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
    await expect(page.locator('.goal-list > article > .notice')).toHaveText(ids.map(id => `Objetivo #${id}`));
    await expect(page.locator('#goal-order-help')).toContainText('En curso → Pendientes → Completados');
    await page.getByRole('button', { name: 'Kanban', exact: true }).click();
    await expect(page.locator('.kanban-column > h4')).toHaveText(['Pendientes', 'En curso', 'Completados']);
    await expect(page.locator('#goal-order-help')).toContainText('Pendientes → En curso → Completados');
    await expect(page.getByRole('region', { name: 'Pendientes', exact: true }).locator('article > .notice')).toHaveText(pending.map(id => `Objetivo #${id}`));
    await expect(page.getByRole('region', { name: 'En curso', exact: true }).locator('article > .notice')).toHaveText(['Objetivo #2']);
    await expect(page.getByRole('region', { name: 'Completados', exact: true }).locator('article > .notice')).toHaveText(['Objetivo #4']);
    await page.getByRole('button', { name: 'Lista', exact: true }).click();
    await expect(page.locator('.goal-list > article > .notice')).toHaveText(ids.map(id => `Objetivo #${id}`));
    await page.reload();
    await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
    await page.getByRole('button', { name: 'Kanban', exact: true }).click();
    await page.setViewportSize({ width: 375, height: 850 });
    await expect(page.locator('.kanban-column > h4')).toHaveText(['Pendientes', 'En curso', 'Completados']);
    expect(writes).toEqual([]);
  });
}
