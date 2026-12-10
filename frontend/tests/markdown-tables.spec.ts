import { test, expect, type Page, type Locator } from '@playwright/test';

const tableMarkdown = '| Nombre | Cantidad | Estado |\n| :--- | ---: | :---: |\n| **Elemento** | `12` | [Listo](https://example.com) |\n| a' + String.fromCharCode(92) + '|b | 3 | Pendiente |';
async function setup(page: Page, content = tableMarkdown) {
  const project = { id: 1, name: 'tables-test', repo_url: 'https://github.com/test/offline', sync_status: 'error', sync_error: 'Fixture sin Git', default_branch: null, last_synced_at: null };
  const goal = { id: 35, project_id: 1, title: 'Objetivo con tabla', description: content, status: 'pending', target_date: null, milestone_id: null, created_at: null };
  const note = { id: 1, project_id: 1, title: 'Nota con tabla', content, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', link_type: null, link_target: null };
  const writes: string[] = [];
  page.on('request', r => { if (!['GET', 'HEAD'].includes(r.method())) writes.push(r.method()); });
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project] }));
  await page.route('**/api/projects/1', r => r.fulfill({ json: project }));
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [goal] }));
  await page.route('**/api/projects/1/milestones', r => r.fulfill({ json: [] }));
  await page.route('**/api/projects/1/notes', r => r.fulfill({ json: [note] }));
  await page.route('**/api/projects/1/goal-order', r => r.fulfill({ json: { mode: 'created_desc', revision: 0, goal_ids: [35] } }));
  await page.goto('/projects/tables-test');
  await page.getByRole('tab', { name: 'Notas', exact: true }).click();
  return writes;
}
async function expectTable(table: Locator) {
  await expect(table).toBeVisible();
  await expect(table.getByRole('columnheader')).toHaveText(['Nombre', 'Cantidad', 'Estado']);
  await expect(table.getByRole('row')).toHaveCount(3);
  await expect(table.getByRole('cell')).toHaveCount(6);
  await expect(table.locator('strong')).toHaveText('Elemento');
  await expect(table.locator('code')).toHaveText('12');
  await expect(table.getByRole('link', { name: 'Listo' })).toHaveAttribute('href', 'https://example.com');
  await expect(table.getByRole('cell', { name: 'a|b', exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader').nth(1)).toHaveCSS('text-align', 'right');
  await expect(table.getByRole('columnheader').nth(2)).toHaveCSS('text-align', 'center');
}

test('tablas GFM válidas en notas, preview, objetivos y resumen sin reescribir Markdown', async ({ page }) => {
  const content = tableMarkdown + '\n\n```markdown\n' + tableMarkdown + '\n```';
  const writes = await setup(page, content);
  await expectTable(page.getByRole('table'));
  await expect(page.getByRole('table')).toHaveCount(1);
  await expect(page.locator('.note-markdown pre code')).toContainText('| Nombre |');
  await page.getByRole('button', { name: 'Editar nota', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Contenido Markdown', exact: true })).toHaveValue(content);
  await expectTable(page.getByRole('region', { name: 'Vista previa', exact: true }).getByRole('table'));
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  for (const view of ['Lista', 'Kanban']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    const card = page.getByRole('article').filter({ has: page.getByText('Objetivo #35', { exact: true }) });
    await card.locator('summary').click();
    await expectTable(card.getByRole('table'));
  }
  await page.getByRole('tab', { name: 'Resumen', exact: true }).click();
  await expectTable(page.getByRole('article', { name: 'Resumen del proyecto' }).getByRole('table'));
  expect(writes).toEqual([]);
});

for (const width of [320, 1440]) {
  test(`tablas anchas seguras, desplazables y sin overflow de página a ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const columns = Array.from({ length: 20 }, (_, i) => `Columna ${i + 1}`);
    const cells = columns.map((_, i) => i === 0 ? '![Tracker](https://table-image.invalid/pixel)' : i === 1 ? '[Peligro](javascript:alert(1))' : i === 2 ? '<img src="https://table-image.invalid/html" onerror="window.tableXss=1">' : 'contenido largo de prueba');
    const wide = '| ' + columns.join(' | ') + ' |\n| ' + columns.map(() => '---').join(' | ') + ' |\n| ' + cells.join(' | ') + ' |';
    const images: string[] = [];
    page.on('request', r => { if (r.url().includes('table-image.invalid')) images.push(r.url()); });
    await setup(page, wide);
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await page.getByRole('button', { name: 'Activar tema oscuro', exact: true }).click();
      const wrapper = page.getByRole('region', { name: 'Tabla Markdown', exact: true });
      await expect(wrapper.getByRole('table')).toBeVisible();
      await expect(wrapper).toHaveAttribute('tabindex', '0');
      await wrapper.focus();
      await expect(wrapper).toBeFocused();
      await expect(wrapper).toHaveCSS('overflow-x', 'auto');
      expect(await wrapper.getByRole('columnheader').first().evaluate(e => e.getBoundingClientRect().width)).toBeGreaterThanOrEqual(128);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (width === 320) expect(await wrapper.evaluate(e => e.scrollWidth > e.clientWidth)).toBe(true);
      await expect(wrapper.locator('img, script, a[href^="javascript:"]')).toHaveCount(0);
      await expect(wrapper).toContainText('Imagen bloqueada: Tracker');
      expect(await page.evaluate(() => (window as unknown as { tableXss?: boolean }).tableXss)).toBeUndefined();
      await page.screenshot({ path: `../.git/goal-35-markdown-tables/${theme}-${width}.png`, fullPage: true });
    }
    expect(images).toEqual([]);
  });
}
