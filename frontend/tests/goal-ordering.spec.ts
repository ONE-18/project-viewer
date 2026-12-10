import { expect, test } from '@playwright/test';

// Real API writes are allowed only against the explicit disposable fixture.
test.beforeEach(async ({ baseURL }) => {
  test.skip(process.env.PLAYWRIGHT_GOAL_ORDER_WRITE !== '1', 'Requiere instancia desechable');
  expect(process.env.PLAYWRIGHT_BASE_URL).toBeTruthy();
  expect(new URL(baseURL!).port).not.toBe('8080');
});

test('orden automático persiste por proyecto y agrupa estados en Lista y Kanban', async ({ page, request }) => {
  const base = '/api/projects/1';
  const ids: number[] = [];
  try {
    for (const [title, status] of [['Zeta', 'pending'], ['Alpha', 'pending'], ['Active', 'in_progress'], ['Done', 'done']]) {
      const response = await request.post(`${base}/goals`, { data: { title, status } });
      expect(response.status()).toBe(201);
      ids.push((await response.json()).id);
    }
    await page.goto('/projects/ordering-one');
    await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
    const selector = page.getByRole('combobox', { name: 'Orden de objetivos', exact: true });
    await expect(selector).toHaveValue('created_desc');
    const notices = page.locator('.goal-list > article > .notice');
    for (const [mode, indices] of [
      ['created_asc', [2, 0, 1, 3]], ['created_desc', [2, 1, 0, 3]],
      ['title_asc', [2, 1, 0, 3]], ['title_desc', [2, 0, 1, 3]],
    ] as const) {
      await selector.selectOption(mode);
      await expect(selector).toBeEnabled();
      await expect(notices).toHaveText(indices.map(i => `Objetivo #${ids[i]}`));
      expect((await (await request.get(`${base}/goal-order`)).json()).mode).toBe(mode);
    }
    await page.reload();
    await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
    await expect(selector).toHaveValue('title_desc');
    await expect(notices).toHaveText([2, 0, 1, 3].map(i => `Objetivo #${ids[i]}`));
    await page.getByRole('button', { name: 'Kanban', exact: true }).click();
    await expect(page.locator('.kanban-column > h4')).toHaveText(['En curso', 'Pendientes', 'Completados']);
    await expect(page.getByRole('region', { name: 'Pendientes', exact: true }).locator('article > .notice')).toHaveText([0, 1].map(i => `Objetivo #${ids[i]}`));
    expect((await (await request.get('/api/projects/2/goal-order')).json()).mode).toBe('created_desc');
  } finally {
    for (const id of ids) await request.delete(`${base}/goals/${id}`);
    const state = await (await request.get(`${base}/goal-order`)).json();
    await request.put(`${base}/goal-order`, { data: { mode: 'created_desc', revision: state.revision } });
  }
});


test('Manual mueve con teclado dentro de estado, persiste y no recupera una disposición borrada', async ({ page, request }) => {
  const base = '/api/projects/1';
  const ids: number[] = [];
  try {
    for (const [title, status] of [['Zeta', 'pending'], ['Alpha', 'pending'], ['Active', 'in_progress'], ['Done', 'done']]) {
      const response = await request.post(`${base}/goals`, { data: { title, status } });
      expect(response.status()).toBe(201);
      ids.push((await response.json()).id);
    }
    await page.goto('/projects/ordering-one');
    await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
    const selector = page.getByRole('combobox', { name: 'Orden de objetivos', exact: true });
    const notices = page.locator('.goal-list > article > .notice');
    await selector.selectOption('manual');
    await expect(notices).toHaveText([2, 1, 0, 3].map(i => `Objetivo #${ids[i]}`));
    const move = page.getByRole('button', { name: `Subir objetivo #${ids[0]}`, exact: true });
    await expect(move).toBeVisible();
    await move.focus();
    await page.keyboard.press('Enter');
    await expect(notices).toHaveText([2, 0, 1, 3].map(i => `Objetivo #${ids[i]}`));
    await expect(move).toBeDisabled();
    await expect(page.getByRole('button', { name: `Bajar objetivo #${ids[1]}`, exact: true })).toBeDisabled();
    await page.reload();
    await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
    await expect(selector).toHaveValue('manual');
    await expect(notices).toHaveText([2, 0, 1, 3].map(i => `Objetivo #${ids[i]}`));
    await selector.selectOption('title_asc');
    await expect(notices).toHaveText([2, 1, 0, 3].map(i => `Objetivo #${ids[i]}`));
    await expect(move).toHaveCount(0);
    await selector.selectOption('manual');
    await expect(notices).toHaveText([2, 1, 0, 3].map(i => `Objetivo #${ids[i]}`));
    await page.getByRole('button', { name: 'Kanban', exact: true }).click();
    await page.getByRole('button', { name: `Bajar objetivo #${ids[1]}`, exact: true }).click();
    await expect(page.getByRole('region', { name: 'Pendientes', exact: true }).locator('article > .notice')).toHaveText([0, 1].map(i => `Objetivo #${ids[i]}`));
    // Another client changes the preference: stale UI must not overwrite it.
    const state = await (await request.get(`${base}/goal-order`)).json();
    expect((await request.put(`${base}/goal-order`, { data: { mode: 'title_desc', revision: state.revision } })).ok()).toBe(true);
    await page.getByRole('button', { name: `Subir objetivo #${ids[1]}`, exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('El orden ha cambiado');
    expect((await (await request.get(`${base}/goal-order`)).json()).mode).toBe('title_desc');
    await page.getByRole('button', { name: 'Actualizar planificación', exact: true }).click();
    await expect(selector).toHaveValue('title_desc');
    await page.setViewportSize({ width: 375, height: 850 });
    await selector.selectOption('manual');
    await expect(selector).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: '/repo/.git/task-goal-ordering/manual-mobile.png', fullPage: true });
    await page.goto('/projects/ordering-two');
    await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
    await expect(selector).toHaveValue('created_desc');
    await expect(page.getByText('Todavía no hay objetivos.')).toBeVisible();
  } finally {
    for (const id of ids) await request.delete(`${base}/goals/${id}`);
    const state = await (await request.get(`${base}/goal-order`)).json();
    await request.put(`${base}/goal-order`, { data: { mode: 'created_desc', revision: state.revision } });
  }
});
