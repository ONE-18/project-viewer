import { test, expect, type Page } from '@playwright/test';

const markdown = '# Encabezado Markdown\n\n**Negrita** y *cursiva*, `codigo-inline`.\n\n- Primero\n- Segundo\n\n> Cita de prueba\n\n```text\ncodigo-bloque\n```\n\n[Enlace seguro](https://example.com)';
const project = { id: 1, name: 'markdown-test', repo_url: 'https://github.com/test/offline', default_branch: null, sync_status: 'error', sync_error: 'Fixture sin Git', last_synced_at: null };
async function setup(page: Page, description: string) {
  let goal = { id: 34, project_id: 1, title: 'Objetivo Markdown', description, status: 'pending', target_date: null, milestone_id: null, created_at: null };
  const writes: object[] = [];
  await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, auth_required: false } }));
  await page.route('**/api/projects', r => r.fulfill({ json: [project] }));
  await page.route('**/api/projects/1', r => r.fulfill({ json: project }));
  await page.route('**/api/projects/1/milestones', r => r.fulfill({ json: [] }));
  await page.route('**/api/projects/1/goal-order', r => r.fulfill({ json: { mode: 'created_desc', revision: 0, goal_ids: [34] } }));
  await page.route('**/api/projects/1/goals', r => r.fulfill({ json: [goal] }));
  await page.route('**/api/projects/1/goals/34', r => {
    const body = r.request().postDataJSON();
    writes.push(body);
    goal = { ...goal, ...body };
    return r.fulfill({ json: goal });
  });
  await page.goto('/projects/markdown-test');
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  return writes;
}

test('Markdown se representa en Lista y Kanban sin alterar edición, plegado ni recarga', async ({ page }) => {
  const writes = await setup(page, markdown);
  const card = page.getByRole('article').filter({ has: page.getByText('Objetivo #34', { exact: true }) });
  for (const view of ['Lista', 'Kanban']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    const toggle = card.locator('summary');
    await expect(card.getByRole('heading', { name: 'Encabezado Markdown', exact: true })).toBeHidden();
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(card.getByRole('heading', { name: 'Encabezado Markdown', exact: true })).toBeVisible();
    await expect(card.locator('strong')).toHaveText('Negrita');
    await expect(card.locator('em')).toHaveText('cursiva');
    await expect(card.locator('ul > li')).toHaveText(['Primero', 'Segundo']);
    await expect(card.locator('blockquote')).toContainText('Cita de prueba');
    await expect(card.locator('pre > code')).toContainText('codigo-bloque');
    await expect(card.locator('p > code')).toHaveText('codigo-inline');
    await expect(card.getByRole('link', { name: 'Enlace seguro' })).toHaveAttribute('href', 'https://example.com');
    await page.keyboard.press('Space');
    await expect(card.getByRole('heading', { name: 'Encabezado Markdown', exact: true })).toBeHidden();
  }
  expect(writes).toEqual([]);
  await card.getByRole('button', { name: 'Editar objetivo', exact: true }).click();
  await expect(page.getByRole('form', { name: 'Formulario de objetivo' }).getByRole('textbox', { name: 'Descripción', exact: true })).toHaveValue(markdown);
  const edited = markdown + '\n\nTexto añadido';
  await page.getByRole('form', { name: 'Formulario de objetivo' }).getByRole('textbox', { name: 'Descripción', exact: true }).fill(edited);
  await page.getByRole('button', { name: 'Guardar objetivo', exact: true }).click();
  await expect(page.getByRole('form', { name: 'Formulario de objetivo' })).toHaveCount(0);
  expect(writes).toEqual([{ description: edited }]);
  await page.reload();
  await page.getByRole('tab', { name: 'Objetivos', exact: true }).click();
  await card.locator('summary').click();
  await expect(card.getByText('Texto añadido', { exact: true })).toBeVisible();
  await expect(card.getByRole('heading', { name: 'Encabezado Markdown', exact: true })).toBeVisible();
});

for (const width of [320, 1440]) {
  test(`Markdown bloquea contenido peligroso e imágenes y evita overflow a ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const remoteImages: string[] = [];
    page.on('request', r => { if (r.url().includes('blocked-image.example')) remoteImages.push(r.url()); });
    const hostile = markdown + '\n\n<script>window.__markdownExecuted = true</script>\n\n<img src="https://blocked-image.example/raw.png" onerror="window.__markdownExecuted=true">\n\n![Imagen remota](https://blocked-image.example/image.png)\n\n[Enlace peligroso](javascript:alert(1))\n\n```text\n' + 'x'.repeat(500) + '\n```\n\n' + 'palabra'.repeat(100);
    await setup(page, hostile);
    const card = page.getByRole('article').filter({ has: page.getByText('Objetivo #34', { exact: true }) });
    for (const view of ['Lista', 'Kanban']) {
      await page.getByRole('button', { name: view, exact: true }).click();
      await card.locator('summary').click();
      await expect(card.locator('img, script, iframe')).toHaveCount(0);
      await expect(card.getByText('[Imagen bloqueada: Imagen remota]', { exact: true })).toBeVisible();
      await expect(card.getByRole('link', { name: 'Enlace peligroso' })).toHaveCount(0);
      expect(await page.evaluate(() => (window as unknown as { __markdownExecuted?: boolean }).__markdownExecuted)).toBeUndefined();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    expect(remoteImages).toEqual([]);
    await page.screenshot({ path: `../.git/goal-34-markdown/markdown-${width}.png`, fullPage: true });
  });
}
