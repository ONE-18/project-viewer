import { expect, test } from '@playwright/test';
import { openFirstProject } from './navigation';

// Solo instancia DESECHABLE explícita: nunca crea proyectos ni sincroniza Git.
test('CRUD real de planificación, progreso y desasociación', async ({ page, request, baseURL }) => {
  const id = process.env.PLAYWRIGHT_PLANNING_PROJECT_ID;
  test.skip(!id || process.env.PLAYWRIGHT_PLANNING_WRITE !== '1', 'Requiere proyecto desechable y PLAYWRIGHT_PLANNING_WRITE=1');
  expect(process.env.PLAYWRIGHT_BASE_URL, 'Indica explícitamente el origen desechable').toBeTruthy();
  expect(new URL(baseURL!).port, 'No usar la instancia habitual de 8080').not.toBe('8080');
  const base = `/api/projects/${encodeURIComponent(id!)}`;
  const token = `planning-${Date.now()}-${test.info().parallelIndex}`;
  let goalId: number | undefined, milestoneId: number | undefined;
  try {
    expect((await request.get(base)).ok()).toBe(true);
    await page.goto('/');
    await openFirstProject(page);
    await page.getByRole('tab', { name: 'Hitos', exact: true }).click();
    await page.getByRole('button', { name: 'Nuevo hito' }).click();
    await page.getByLabel('Versión', { exact: true }).fill(token);
    await page.getByLabel('Descripción', { exact: true }).fill('Integración desechable');
    const tags = await (await request.get(`${base}/tags`)).json();
    if (tags.length) await page.getByLabel('Tag existente', { exact: true }).selectOption(tags[0].name);
    const createdMilestone = page.waitForResponse(r => r.url().endsWith(`${base}/milestones`) && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Guardar hito' }).click();
    const milestoneResponse = await createdMilestone;
    expect(milestoneResponse.status()).toBe(201);
    milestoneId = (await milestoneResponse.json()).id;
    if (tags.length) expect((await (await request.get(`${base}/milestones`)).json()).find((m: { id: number }) => m.id === milestoneId).tag_name).toBe(tags[0].name);
    const milestoneCard = () => page.getByRole('article').filter({ has: page.getByRole('heading', { name: token, exact: true }) });
    await expect(milestoneCard().getByRole('progressbar')).toHaveAttribute('value', '0');
    await page.getByRole('tab', { name: 'Objetivos' }).click();
    await page.getByRole('button', { name: 'Nuevo objetivo' }).click();
    await page.getByLabel('Título', { exact: true }).fill(token);
    await page.getByLabel('Hito', { exact: true }).selectOption(String(milestoneId));
    const createdGoal = page.waitForResponse(r => r.url().endsWith(`${base}/goals`) && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Guardar objetivo' }).click();
    const goalResponse = await createdGoal;
    expect(goalResponse.status()).toBe(201);
    goalId = (await goalResponse.json()).id;
    const goalCard = () => page.getByRole('article').filter({ has: page.getByRole('heading', { name: token, exact: true }) });
    await expect(goalCard()).toBeVisible();
    await goalCard().getByRole('button', { name: 'Editar objetivo' }).click();
    await page.getByLabel('Descripción', { exact: true }).fill('Objetivo editado');
    await page.getByRole('button', { name: 'Guardar objetivo' }).click();
    await expect(goalCard()).toContainText('Objetivo editado');
    await page.getByLabel(`Estado de ${token}`, { exact: true }).selectOption('done');
    await expect(page.getByLabel(`Estado de ${token}`, { exact: true })).toBeEnabled();
    await expect.poll(async () => (await (await request.get(`${base}/goals`)).json()).find((g: { id: number }) => g.id === goalId)?.status).toBe('done');
    await page.getByRole('tab', { name: 'Hitos', exact: true }).click();
    await expect(milestoneCard().getByRole('progressbar')).toHaveAttribute('value', '100');
    await expect(milestoneCard()).toContainText('1 de 1 objetivos completados');
    await milestoneCard().getByRole('button', { name: 'Editar hito' }).click();
    await page.getByLabel('Descripción', { exact: true }).fill('Hito editado');
    await page.getByRole('button', { name: 'Guardar hito' }).click();
    await expect(milestoneCard()).toContainText('Hito editado');
    page.once('dialog', d => d.accept());
    await milestoneCard().getByRole('button', { name: 'Eliminar hito' }).click();
    await expect(milestoneCard()).toHaveCount(0);
    expect((await (await request.get(`${base}/milestones`)).json()).some((m: { id: number }) => m.id === milestoneId)).toBe(false);
    milestoneId = undefined;
    await page.getByRole('tab', { name: 'Objetivos' }).click();
    await expect(goalCard()).toContainText('Sin hito');
    expect((await (await request.get(`${base}/goals`)).json()).find((g: { id: number }) => g.id === goalId).milestone_id).toBeNull();
    page.once('dialog', d => d.accept());
    await goalCard().getByRole('button', { name: 'Eliminar objetivo' }).click();
    await expect(goalCard()).toHaveCount(0);
    expect((await (await request.get(`${base}/goals`)).json()).some((g: { id: number }) => g.id === goalId)).toBe(false);
    goalId = undefined;
  } finally {
    // Limpieza limitada a los identificadores creados por esta prueba.
    if (goalId !== undefined) expect([204, 404]).toContain((await request.delete(`${base}/goals/${goalId}`)).status());
    if (milestoneId !== undefined) expect([204, 404]).toContain((await request.delete(`${base}/milestones/${milestoneId}`)).status());
  }
});
