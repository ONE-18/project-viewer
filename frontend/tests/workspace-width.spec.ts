import { expect, test } from '@playwright/test';

// Official dev assets with intercepted API; never writes fixture data.
for (const width of [320, 1440, 1920]) {
  test(`workspace uses available width with margins at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    const project = { id: 1, name: 'wide-workspace', description: '', repo_url: null, default_branch: null, last_synced_at: null, sync_status: 'not_configured', sync_error: null };
    const goals = ['pending', 'in_progress', 'done'].map((status, index) => ({ id: index + 1, project_id: 1, title: ['Preparar la siguiente entrega', 'Revisar el diseño de las tarjetas', 'Comprobar el resultado'][index], description: 'Una descripción para comprobar la distribución del espacio disponible.', status, target_date: null, milestone_id: null, completion_commit_sha: null }));
    const writes: string[] = [];
    await page.route('**/api/**', route => {
      const request = route.request();
      if (request.method() !== 'GET') { writes.push(request.method()); return route.abort(); }
      const path = new URL(request.url()).pathname;
      const json = path === '/api/session' ? { authenticated: true, auth_required: false }
        : path === '/api/projects' ? [project]
          : path.endsWith('/goal-order') ? { mode: 'created_desc', revision: 0, goal_ids: [2, 1, 3] }
            : path.endsWith('/goals') ? goals : [];
      return route.fulfill({ json });
    });
    await page.goto('/projects/wide-workspace?tab=goals&view=kanban');
    await expect(page.locator('.kanban-column')).toHaveCount(3);
    const margin = width <= 600 ? 16 : 24;
    const main = await page.locator('main').boundingBox();
    expect(main).not.toBeNull();
    expect(main!.x).toBeCloseTo(margin, 0);
    expect(main!.width).toBeCloseTo(width - margin * 2, 0);
    const columns = await page.locator('.kanban-column').evaluateAll(elements => elements.map(element => {
      const { x, y, width } = element.getBoundingClientRect(); return { x, y, width };
    }));
    if (width > 900) {
      expect(columns[1].y).toBeCloseTo(columns[0].y, 0);
      expect(columns[2].y).toBeCloseTo(columns[0].y, 0);
      expect(columns[0].width).toBeGreaterThan(width / 4);
    } else {
      expect(columns[1].x).toBeCloseTo(columns[0].x, 0);
      expect(columns[1].y).toBeGreaterThan(columns[0].y);
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.screenshot({ path: `/repo/.git/goal-55-wide-workspace/kanban-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Lista', exact: true }).click();
    await expect(page.locator('.goal-list > article')).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(writes).toEqual([]);
  });
}
