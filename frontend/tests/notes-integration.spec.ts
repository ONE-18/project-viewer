import { expect, test } from '@playwright/test';
import { openFirstProject } from './navigation';

// Solo instancia desechable explícita. No crea proyectos ni necesita Git.
test('CRUD real de notas Markdown sin enlace', async ({ page, request, baseURL }) => {
  const id = process.env.PLAYWRIGHT_NOTES_PROJECT_ID;
  test.skip(!id || process.env.PLAYWRIGHT_NOTES_WRITE !== '1', 'Requiere PLAYWRIGHT_NOTES_PROJECT_ID y PLAYWRIGHT_NOTES_WRITE=1');
  expect(process.env.PLAYWRIGHT_BASE_URL, 'Indica el origen desechable explícitamente').toBeTruthy();
  expect(new URL(baseURL!).port, 'Nunca usar la instancia habitual').not.toBe('8080');
  const base = `/api/projects/${encodeURIComponent(id!)}/notes`;
  const title = `notes-${Date.now()}-${test.info().parallelIndex}`;
  let noteId: number | undefined;
  try {
    await page.goto('/');
    await openFirstProject(page);
    await page.getByRole('tab', { name: 'Notas', exact: true }).click();
    await page.getByRole('button', { name: 'Nueva nota' }).click();
    await page.getByLabel('Título', { exact: true }).fill(title);
    await page.getByLabel('Contenido Markdown').fill('**Integración real**');
    const created = page.waitForResponse(r => r.url().endsWith(base) && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Guardar nota' }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    noteId = (await response.json()).id;
    const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    await expect(card.locator('strong')).toHaveText('Integración real');
    let saved = (await (await request.get(base)).json()).find((n: { id: number }) => n.id === noteId);
    expect(saved).toMatchObject({ title, content: '**Integración real**', link_type: null, link_target: null });
    await card.getByRole('button', { name: 'Editar nota' }).click();
    await page.getByLabel('Contenido Markdown').fill('**Contenido editado**');
    await page.getByRole('button', { name: 'Guardar nota' }).click();
    await expect(card.locator('strong')).toHaveText('Contenido editado');
    saved = (await (await request.get(base)).json()).find((n: { id: number }) => n.id === noteId);
    expect(saved.content).toBe('**Contenido editado**');
    page.once('dialog', d => d.accept());
    await card.getByRole('button', { name: 'Eliminar nota' }).click();
    await expect(card).toHaveCount(0);
    expect((await (await request.get(base)).json()).some((n: { id: number }) => n.id === noteId)).toBe(false);
    noteId = undefined;
  } finally {
    if (noteId !== undefined) expect([204, 404]).toContain((await request.delete(`${base}/${noteId}`)).status());
  }
});
