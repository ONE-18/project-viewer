import { test, expect, type Page } from '@playwright/test';

const labels = { pending: 'Pendiente', in_progress: 'En curso', done: 'Completado' };
async function setup(page: Page) {
  const project = { id: 1, name: 'status-colors-test', repo_url: 'https://github.com/test/offline', sync_status: 'error', sync_error: 'Fixture', default_branch: null, last_synced_at: null };
  let goals = (Object.keys(labels) as Array<keyof typeof labels>).map((status, index) => ({ id: index + 1, project_id: 1, title: labels[status] + ' de prueba', description: 'Descripción conservada', status, target_date: null, milestone_id: null, created_at: null }));
  const writes: object[] = [];
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project] }));
  await page.route('**/api/projects/1', r => r.fulfill({ json: project }));
  await page.route('**/api/projects/1/milestones', r => r.fulfill({ json: [] }));
  await page.route('**/api/projects/1/goal-order', r => r.fulfill({ json: { mode: 'created_desc', revision: 0, goal_ids: [2, 1, 3] } }));
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: goals }));
  await page.route('**/api/projects/1/goals/*', r => {
    const id = Number(new URL(r.request().url()).pathname.split('/').pop());
    const body = r.request().postDataJSON();
    writes.push(body);
    goals = goals.map(g => g.id === id ? { ...g, ...body } : g);
    return r.fulfill({ json: goals.find(g => g.id === id) });
  });
  await page.goto('/projects/status-colors-test');
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  return writes;
}

for (const width of [320, 1440]) {
  test(`colores y etiquetas de estado accesibles en Lista/Kanban, temas y cambios a ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const writes = await setup(page);
    const card = (id: number) => page.getByRole('article').filter({ has: page.getByText(`Objetivo #${id}`, { exact: true }) });
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await page.getByRole('button', { name: 'Activar tema oscuro', exact: true }).click();
      for (const view of ['Lista', 'Kanban']) {
        await page.getByRole('button', { name: view, exact: true }).click();
        const accents: string[] = [];
        for (const [index, [status, text]] of Object.entries(labels).entries()) {
          const goal = card(index + 1);
          const badge = goal.locator('.goal-status-badge');
          await expect(badge).toBeVisible();
          await expect(badge).toHaveText(text);
          await expect(goal).toHaveClass(new RegExp(`goal-card-${status}`));
          const colors = await goal.evaluate(element => {
            const badge = element.querySelector('.goal-status-badge')!;
            const cardStyle = getComputedStyle(element);
            const badgeStyle = getComputedStyle(badge);
            const luminance = (color: string) => {
              const rgb = color.match(/[0-9.]+/g)!.slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
              return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
            };
            const ratio = (a: string, b: string) => { const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
            return { accent: cardStyle.borderInlineStartColor, border: cardStyle.borderInlineStartWidth, textContrast: ratio(badgeStyle.color, badgeStyle.backgroundColor), borderContrast: ratio(cardStyle.borderInlineStartColor, cardStyle.backgroundColor) };
          });
          expect(colors.border).toBe('4px');
          expect(colors.textContrast).toBeGreaterThanOrEqual(4.5);
          expect(colors.borderContrast).toBeGreaterThanOrEqual(3);
          accents.push(colors.accent);
          await expect(goal.getByRole('button', { name: 'Editar objetivo', exact: true })).toBeVisible();
        }
        expect(new Set(accents).size).toBe(3);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      }
      await page.screenshot({ path: `../.git/goal-42-status-colors/${theme}-${width}.png`, fullPage: true });
    }
    expect(writes).toEqual([]);
    const completedColor = await card(3).evaluate(e => getComputedStyle(e).borderInlineStartColor);
    await card(1).getByRole('combobox', { name: 'Estado de Pendiente de prueba', exact: true }).selectOption('done');
    await expect(card(1).locator('.goal-status-badge')).toHaveText('Completado');
    await expect(card(1)).toHaveClass(/goal-card-done/);
    expect(await card(1).evaluate(e => getComputedStyle(e).borderInlineStartColor)).toBe(completedColor);
    expect(writes).toEqual([{ status: 'done' }]);
    await page.reload();
    await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
    await expect(card(1).locator('.goal-status-badge')).toHaveText('Completado');
  });
}
